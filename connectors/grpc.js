// gRPC for connectors (0.8.1): calls to a declared grpc:// (cleartext HTTP/2) or grpcs:// (TLS)
// destination, with messages as bytes. LibreShard knows nothing about the messages: the connector
// brings its own schema and encodes and decodes them (a game's telemetry API, say).
//
// Written on Node's http2 rather than a gRPC library, so the connection goes through the same
// checks as every other connector connection (net.js: match, guardedLookup, checkLiteral), and no
// proxy setting or name resolution of its own can take it elsewhere.
//
// createGrpcClient({ lookup, limits }) → { call, close }. One HTTP/2 connection per destination,
// shared by its calls and closed after a while with none.
//   call(url, method, bytes, { metadata, timeout, stream }, { targets, deny }) → an EventEmitter
//   with cancel(), and the events "message" (a Buffer) and "end" (once, last):
//   { status, code, message, metadata }. status is the gRPC status (0 is OK); code is its name
//   ("UNAUTHENTICATED"…), or, for a call refused before it started, one of notDeclared, badUrl,
//   badRequest (with no status). A unary call (stream: false) must get exactly one message.
const http2 = require('http2');
const tls = require('tls');
const nodeNet = require('net');
const { EventEmitter } = require('events');
const { isIP } = require('net');
const { match, guardedLookup, checkLiteral, NetError } = require('./net');

const LIMITS = {
  messageBytes: 4 * 1024 * 1024, // one message, either way (gRPC's usual limit)
  metadata: 30,
  metadataValue: 8192,
  connectMs: 10000,
  unaryMs: 30000, // a unary call's deadline unless it asks for another
  maxTimeoutMs: 10 * 60 * 1000,
  idleMs: 30000, // a connection with no calls this long is closed
};

const STATUS = ['OK', 'CANCELLED', 'UNKNOWN', 'INVALID_ARGUMENT', 'DEADLINE_EXCEEDED', 'NOT_FOUND', 'ALREADY_EXISTS', 'PERMISSION_DENIED', 'RESOURCE_EXHAUSTED', 'FAILED_PRECONDITION', 'ABORTED', 'OUT_OF_RANGE', 'UNIMPLEMENTED', 'INTERNAL', 'UNAVAILABLE', 'DATA_LOSS', 'UNAUTHENTICATED'];
const S = Object.fromEntries(STATUS.map((name, i) => [name, i]));

