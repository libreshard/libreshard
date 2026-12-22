// Preload of a connector's hidden page (connectors/host.js): the page's only way to the rest of
// LibreShard, exposed as window.Connector. Everything goes to the main process as messages, which
// checks them; nothing here trusts the page. A sandboxed preload has no Node, only these modules.
const { contextBridge, ipcRenderer } = require('electron');

const out = (msg) => ipcRenderer.send('connector:msg', msg);
const actions = new Map(); // action id → the page's handler
const sockets = new Map(); // sock id → { listeners }, WebSockets and TCP/UDP sockets alike
const waiting = new Map(); // req id → { resolve, reject }
const watches = new Map(); // watch id → the page's callback
const calls = new Map(); // gRPC stream id → { listeners }
let settings = null;
let settingsReady;
const settingsPromise = new Promise((resolve) => { settingsReady = resolve; });
let seq = 0;

const ask = (msg) => new Promise((resolve, reject) => {
  const req = ++seq;
  waiting.set(req, { resolve, reject });
  out({ ...msg, req });
});

const toText = (v) => {
  if (typeof v === 'string') return v;
  if (v instanceof Error) return v.message;
  try { return JSON.stringify(v); } catch { return String(v); }
};

function toBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
// Bytes from what a connector passes: a Uint8Array (or another view), an ArrayBuffer, or text as UTF-8
function bytesOf(data, what) {
  if (typeof data === 'string') return new TextEncoder().encode(data);
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  throw new TypeError(`${what} takes a Uint8Array, an ArrayBuffer or text`);
}

function fromBase64(text) {
  const s = atob(text);
  const bytes = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
  return bytes;
}

async function runAction(msg) {
  const handler = actions.get(msg.action);
  if (!handler) return out({ type: 'reply', req: msg.req, ok: false, error: `No handler for "${msg.action}"` });
  try {
    const r = await handler({ value: msg.value, params: msg.params || {} });
    // A handler says it failed by throwing, or by returning false or { ok: false, error }
    if (r === false || (r && r.ok === false)) out({ type: 'reply', req: msg.req, ok: false, error: toText(r && r.error) });
    else out({ type: 'reply', req: msg.req, ok: true });
  } catch (e) {
    out({ type: 'reply', req: msg.req, ok: false, error: toText(e) });
  }
}

ipcRenderer.on('connector', (_e, msg) => {
  if (!msg || typeof msg !== 'object') return;
  switch (msg.type) {
    // The watchdog: a page whose JS is stuck can't answer this either (same thread)
    case 'ping': return out({ type: 'pong', n: msg.n });
    case 'settings':
      settings = msg.values || {};
      return settingsReady(settings);
    case 'action': return void runAction(msg);
    case 'files.event': {
      const cb = watches.get(msg.watch);
      if (!cb) return;
      if (msg.error) watches.delete(msg.watch);
      try { cb(msg.error ? { error: { code: msg.error.code, message: msg.error.message } } : msg.name ? { name: msg.name } : {}); } catch (e) { out({ type: 'log', level: 'error', text: toText(e) }); }
      return;
    }
    case 'grpc.event': {
      const c = calls.get(msg.call);
      if (!c) return;
      if (msg.event === 'end') calls.delete(msg.call);
      const arg = msg.event === 'message' ? fromBase64(msg.data) : { code: msg.code, status: msg.status, message: msg.message, metadata: msg.metadata || {} };
      for (const cb of c.listeners[msg.event] || []) { try { cb(arg); } catch (e) { out({ type: 'log', level: 'error', text: toText(e) }); } }
      return;
    }
    case 'grpc.result': {
      const w = waiting.get(msg.req);
      if (!w) return;
      waiting.delete(msg.req);
      // A plain object, like a file error: the contextBridge would drop an Error's code and status
      if (!msg.ok) return w.reject({ code: msg.error.code, status: msg.error.status, message: msg.error.message, metadata: msg.error.metadata || {} });
      return w.resolve({ message: fromBase64(msg.value.data), metadata: msg.value.metadata || {} });
    }
    case 'fetch.result':
    case 'files.result':
    case 'store.result': {
      const w = waiting.get(msg.req);
      if (!w) return;
      waiting.delete(msg.req);
      if (!msg.ok) {
        const message = (msg.error && msg.error.message) || msg.error || 'Failed';
        // The contextBridge copies only an Error's message: a file error goes as a plain object, so
        // the connector gets its code too
        if (msg.type === 'files.result') return w.reject({ code: (msg.error && msg.error.code) || 'unreadable', message });
        const err = new Error(message);
        if (msg.error && msg.error.code) err.code = msg.error.code;
        return w.reject(err);
      }
      if (msg.type === 'fetch.result') {
        const r = msg.response;
        return w.resolve({ status: r.status, statusText: r.statusText, ok: r.status >= 200 && r.status < 300, headers: r.headers, body: r.body, url: r.url });
      }
      return w.resolve(msg.value === undefined ? null : msg.value);
    }
    case 'sock.event': {
      const s = sockets.get(msg.sock);
      if (!s) return;
      if (msg.event === 'open') s.state = 1;
      if (msg.event === 'close') { s.state = 3; sockets.delete(msg.sock); }
      const arg = msg.event === 'data' ? (s.osc ? msg.packet : fromBase64(msg.data)) : msg.event === 'error' ? { message: msg.message } : undefined;
      for (const cb of s.listeners[msg.event] || []) { try { cb(arg); } catch (e) { out({ type: 'log', level: 'error', text: toText(e) }); } }
      return;
    }
    case 'ws.event': {
      const s = sockets.get(msg.sock);
      if (!s) return;
      if (msg.event === 'open') s.state = 1;
      if (msg.event === 'close') { s.state = 3; sockets.delete(msg.sock); }
      const data = msg.event === 'message' ? (msg.binary ? fromBase64(msg.data) : msg.data) : undefined;
      const arg = msg.event === 'message' ? data : msg.event === 'close' ? { code: msg.code, reason: msg.reason } : msg.event === 'error' ? { message: msg.message } : { protocol: msg.protocol };
      for (const cb of s.listeners[msg.event] || []) { try { cb(arg); } catch (e) { out({ type: 'log', level: 'error', text: toText(e) }); } }
      return;
    }
    default:
  }
});

