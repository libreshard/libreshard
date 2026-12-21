// The network of connectors. A connector's page has none of its own (connectors/host.js closes every
// way out); it asks LibreShard, and this opens the connection, only to a destination its manifest
// declares ("connect"), with the user's settings filled in.
//
// Each destination is checked when connecting, not only when asked: the address a name resolves to
// must fit what the review showed. A name the manifest gives as on the internet can't resolve to the
// user's network, "localhost" can only be this PC, and a ".local" name only the local network. A
// host the user typed on the PC is used as typed. Redirects are followed by hand and checked again.
const http = require('http');
const https = require('https');
const dns = require('dns');
const { isIP } = require('net');
const WebSocket = require('ws');
const { isLoopback, isPrivateAddress, isPublicAddress } = require('../net');
const { SCHEMES } = require('./manifest');

const LIMITS = {
  url: 2048,
  requestBytes: 1024 * 1024,
  responseBytes: 5 * 1024 * 1024,
  timeoutMs: 30000,
  redirects: 3,
  handshakeMs: 10000,
  messageBytes: 1024 * 1024,
  headers: 30,
};
const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'];
// Headers a connector can't set: the connection's own, and what could redirect or smuggle a request
const FORBIDDEN_HEADERS = /^(host|connection|keep-alive|upgrade|content-length|transfer-encoding|te|trailer|proxy-.*|expect)$/i;

class NetError extends Error {
  constructor(code, message) {
    super(message || code);
    this.code = code;
  }
}

// The destinations with the user's settings filled in: [{ scheme, host, port, kind }]. One whose
// host setting is empty is left out (the connector isn't set up yet).
function resolveTargets(connect, values) {
  const out = [];
  for (const d of connect) {
    const host = d.host.setting !== undefined ? values[d.host.setting] : d.host.value;
    const port = d.port.setting !== undefined ? values[d.port.setting] : d.port.value;
    if (typeof host !== 'string' || !host) continue;
    if (!Number.isInteger(port) || port < 1 || port > 65535) continue;
    out.push({ scheme: d.scheme, host: host.toLowerCase(), port, kind: d.kind });
  }
  return out;
}

// The destination an address goes to, or a NetError. `schemes`: the ones this call may use
// (http/https for requests, ws/wss for sockets). `deny(target)`: a destination refused even when
// declared (LibreShard's own server).
function match(value, targets, schemes, deny) {
  let u;
  try { u = new URL(String(value)); } catch { throw new NetError('badUrl', 'Not a valid address'); }
  if (u.href.length > LIMITS.url) throw new NetError('badUrl', 'The address is too long');
  if (u.username || u.password) throw new NetError('badUrl', 'Addresses with a user name or password are not allowed');
  const scheme = u.protocol.slice(0, -1);
  if (!schemes.includes(scheme)) throw new NetError('badUrl', `Use ${schemes.join(' or ')} here`);
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const port = u.port ? Number(u.port) : SCHEMES[scheme];
  const target = targets.find((t) => t.scheme === scheme && t.host === host && t.port === port);
  if (!target) throw new NetError('notDeclared', `${scheme}://${u.host} is not one of this connector's destinations`);
  if (deny && deny(target)) throw new NetError('notDeclared', `${scheme}://${u.host} is LibreShard itself`);
  return { url: u, target };
}

// Which addresses a destination's name may resolve to
function addressFits(kind, host, address) {
  if (host === 'localhost') return isLoopback(address);
  if (kind === 'user') return true;
  if (kind === 'lan') return isPrivateAddress(address) && !isLoopback(address);
  if (kind === 'internet') return isPublicAddress(address);
  return isLoopback(address);
}

// dns.lookup for one destination: every address the name resolves to must fit (the connection may
// use any of them), and none may be a denied one (a name the user typed for this PC)
function guardedLookup(target, lookup = dns.lookup, deny = null) {
  return (hostname, options, cb) => {
    if (typeof options === 'function') { cb = options; options = {}; }
    lookup(hostname, { ...options, all: true }, (err, addrs) => {
      if (err) return cb(err);
      const list = Array.isArray(addrs) ? addrs : [{ address: addrs, family: isIP(addrs) }];
      if (!list.length || list.some((a) => !addressFits(target.kind, target.host, a.address) || (deny && deny({ ...target, host: a.address })))) {
        const e = new Error(`${hostname} resolves somewhere this connector may not go`);
        e.code = 'EDESTINATION';
        return cb(e);
      }
      if (options.all) cb(null, list);
      else cb(null, list[0].address, list[0].family);
    });
  };
}

// A literal IP of a destination: checked here, since no lookup runs for it
function checkLiteral(target) {
  if (isIP(target.host) && !addressFits(target.kind, target.host, target.host)) throw new NetError('notDeclared', 'That address is not allowed');
}

