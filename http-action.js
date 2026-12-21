// "Web request" (0.8): one more way to carry out an action, chosen only on the PC, like "Open". The
// user types the method, the address, the headers and the body in the Actions window; a tap sends it
// (a webhook: Home Assistant, n8n, Node-RED, IFTTT). Only the answer's status counts: its body is
// never read, and the tablet only learns the name the user gave it.
//
// - It goes through connectors/net.js, as a connector's requests do: checked when connecting, never
//   to LibreShard itself (`deny`), whatever name or address reaches it.
// - 10 seconds, at most 3 redirects and only to the same host (http to https, another path), so a
//   secret header never travels to a server the user didn't type. 301, 302 and 303 go on as a GET
//   without the body, as browsers do; 307 and 308 keep the method and the body.
// - A header marked secret is kept encrypted apart, in <userData>/web-secrets.json (WebSecrets), so
//   it stays out of action-bindings.json and of backups; the binding only names it.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { match, guardedLookup, checkLiteral, send, NetError } = require('./connectors/net');
const { SECRET_REF } = require('./actions');

const LIMITS = { timeoutMs: 10000, redirects: 3 };
const DEFAULT_PORT = { http: 80, https: 443 };

// Where a request may go: the address the user typed, and the same host on the usual http and
// https ports (a server that moves to https). kind 'user': whatever it resolves to, as typed.
function targetsFor(url) {
  const u = new URL(url);
  const scheme = u.protocol.slice(0, -1);
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const port = u.port ? Number(u.port) : DEFAULT_PORT[scheme];
  const out = [{ scheme, host, port, kind: 'user' }];
  for (const [s, p] of Object.entries(DEFAULT_PORT)) if (!out.some((x) => x.scheme === s && x.port === p)) out.push({ scheme: s, host, port: p, kind: 'user' });
  return out;
}

// A body with no Content-Type of its own: JSON if it reads as JSON, else plain text
function contentType(body) {
  try { JSON.parse(body); return 'application/json'; } catch { return 'text/plain; charset=utf-8'; }
}

// Sends a binding's request ({ method, url, headers, body?, name }, actions.cleanHttp). `secret(ref)`
// resolves a secret header's value, or null when it's gone (a backup from another PC). Resolves
// { ok: true, status } for a 2xx answer, or { ok: false, reason, status? } with reason one of
// status (another answer), secret, self (LibreShard itself), redirect (to another host),
// tooManyRedirects, timeout, network, badUrl.
async function sendWebRequest(http, { secret = async () => null, deny = null, lookup, transport, limits = LIMITS } = {}) {
  const headers = {};
  for (const h of http.headers || []) {
    if (h.secret !== undefined) {
      const v = typeof h.secret === 'string' && SECRET_REF.test(h.secret) ? await secret(h.secret) : null;
      if (typeof v !== 'string' || !v) return { ok: false, reason: 'secret' };
      headers[h.name] = v;
    } else headers[h.name] = h.value;
  }
  let method = http.method;
  let body = http.body === undefined ? null : http.body;
  if (body !== null && !Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) headers['Content-Type'] = contentType(body);

  let targets;
  try { targets = targetsFor(http.url); } catch { return { ok: false, reason: 'badUrl' }; }
  if (deny && deny(targets[0])) return { ok: false, reason: 'self' };
  let url;
  let target;
  try { ({ url, target } = match(http.url, targets, ['http', 'https'], deny)); } catch { return { ok: false, reason: 'badUrl' }; }

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, limits.timeoutMs);
  try {
    for (let hops = 0; ; hops++) {
      checkLiteral(target);
      const res = await send(url, { method, headers, body, lookup: guardedLookup(target, lookup, deny), signal: controller.signal, transport });
      const status = res.statusCode;
      // Only the status matters: the answer itself is never read
      res.destroy();
      if (status >= 300 && status < 400 && res.headers.location) {
        if (hops >= limits.redirects) return { ok: false, reason: 'tooManyRedirects' };
        try {
          ({ url, target } = match(new URL(res.headers.location, url).href, targets, ['http', 'https'], deny));
        } catch {
          return { ok: false, reason: 'redirect' };
        }
        if (status !== 307 && status !== 308) {
          method = 'GET';
          body = null;
          for (const k of Object.keys(headers)) if (k.toLowerCase() === 'content-type') delete headers[k];
        }
        continue;
      }
      return status >= 200 && status < 300 ? { ok: true, status } : { ok: false, reason: 'status', status };
    }
  } catch (e) {
    if (timedOut) return { ok: false, reason: 'timeout' };
    if (e instanceof NetError) return { ok: false, reason: e.code === 'notDeclared' ? 'self' : 'network' };
    if (e && e.code === 'EDESTINATION') return { ok: false, reason: 'self' };
    return { ok: false, reason: 'network' };
  } finally {
    clearTimeout(timer);
  }
}

// The values of secret headers, encrypted by `secrets` ({ encrypt, decrypt }, safeStorage in the
// app, as connectors' secrets), in one JSON file: { ref: encrypted }.
class WebSecrets {
  constructor({ file, secrets }) {
    this.file = file;
    this.secrets = secrets;
  }

  read() {
    try {
      const v = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
    } catch {
      return {};
    }
  }

  write(all) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(all, null, 2) + '\n');
    fs.renameSync(tmp, this.file);
  }

  // Keeps a value and returns its new reference
  async put(value) {
    const enc = await this.secrets.encrypt(value);
    const all = this.read();
    let ref;
    do { ref = crypto.randomBytes(8).toString('hex'); } while (ref in all);
    all[ref] = enc;
    this.write(all);
    return ref;
  }

  has(ref) { return typeof ref === 'string' && SECRET_REF.test(ref) && Object.prototype.hasOwnProperty.call(this.read(), ref); }

  // The value, or null when it's gone or can't be decrypted (a profile moved to another PC)
  async get(ref) {
    if (!this.has(ref)) return null;
    try {
      const v = await this.secrets.decrypt(this.read()[ref]);
      return typeof v === 'string' && v ? v : null;
    } catch {
      return null;
    }
  }

  // Forgets every value no binding names any more
  prune(used) {
    const all = this.read();
    const keep = Object.fromEntries(Object.entries(all).filter(([ref]) => used.has(ref)));
    if (Object.keys(keep).length !== Object.keys(all).length) this.write(keep);
  }
}

// Every secret reference the bindings name: { shard: Map(action → binding) }
function secretRefs(bindings) {
  const out = new Set();
  for (const map of bindings.values()) {
    for (const b of map.values()) for (const h of (b.http && b.http.headers) || []) if (h.secret) out.add(h.secret);
  }
  return out;
}

module.exports = { sendWebRequest, targetsFor, WebSecrets, secretRefs, LIMITS };