// "package.Service/Method", with or without the leading "/"
const METHOD = /^\/?([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*)\/([A-Za-z_][A-Za-z0-9_]*)$/;
// Metadata a connector can't set: HTTP/2's own, and gRPC's
const RESERVED = /^(:|content-type$|content-length$|te$|host$|user-agent$|connection$|keep-alive$|upgrade$|transfer-encoding$|proxy-|grpc-)/;

function methodPath(method) {
  const m = METHOD.exec(typeof method === 'string' ? method : '');
  if (!m || method.length > 300) throw new NetError('badRequest', 'The method must look like "package.Service/Method"');
  return `/${m[1]}/${m[2]}`;
}

// { key: value } with lowercase keys; a "-bin" key's value is base64, any other printable ASCII
function cleanMetadata(md, limits = LIMITS) {
  const out = {};
  if (md === undefined || md === null) return out;
  if (typeof md !== 'object' || Array.isArray(md)) throw new NetError('badRequest', 'Metadata must be an object');
  const entries = Object.entries(md);
  if (entries.length > limits.metadata) throw new NetError('badRequest', 'Too much metadata');
  for (const [k, v] of entries) {
    if (!/^[a-z0-9_.-]{1,64}$/.test(k) || RESERVED.test(k)) throw new NetError('badRequest', `The metadata "${k}" is not allowed`);
    const ok = typeof v === 'string' && v.length <= limits.metadataValue && (k.endsWith('-bin') ? /^[A-Za-z0-9+/=]*$/.test(v) : /^[\x20-\x7e]*$/.test(v));
    if (!ok) throw new NetError('badRequest', `The metadata "${k}" has an invalid value`);
    out[k] = v;
  }
  return out;
}

// What came back in headers and trailers, without HTTP/2's and gRPC's own
function metadataOf(...headerSets) {
  const out = {};
  for (const h of headerSets) {
    for (const [k, v] of Object.entries(h || {})) {
      if (RESERVED.test(k) || k === 'date' || k === 'server') continue;
      if (Object.keys(out).length >= LIMITS.metadata) break;
      out[k] = String(Array.isArray(v) ? v.join(',') : v).slice(0, LIMITS.metadataValue);
    }
  }
  return out;
}

// One length-prefixed message: a "compressed" byte (0) and its length, then the bytes
function frame(bytes) {
  const out = Buffer.alloc(5 + bytes.length);
  out.writeUInt32BE(bytes.length, 1);
  bytes.copy(out, 5);
  return out;
}

// Splits the response body back into messages as its chunks arrive
function createDecoder(limits) {
  let pending = Buffer.alloc(0);
  return (chunk) => {
    pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
    const messages = [];
    while (pending.length >= 5) {
      if (pending[0] !== 0) throw Object.assign(new Error('The server sent a compressed message'), { status: S.INTERNAL });
      const length = pending.readUInt32BE(1);
      if (length > limits.messageBytes) throw Object.assign(new Error(`A message over ${limits.messageBytes} bytes`), { status: S.RESOURCE_EXHAUSTED });
      if (pending.length < 5 + length) break;
      messages.push(Buffer.from(pending.subarray(5, 5 + length)));
      pending = pending.subarray(5 + length);
    }
    return messages;
  };
}

// The gRPC status for an HTTP status that isn't 200 (as the gRPC libraries map it)
function statusOfHttp(code) {
  if (code === 400) return S.INTERNAL;
  if (code === 401) return S.UNAUTHENTICATED;
  if (code === 403) return S.PERMISSION_DENIED;
  if (code === 404) return S.UNIMPLEMENTED;
  if ([429, 502, 503, 504].includes(code)) return S.UNAVAILABLE;
  return S.UNKNOWN;
}

function decodeMessage(v) {
  if (v === undefined) return '';
  try { return decodeURIComponent(String(v)); } catch { return String(v); }
}

function createGrpcClient({ lookup, limits = {}, connectImpl = { net: nodeNet.connect, tls: tls.connect } } = {}) {
  const L = { ...LIMITS, ...limits };
  const sessions = new Map(); // "scheme://host:port" → { session, calls, idleTimer, error }

  function sessionFor(target, deny) {
    const key = `${target.scheme}://${target.host}:${target.port}`;
    const known = sessions.get(key);
    if (known && !known.session.closed && !known.session.destroyed && !known.goaway) return known;
    const guarded = guardedLookup(target, lookup, deny);
    const host = target.host.includes(':') ? `[${target.host}]` : target.host;
    const secure = target.scheme === 'grpcs';
    const entry = { calls: 0, idleTimer: null, error: null, goaway: false };
    entry.session = http2.connect(`${secure ? 'https' : 'http'}://${host}:${target.port}`, {
      createConnection: () => (secure
        ? connectImpl.tls({ host: target.host, port: target.port, lookup: guarded, ALPNProtocols: ['h2'], ...(isIP(target.host) ? {} : { servername: target.host }) })
        : connectImpl.net({ host: target.host, port: target.port, lookup: guarded })),
    });
    const timer = setTimeout(() => entry.session.destroy(Object.assign(new Error('No answer in time'), { code: 'ETIMEDOUT' })), L.connectMs);
    entry.session.on('connect', () => clearTimeout(timer));
    entry.session.on('error', (e) => { entry.error = e; });
    entry.session.on('goaway', () => { entry.goaway = true; });
    entry.session.on('close', () => {
      clearTimeout(timer);
      clearTimeout(entry.idleTimer);
      if (sessions.get(key) === entry) sessions.delete(key);
    });
    // A connection doesn't keep the app running
    entry.session.on('connect', () => { try { entry.session.unref(); } catch { /* closed meanwhile */ } });
    sessions.set(key, entry);
    return entry;
  }

  function release(entry) {
    entry.calls--;
    if (entry.calls > 0) return;
    clearTimeout(entry.idleTimer);
    entry.idleTimer = setTimeout(() => { if (entry.calls === 0) entry.session.close(); }, L.idleMs);
    if (entry.idleTimer.unref) entry.idleTimer.unref();
  }

  function call(value, method, bytes, { metadata, timeout, stream = false } = {}, { targets, deny } = {}) {
    const out = new EventEmitter();
    let ended = false;
    let got = 0;
    let headers = null;
    let req = null;
    let entry = null;
    let deadline = null;
    const end = (status, message, md = {}, code) => {
      if (ended) return;
      ended = true;
      clearTimeout(deadline);
      if (req && !req.closed && !req.destroyed) { try { req.close(http2.constants.NGHTTP2_CANCEL); } catch { /* closed */ } }
      if (entry) release(entry);
      out.emit('end', { ...(status === undefined ? {} : { status }), code: code || STATUS[status] || 'UNKNOWN', message: String(message || '').slice(0, 500), metadata: md });
    };
    out.cancel = () => end(S.CANCELLED, 'Cancelled');

    let path;
    let target;
    let md;
    try {
      ({ target } = match(value, targets || [], ['grpc', 'grpcs'], deny));
      checkLiteral(target);
      path = methodPath(method);
      md = cleanMetadata(metadata, L);
      if (!Buffer.isBuffer(bytes)) throw new NetError('badRequest', 'The message must be bytes');
      if (bytes.length > L.messageBytes) throw new NetError('badRequest', `A message can be up to ${L.messageBytes} bytes`);
      if (timeout !== undefined && (!Number.isInteger(timeout) || timeout < 1 || timeout > L.maxTimeoutMs)) throw new NetError('badRequest', `"timeout" is a number of milliseconds up to ${L.maxTimeoutMs}`);
    } catch (e) {
      // Refused before it started; next tick, so the caller attaches its listeners first
      ended = true;
      setImmediate(() => out.emit('end', { code: e.code || 'badRequest', message: String(e.message).slice(0, 500), metadata: {} }));
      return out;
    }

    const ms = timeout || (stream ? 0 : L.unaryMs);
    entry = sessionFor(target, deny);
    entry.calls++;
    clearTimeout(entry.idleTimer);
    const reqHeaders = {
      ':method': 'POST',
      ':path': path,
      'content-type': 'application/grpc',
      te: 'trailers',
      'grpc-accept-encoding': 'identity',
      'user-agent': 'LibreShard',
      ...(ms ? { 'grpc-timeout': `${ms}m` } : {}),
      ...md,
    };
    try {
      req = entry.session.request(reqHeaders);
    } catch (e) {
      setImmediate(() => end(S.UNAVAILABLE, e.message));
      return out;
    }
    if (ms) deadline = setTimeout(() => end(S.DEADLINE_EXCEEDED, 'No answer in time'), ms);
    const decode = createDecoder(L);
    const fromTrailers = (h) => {
      const status = Number(h['grpc-status']);
      return Number.isInteger(status) && status >= 0 && status <= 16 ? status : S.UNKNOWN;
    };
    const finish = (trailers) => {
      const status = fromTrailers(trailers);
      if (status === S.OK && !stream && got !== 1) return end(S.INTERNAL, got ? 'More than one answer to a unary call' : 'No answer to a unary call', metadataOf(headers, trailers));
      end(status, decodeMessage(trailers['grpc-message']), metadataOf(headers, trailers));
    };

    req.on('response', (h) => {
      if (ended) return;
      headers = h;
      const http = Number(h[':status']);
      if (http !== 200) return end(statusOfHttp(http), `The server answered HTTP ${http}`, metadataOf(h));
      if (!String(h['content-type'] || '').startsWith('application/grpc')) return end(S.UNKNOWN, 'The server didn\'t answer with gRPC', metadataOf(h));
      // "Trailers-Only": an answer with no messages carries its status in the headers
      if (h['grpc-status'] !== undefined) finish(h);
    });
    req.on('data', (chunk) => {
      if (ended) return;
      let messages;
      try { messages = decode(chunk); } catch (e) { return end(e.status, e.message); }
      for (const m of messages) {
        got++;
        if (!stream && got > 1) return end(S.INTERNAL, 'More than one answer to a unary call');
        out.emit('message', m);
        if (ended) return;
      }
    });
    req.on('trailers', (t) => { if (!ended) finish(t); });
    let reqError = null;
    req.on('error', (e) => { reqError = e; });
    req.on('close', () => {
      if (ended) return;
      const e = entry.error || (reqError && (reqError.cause || reqError));
      if (e && e.code === 'EDESTINATION') return end(undefined, e.message, {}, 'notDeclared');
      if (e) return end(S.UNAVAILABLE, e.message || 'The connection failed');
      end(req.rstCode === http2.constants.NGHTTP2_REFUSED_STREAM ? S.UNAVAILABLE : S.INTERNAL, req.rstCode ? `The stream was reset (${req.rstCode})` : 'The call ended without a status');
    });
    req.end(frame(bytes));
    return out;
  }

  function close() {
    for (const entry of sessions.values()) {
      clearTimeout(entry.idleTimer);
      try { entry.session.destroy(); } catch { /* already closed */ }
    }
    sessions.clear();
  }

  return { call, close, sessions };
}

module.exports = { createGrpcClient, cleanMetadata, methodPath, STATUS, LIMITS };