// The page has run its main script (module scripts included): LibreShard sends the settings and
// starts the watchdog
window.addEventListener('DOMContentLoaded', () => out({ type: 'hello' }));

contextBridge.exposeInMainWorld('Connector', {
  // The settings, secrets included. When the user changes them, the connector starts again.
  settings: () => settingsPromise.then((v) => ({ ...v })),
  // handler({ value, params }) runs when a shard's button uses this action. Throw (or return false,
  // or { ok: false, error }) to report a failure; it has 5 seconds.
  onAction: (id, handler) => { if (typeof id === 'string' && typeof handler === 'function') actions.set(id, handler); },
  // Merges these values into the published state; null removes a key. Only declared keys, with
  // their declared types.
  setState: (values) => out({ type: 'state', values }),
  // 'connected', 'connecting', 'disconnected' or 'error', with a short message for the PC window
  setStatus: (status, message = '') => out({ type: 'status', status, message: toText(message) }),
  // An HTTP request, opened by LibreShard, to one of the manifest's destinations. init: { method,
  // headers, body (text) }. Resolves with { status, statusText, ok, headers, body (text), url }.
  fetch: (url, init = {}) => ask({ type: 'fetch', url: String(url), init: { method: init.method, headers: init.headers, body: init.body } }),
  // A WebSocket, opened by LibreShard, to one of the manifest's destinations. Returns { on(event,
  // cb), send(data), close(code, reason), readyState() }; events: open, message (text, or a
  // Uint8Array for binary), error, close ({ code, reason }).
  ws: (url, protocols) => {
    const sock = ++seq;
    const s = { listeners: {}, state: 0 };
    sockets.set(sock, s);
    out({ type: 'ws.open', sock, url: String(url), protocols: Array.isArray(protocols) ? protocols : protocols === undefined ? undefined : [protocols] });
    return {
      on: (event, cb) => { if (typeof cb === 'function') (s.listeners[event] = s.listeners[event] || []).push(cb); },
      send: (data) => {
        if (typeof data === 'string') out({ type: 'ws.send', sock, data });
        else if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
          const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
          out({ type: 'ws.send', sock, data: toBase64(bytes), binary: true });
        }
      },
      close: (code, reason) => out({ type: 'ws.close', sock, code, reason }),
      readyState: () => s.state,
    };
  },
  // A TCP or UDP socket of bytes, opened by LibreShard, to one of the manifest's tcp:// or udp://
  // destinations ("udp://192.168.1.20:10023"). Returns { on(event, cb), send(data), close(),
  // readyState() }; events: open, data (a Uint8Array: a piece of the TCP stream, or one UDP
  // datagram), error ({ message }), close. send() takes a Uint8Array, an ArrayBuffer or text (sent
  // as UTF-8). With { osc: true } (UDP only) it sends and receives OSC packets instead:
  // send({ address: '/ch/01/mix/on', args: [1] }), and data gives { address, args, types } or a
  // bundle { bundle: true, time, packets }.
  socket: (url, options = {}) => {
    const sock = ++seq;
    const osc = !!(options && options.osc === true);
    const s = { listeners: {}, state: 0, osc };
    sockets.set(sock, s);
    out({ type: 'sock.open', sock, url: String(url), osc });
    return {
      on: (event, cb) => { if (typeof cb === 'function') (s.listeners[event] = s.listeners[event] || []).push(cb); },
      send: (data) => {
        if (osc) return out({ type: 'sock.send', sock, packet: data });
        out({ type: 'sock.send', sock, data: toBase64(bytesOf(data, 'send()')) });
      },
      close: () => out({ type: 'sock.close', sock }),
      readyState: () => s.state,
    };
  },
  // gRPC calls (0.8.1), made by LibreShard, to one of the manifest's grpc:// (cleartext) or grpcs://
  // (TLS) destinations. Messages are bytes: the connector encodes and decodes them with its own
  // schema (protobufjs, say). `method` is "package.Service/Method"; options: { metadata: { key:
  // 'text' } (lowercase keys; a "-bin" key takes base64), timeout (ms) }.
  // unary(url, method, bytes, options) resolves with { message (a Uint8Array), metadata }; a unary
  // call has 30 s unless `timeout` says otherwise. stream(url, method, bytes, options) is a server
  // stream: returns { on(event, cb), cancel() }, with the events message (a Uint8Array) and end
  // (once, last). A failure, and every end, is a plain { code, status, message, metadata }: status
  // is gRPC's (0 is OK, 16 UNAUTHENTICATED…) and code its name ("UNAUTHENTICATED"), or notDeclared,
  // badUrl, badRequest or busy, with no status, when LibreShard refused the call.
  grpc: {
    unary: (url, method, bytes, options = {}) => ask({
      type: 'grpc.unary', url: String(url), method: String(method), data: toBase64(bytesOf(bytes === undefined ? new Uint8Array(0) : bytes, 'unary()')),
      metadata: options.metadata, timeout: options.timeout,
    }),
    stream: (url, method, bytes, options = {}) => {
      const call = ++seq;
      const c = { listeners: {} };
      calls.set(call, c);
      out({
        type: 'grpc.open', call, url: String(url), method: String(method), data: toBase64(bytesOf(bytes === undefined ? new Uint8Array(0) : bytes, 'stream()')),
        metadata: options.metadata, timeout: options.timeout,
      });
      return {
        on: (event, cb) => { if (typeof cb === 'function') (c.listeners[event] = c.listeners[event] || []).push(cb); },
        cancel: () => { if (calls.has(call)) out({ type: 'grpc.cancel', call }); },
      };
    },
  },
  // The files and folders the user picked on the PC for the manifest's "files" entries, read by the
  // entry's id, never written. read(id, { name, start }) resolves with { text, size, modified }: the
  // file (or, for a folder, the file called `name` in it) as UTF-8 text from byte `start` (0 by
  // default) to the end, up to 5 MB, with the whole file's size, so a growing log can be read from
  // where it was left. list(id) resolves with a folder's files: [{ name, size, modified }].
  // watch(id, cb) calls cb({ name }) (cb({}) for a file) when something changes, or cb({ error })
  // if it can't be watched, and returns a function that stops it. A failure is { code, message }
  // (not an Error), with code one of notChosen (not picked on the PC yet), notFound, badName,
  // tooBig, busy, unknownFile, badRequest or unreadable.
  files: {
    read: (id, options = {}) => ask({ type: 'files.read', file: String(id), name: options.name === undefined ? undefined : String(options.name), start: options.start }),
    list: (id) => ask({ type: 'files.list', file: String(id) }),
    watch: (id, cb) => {
      if (typeof cb !== 'function') throw new TypeError('watch(id, cb) needs a callback');
      const watch = ++seq;
      watches.set(watch, cb);
      out({ type: 'files.watch', watch, file: String(id) });
      return () => { if (watches.delete(watch)) out({ type: 'files.unwatch', watch }); };
    },
  },
  // The connector's own data, kept between runs (up to 256 KB of JSON)
  store: {
    get: () => ask({ type: 'store.get' }),
    set: (value) => ask({ type: 'store.set', value }),
  },
  // A line for the connector's log, shown in its details on the PC
  log: (...args) => out({ type: 'log', level: 'info', text: args.map(toText).join(' ') }),
  warn: (...args) => out({ type: 'log', level: 'warn', text: args.map(toText).join(' ') }),
  error: (...args) => out({ type: 'log', level: 'error', text: args.map(toText).join(' ') }),
});