function cleanHeaders(headers) {
  const out = {};
  if (headers === undefined || headers === null) return out;
  if (typeof headers !== 'object' || Array.isArray(headers)) throw new NetError('badRequest', 'Headers must be an object');
  const entries = Object.entries(headers);
  if (entries.length > LIMITS.headers) throw new NetError('badRequest', 'Too many headers');
  for (const [k, v] of entries) {
    if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/.test(k) || FORBIDDEN_HEADERS.test(k)) throw new NetError('badRequest', `The header "${k}" is not allowed`);
    if (typeof v !== 'string' || v.length > 8192 || /[\r\n]/.test(v)) throw new NetError('badRequest', `The header "${k}" has an invalid value`);
    out[k] = v;
  }
  return out;
}

// An HTTP request to a declared destination. init: { method, headers, body (text) }. Resolves with
// { status, statusText, headers, body } (the body as text, up to LIMITS.responseBytes); rejects
// with a NetError (badUrl, notDeclared, badRequest, tooManyRedirects, tooBig, timeout, network).
// `transport` and `lookup` are injectable for tests.
async function request(value, init = {}, { targets, deny, limits = LIMITS, lookup, transport } = {}) {
  const method = String(init.method || 'GET').toUpperCase();
  if (!METHODS.includes(method)) throw new NetError('badRequest', `The method ${method} is not allowed`);
  const headers = cleanHeaders(init.headers);
  const body = init.body === undefined || init.body === null ? null : init.body;
  if (body !== null && typeof body !== 'string') throw new NetError('badRequest', 'The body must be text');
  if (body !== null && Buffer.byteLength(body) > limits.requestBytes) throw new NetError('tooBig', 'The body is too big');
  if (body !== null && (method === 'GET' || method === 'HEAD')) throw new NetError('badRequest', `A ${method} request has no body`);

  let { url, target } = match(value, targets, ['http', 'https'], deny);
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, limits.timeoutMs);
  try {
    for (let hops = 0; ; hops++) {
      checkLiteral(target);
      const res = await send(url, { method, headers, body, lookup: guardedLookup(target, lookup, deny), signal: controller.signal, transport });
      const status = res.statusCode;
      if (status >= 300 && status < 400 && res.headers.location) {
        res.resume();
        if (hops >= limits.redirects) throw new NetError('tooManyRedirects', 'Too many redirects');
        ({ url, target } = match(new URL(res.headers.location, url).href, targets, ['http', 'https'], deny));
        continue;
      }
      if (Number(res.headers['content-length']) > limits.responseBytes) { res.destroy(); throw new NetError('tooBig', 'The answer is too big'); }
      const chunks = [];
      let bytes = 0;
      for await (const chunk of res) {
        bytes += chunk.length;
        if (bytes > limits.responseBytes) { res.destroy(); throw new NetError('tooBig', 'The answer is too big'); }
        chunks.push(chunk);
      }
      const outHeaders = {};
      for (const [k, v] of Object.entries(res.headers)) if (k !== 'set-cookie') outHeaders[k] = Array.isArray(v) ? v.join(', ') : String(v);
      return { status, statusText: res.statusMessage || '', headers: outHeaders, body: Buffer.concat(chunks).toString('utf8'), url: url.href };
    }
  } catch (e) {
    if (e instanceof NetError) throw e;
    if (timedOut) throw new NetError('timeout', 'No answer in time');
    if (e && e.code === 'EDESTINATION') throw new NetError('notDeclared', e.message);
    throw new NetError('network', e && (e.code || e.message));
  } finally {
    clearTimeout(timer);
  }
}

function send(url, { method, headers, body, lookup, signal, transport }) {
  const lib = transport || (url.protocol === 'https:' ? https : http);
  return new Promise((resolve, reject) => {
    const req = lib.request(url, { method, headers: { 'User-Agent': 'LibreShard', ...headers }, lookup, signal }, resolve);
    req.on('error', reject);
    req.end(body === null ? undefined : body);
  });
}

// A WebSocket to a declared destination, with the same checks as request(). Returns the `ws`
// client; its events are the caller's. Throws a NetError right away if the address isn't allowed.
function socket(value, { targets, deny, protocols, limits = LIMITS, lookup, WebSocketImpl = WebSocket } = {}) {
  const { url, target } = match(value, targets, ['ws', 'wss'], deny);
  checkLiteral(target);
  if (protocols !== undefined && (!Array.isArray(protocols) || protocols.length > 10 || protocols.some((p) => typeof p !== 'string' || !/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,64}$/.test(p)))) {
    throw new NetError('badRequest', 'Invalid subprotocols');
  }
  return new WebSocketImpl(url.href, protocols || [], {
    lookup: guardedLookup(target, lookup, deny),
    handshakeTimeout: limits.handshakeMs,
    maxPayload: limits.messageBytes,
    followRedirects: false,
    headers: { 'User-Agent': 'LibreShard' },
  });
}

module.exports = { resolveTargets, match, request, socket, send, guardedLookup, addressFits, checkLiteral, cleanHeaders, NetError, LIMITS };
