// Preload of a connector's hidden page (connectors/host.js): the page's only way to the rest of
// LibreShard, exposed as window.Connector. Everything goes to the main process as messages, which
// checks them; nothing here trusts the page. A sandboxed preload has no Node, only these modules.
const { contextBridge, ipcRenderer } = require('electron');

const out = (msg) => ipcRenderer.send('connector:msg', msg);
const actions = new Map(); // action id → the page's handler
const sockets = new Map(); // sock id → { listeners }
const waiting = new Map(); // req id → { resolve, reject }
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
    case 'fetch.result':
    case 'store.result': {
      const w = waiting.get(msg.req);
      if (!w) return;
      waiting.delete(msg.req);
      if (!msg.ok) {
        const err = new Error((msg.error && msg.error.message) || msg.error || 'Failed');
        if (msg.error && msg.error.code) err.code = msg.error.code;
        return w.reject(err);
      }
      if (msg.type === 'fetch.result') {
        const r = msg.response;
        return w.resolve({ status: r.status, statusText: r.statusText, ok: r.status >= 200 && r.status < 300, headers: r.headers, body: r.body, url: r.url });
      }
      return w.resolve(msg.value === undefined ? null : msg.value);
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
