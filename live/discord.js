// Discord's voice (0.8.2): buttons that mute and deafen the user in Discord, lit while they are,
// through Discord's local RPC (its IPC pipe), from the main process (an isolated connector can't
// open pipes). Discord only lets applications it approved change the voice settings of anyone, so
// each user makes their own application in Discord's developer portal (docs/discord.md) and gives
// LibreShard its id and secret in Settings → Discord. Once, LibreShard asks Discord to authorize it
// (AUTHORIZE: Discord shows the user a prompt) and exchanges the code for a token at discord.com
// with the secret; from then on it renews the token there by itself (each lasts 7 days). Those two
// requests are this feature's only connections outside the user's network (CONTEXT §6 principle 17,
// SECURITY.md).
// - One connection stays open while Discord is set up. If Discord isn't running, drops it or doesn't
//   answer, LibreShard tries again every RETRY_MS: Discord stops answering apps that reconnect fast.
// - Discord names the user (id and name) in READY and AUTHENTICATE: never kept or logged.
// - Changes stay after LibreShard disconnects (Discord doesn't undo them).
// - While deafened Discord reports mute: false; the mute button is lit while muted or deafened.
//
// createDiscordStore({ file, secrets }): the application's id, and its secret and the tokens
// encrypted (main.js connectorSecrets). Only on this PC: never in backups, logs or the tablet.
// createDiscord({ store }): the connection, see below.
const fs = require('fs');
const path = require('path');
const net = require('net');
const crypto = require('crypto');
const { nullLog } = require('../log');

const OP = { HANDSHAKE: 0, FRAME: 1, CLOSE: 2, PING: 3, PONG: 4 };
const MAX_FRAME = 1024 * 1024;
const SCOPES = ['rpc', 'rpc.voice.read', 'rpc.voice.write'];
const TOKEN_URL = 'https://discord.com/api/oauth2/token';
// Some applications want the redirect the portal lists; docs/discord.md has the user add this one
const REDIRECT_URI = 'http://127.0.0.1';
const RETRY_MS = 30 * 1000;
const REPLY_MS = 10 * 1000;
const AUTHORIZE_MS = 3 * 60 * 1000; // the user reads Discord's prompt and accepts it
const TOKEN_TIMEOUT_MS = 15 * 1000;
const RENEW_BEFORE_MS = 24 * 60 * 60 * 1000; // renew a token that ends within a day
const CLIENT_ID = /^\d{15,25}$/;
const SECRET = /^[\x21-\x7e]{8,200}$/;
// What the connection is doing: not set up (no id and secret), Discord not running, connecting,
// waiting for the user to authorize, ready, or failed (discord.com or Discord didn't answer; it tries
// again later)
const STATUSES = ['not-set-up', 'not-running', 'connecting', 'unauthorized', 'ready', 'failed'];

// Where Discord listens: \\.\pipe\discord-ipc-N on Windows; on Linux a socket in the runtime folder,
// or in Flatpak's and Snap's own folders
function pipePaths({ platform = process.platform, env = process.env } = {}) {
  const out = [];
  if (platform === 'win32') {
    for (let n = 0; n < 10; n++) out.push('\\\\.\\pipe\\discord-ipc-' + n);
    return out;
  }
  const base = env.XDG_RUNTIME_DIR || env.TMPDIR || env.TMP || env.TEMP || '/tmp';
  const dirs = [base, path.posix.join(base, 'app', 'com.discordapp.Discord'), path.posix.join(base, 'snap.discord')];
  for (let n = 0; n < 10; n++) for (const d of dirs) out.push(path.posix.join(d, 'discord-ipc-' + n));
  return out;
}

// A frame: op (int32 LE), length (int32 LE), JSON
function encode(op, data) {
  const json = Buffer.from(JSON.stringify(data));
  const head = Buffer.alloc(8);
  head.writeInt32LE(op, 0);
  head.writeInt32LE(json.length, 4);
  return Buffer.concat([head, json]);
}

// Frames from a stream: push(chunk) calls onFrame(op, data) for each whole one; false once the
// stream is broken (an oversized frame or bad JSON), and then it takes nothing more
function createDecoder(onFrame) {
  let buf = Buffer.alloc(0);
  let broken = false;
  return {
    push(chunk) {
      if (broken) return false;
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
      while (buf.length >= 8) {
        const op = buf.readInt32LE(0);
        const len = buf.readInt32LE(4);
        if (len < 0 || len > MAX_FRAME) { broken = true; return false; }
        if (buf.length < 8 + len) break;
        let data;
        try { data = JSON.parse(buf.subarray(8, 8 + len).toString('utf8')); } catch { broken = true; return false; }
        buf = buf.subarray(8 + len);
        onFrame(op, data);
      }
      return true;
    },
  };
}

// The first pipe that takes the connection, or null (Discord isn't running)
async function openPipe(paths, connect = net.connect) {
  for (const p of paths) {
    const s = await new Promise((resolve) => {
      let sock;
      try { sock = connect(p); } catch { resolve(null); return; }
      sock.once('connect', () => { sock.removeAllListeners('error'); resolve(sock); });
      sock.once('error', () => { sock.destroy(); resolve(null); });
    });
    if (s) return s;
  }
  return null;
}

// What discord.com answered for a token: { ok, tokens: { access, refresh, expires } } or
// { ok: false, reason: 'network' | 'bad-secret' | 'denied' | 'failed', status? }. Only the error's
// short code is kept from a refusal: never a token.
async function requestToken(params, { fetch = globalThis.fetch, now = Date.now, timeoutMs = TOKEN_TIMEOUT_MS } = {}) {
  let res;
  try {
    res = await fetch(TOKEN_URL, {
      method: 'POST',
      body: new URLSearchParams(params).toString(),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'LibreShard' },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    return { ok: false, reason: 'network' };
  }
  let j = null;
  try { j = await res.json(); } catch { /* not JSON */ }
  if (res.ok && j && typeof j.access_token === 'string' && j.access_token) {
    const seconds = Number(j.expires_in) > 0 ? Number(j.expires_in) : 7 * 24 * 60 * 60;
    return { ok: true, tokens: { access: j.access_token, refresh: typeof j.refresh_token === 'string' && j.refresh_token ? j.refresh_token : null, expires: now() + seconds * 1000 } };
  }
  const error = j && typeof j.error === 'string' ? j.error.slice(0, 40) : undefined;
  const reason = res.status === 401 || error === 'invalid_client' ? 'bad-secret' : error === 'invalid_grant' ? 'denied' : res.status >= 500 ? 'network' : 'failed';
  return { ok: false, reason, status: res.status, error };
}

// - file: discord.json in the user's data folder
// - secrets: { encrypt(text), decrypt(value) } (main.js connectorSecrets)
function createDiscordStore({ file, secrets }) {
  function read() {
    try {
      const v = JSON.parse(fs.readFileSync(file, 'utf8'));
      return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
    } catch {
      return {};
    }
  }
  function write(all) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(all, null, 2) + '\n');
    fs.renameSync(tmp, file);
  }
  const plain = async (value) => {
    if (typeof value !== 'string' || !value) return null;
    try {
      const v = await secrets.decrypt(value);
      return typeof v === 'string' && v ? v : null;
    } catch {
      return null; // a profile moved to another PC
    }
  };
  return {
    // { setUp, clientId }: what the PC window may know (never the secret or the tokens)
    info() {
      const all = read();
      const clientId = typeof all.clientId === 'string' && CLIENT_ID.test(all.clientId) ? all.clientId : null;
      return { setUp: !!(clientId && typeof all.secret === 'string' && all.secret), clientId };
    },
    // { clientId, secret }, or null when not set up or the secret can't be read
    async app() {
      const { setUp, clientId } = this.info();
      if (!setUp) return null;
      const secret = await plain(read().secret);
      return secret ? { clientId, secret } : null;
    },
    // { access, refresh, expires }, or null
    async tokens() {
      const all = read();
      const access = await plain(all.access);
      if (!access) return null;
      return { access, refresh: await plain(all.refresh), expires: Number(all.expires) || 0 };
    },
    // A new application: the tokens of the old one go
    async setApp(clientId, secret) {
      write({ clientId, secret: await secrets.encrypt(secret) });
    },
    async setTokens({ access, refresh, expires }) {
      const all = read();
      write({ ...all, access: await secrets.encrypt(access), refresh: refresh ? await secrets.encrypt(refresh) : null, expires });
    },
    dropTokens() {
      const all = read();
      if (!('access' in all) && !('refresh' in all)) return;
      delete all.access;
      delete all.refresh;
      delete all.expires;
      write(all);
    },
    forget() {
      try { fs.unlinkSync(file); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    },
  };
}

// - store: createDiscordStore()
// - paths, connect: where Discord listens and how to open it (the tests pass their own)
// - fetch: for discord.com's token endpoint
// - retryMs: the wait before connecting again
// Returns { start(), info(), voice(), toggle('mute' | 'deaf'), authorize(), setApp(id, secret),
// forget(), onChange(cb) → stop, close() }
function createDiscord({
  store, paths = pipePaths(), connect = net.connect, fetch = globalThis.fetch, log = nullLog, now = Date.now,
  retryMs = RETRY_MS, replyMs = REPLY_MS, authorizeMs = AUTHORIZE_MS,
} = {}) {
  let status = 'not-set-up';
  let voice = null; // { mute, deaf } while ready
  let sock = null;
  let ready = false; // READY came on this connection
  let onReady = null;
  let starting = null;
  let authorizing = false;
  let timer = null;
  let closed = false;
  let gen = 0;
  const pending = new Map(); // nonce → resolve
  const subs = new Set();

  const emit = () => { for (const cb of [...subs]) { try { cb(); } catch (e) { log.error('discord-listener-failed', { error: e }); } } };
  function setStatus(s) {
    if (s === status) return;
    status = s;
    if (s !== 'ready') voice = null;
    emit();
  }
  function setVoice(d) {
    if (!d || typeof d.mute !== 'boolean') return;
    const next = { mute: d.mute, deaf: d.deaf === true };
    if (voice && voice.mute === next.mute && voice.deaf === next.deaf) return;
    voice = next;
    emit();
  }

  function schedule(ms = retryMs) {
    clearTimeout(timer);
    timer = null;
    if (closed) return;
    timer = setTimeout(() => { timer = null; start(); }, ms);
    if (timer.unref) timer.unref();
  }

  // Ends this connection (the next one starts by schedule() or a user's action)
  function drop() {
    const s = sock;
    sock = null;
    ready = false;
    onReady = null;
    for (const resolve of pending.values()) resolve(null);
    pending.clear();
    if (s) s.destroy();
  }

  function attach(s) {
    sock = s;
    ready = false;
    const write = (op, data) => { if (sock === s && !s.destroyed) s.write(encode(op, data)); };
    const decoder = createDecoder((op, msg) => {
      if (sock !== s) return;
      if (op === OP.PING) return write(OP.PONG, msg);
      if (op === OP.CLOSE) { log.info('discord-closed', { code: msg && msg.code }); return s.destroy(); }
      if (op !== OP.FRAME || !msg || typeof msg !== 'object') return;
      if (msg.nonce && pending.has(msg.nonce)) {
        const resolve = pending.get(msg.nonce);
        pending.delete(msg.nonce);
        return resolve(msg);
      }
      if (msg.cmd === 'DISPATCH' && msg.evt === 'READY') {
        // READY names the user: only that it came is kept
        ready = true;
        if (onReady) onReady();
        return;
      }
      if (msg.cmd === 'DISPATCH' && msg.evt === 'VOICE_SETTINGS_UPDATE' && status === 'ready') setVoice(msg.data);
    });
    s.on('data', (chunk) => { if (!decoder.push(chunk)) { log.warn('discord-bad-frame'); s.destroy(); } });
    s.on('error', () => {});
    s.on('close', () => {
      if (sock !== s) return;
      drop();
      if (closed) return;
      if (!store.info().setUp) return setStatus('not-set-up');
      log.info('discord-disconnected');
      setStatus('not-running');
      schedule();
    });
    write(OP.HANDSHAKE, { v: 1, client_id: s.clientId });
  }

  // A command, and Discord's answer (null when the connection ends or it takes longer than ms)
  function send(cmd, args, evt, ms = replyMs) {
    const s = sock;
    if (!s || s.destroyed) return Promise.resolve(null);
    return new Promise((resolve) => {
      const nonce = crypto.randomUUID();
      const t = setTimeout(() => { if (pending.delete(nonce)) resolve(null); }, ms);
      pending.set(nonce, (msg) => { clearTimeout(t); resolve(msg); });
      s.write(encode(OP.FRAME, { cmd, args, ...(evt ? { evt } : {}), nonce }));
    });
  }
  const failed = (r) => !r || r.evt === 'ERROR';
  const errorCode = (r) => (r && r.data && Number.isInteger(r.data.code) ? r.data.code : undefined);

  async function authenticate(access) {
    const r = await send('AUTHENTICATE', { access_token: access });
    if (failed(r)) log.info('discord-auth-refused', { code: errorCode(r), answered: !!r });
    return !failed(r);
  }

  // The voice settings, and their changes from now on. g: the connection's generation (a restart
  // in between ends it)
  async function follow(g) {
    const v = await send('GET_VOICE_SETTINGS', {});
    if (g !== gen) return undefined;
    if (failed(v)) {
      log.info('discord-voice-refused', { code: errorCode(v) });
      return setStatus(v ? 'unauthorized' : 'failed');
    }
    const sub = await send('SUBSCRIBE', {}, 'VOICE_SETTINGS_UPDATE');
    if (g !== gen) return undefined;
    if (failed(sub)) log.info('discord-subscribe-failed', { code: errorCode(sub) });
    setStatus('ready');
    setVoice(v.data);
    log.info('discord-ready');
  }

  // A new token from the refresh token: the new tokens, or null. A refusal forgets them (the user
  // authorizes again); a network failure keeps them for the next try.
  async function renew(app, tokens) {
    if (!tokens.refresh) return null;
    const r = await requestToken({ client_id: app.clientId, client_secret: app.secret, grant_type: 'refresh_token', refresh_token: tokens.refresh }, { fetch, now });
    if (r.ok) {
      const next = { ...r.tokens, refresh: r.tokens.refresh || tokens.refresh };
      await store.setTokens(next);
      log.info('discord-token-renewed');
      return next;
    }
    log.info('discord-renew-failed', { reason: r.reason, status: r.status, error: r.error });
    if (r.reason !== 'network') store.dropTokens();
    return r.reason === 'network' ? { network: true } : null;
  }

  // After READY: the saved token (renewed if it ends soon or Discord refuses it), then the voice
  async function signIn(app, g) {
    let tokens = await store.tokens();
    if (g !== gen) return undefined;
    if (!tokens) return setStatus('unauthorized');
    if (tokens.expires - now() < RENEW_BEFORE_MS) {
      const next = await renew(app, tokens);
      if (g !== gen) return undefined;
      if (next && next.network) {
        // Still usable until it ends: try it, and renew again on the next connection
        if (tokens.expires <= now()) { setStatus('failed'); drop(); return schedule(); }
      } else tokens = next;
    }
    if (tokens && await authenticate(tokens.access)) return g === gen ? follow(g) : undefined;
    if (g !== gen || !sock) return undefined;
    if (tokens) {
      const next = await renew(app, tokens);
      if (g !== gen) return undefined;
      if (next && next.network) { setStatus('failed'); drop(); return schedule(); }
      if (next && await authenticate(next.access)) return g === gen ? follow(g) : undefined;
      if (g !== gen) return undefined;
    }
    return setStatus('unauthorized');
  }

  async function run() {
    const g = gen;
    const app = await store.app();
    if (g !== gen || closed) return;
    if (!app) return setStatus('not-set-up');
    setStatus('connecting');
    const s = await openPipe(paths, connect);
    if (g !== gen || closed) { if (s) s.destroy(); return; }
    if (!s) { setStatus('not-running'); return schedule(); }
    s.clientId = app.clientId;
    let wait;
    const gotReady = new Promise((resolve) => {
      onReady = () => resolve(true);
      wait = setTimeout(() => resolve(false), replyMs);
    });
    attach(s);
    const answered = await gotReady;
    clearTimeout(wait);
    if (!answered || sock !== s) {
      if (sock === s) {
        // Discord took the connection but didn't answer: it stops answering apps that reconnect fast
        log.info('discord-no-ready');
        drop();
        setStatus('not-running');
        schedule();
      }
      return;
    }
    onReady = null;
    log.info('discord-connected');
    await signIn(app, g);
  }

  // Connects now, unless connected or connecting (the same promise then). A run that a restart
  // ended neither touches the new one's promise nor its status.
  function start() {
    if (closed || sock) return Promise.resolve();
    if (!starting) {
      clearTimeout(timer);
      timer = null;
      const g = gen;
      const p = run()
        .catch((e) => {
          log.error('discord-failed', { error: e });
          if (g !== gen) return;
          drop();
          setStatus('failed');
          schedule();
        })
        .finally(() => { if (starting === p) starting = null; });
      starting = p;
    }
    return starting;
  }

  // Ends the connection and starts over with what the store has now
  function restart() {
    gen++;
    clearTimeout(timer);
    timer = null;
    drop();
    starting = null;
    setStatus(store.info().setUp ? 'connecting' : 'not-set-up');
    return start();
  }

  // Exchanges AUTHORIZE's code for tokens. Without a redirect first, as Discord's RPC needs none;
  // some applications want the one they list, so it tries again with it.
  async function exchange(app, code) {
    const params = { client_id: app.clientId, client_secret: app.secret, grant_type: 'authorization_code', code };
    let r = await requestToken(params, { fetch, now });
    if (!r.ok && r.status === 400 && r.error !== 'invalid_client') r = await requestToken({ ...params, redirect_uri: REDIRECT_URI }, { fetch, now });
    if (!r.ok) log.info('discord-token-failed', { reason: r.reason, status: r.status, error: r.error });
    return r;
  }

  return {
    start,
    STATUSES,
    // For the PC window: { setUp, clientId, status, authorizing }
    info: () => ({ ...store.info(), status, authorizing }),
    voice: () => (status === 'ready' ? voice : null),
    onChange(cb) {
      subs.add(cb);
      return () => subs.delete(cb);
    },

    // A button: mute flips muted (while deafened it undeafens too, as Discord's own button does), deaf
    // flips deafened. → { ok } or { ok: false, reason: 'not-set-up' | 'unauthorized' | 'not-running' | 'failed' }
    async toggle(which) {
      if (status !== 'ready' || !voice) {
        return { ok: false, reason: status === 'not-set-up' || status === 'unauthorized' ? status : status === 'failed' ? 'failed' : 'not-running' };
      }
      const args = which === 'deaf' ? { deaf: !voice.deaf } : voice.mute || voice.deaf ? { mute: false, deaf: false } : { mute: true };
      const r = await send('SET_VOICE_SETTINGS', args);
      if (failed(r)) {
        log.info('discord-set-failed', { code: errorCode(r), answered: !!r });
        return { ok: false, reason: 'failed' };
      }
      setVoice(r.data);
      return { ok: true };
    },

    // Settings → Discord → Authorize: Discord asks the user, then the code becomes tokens.
    // → { ok } or { ok: false, reason: 'not-set-up' | 'not-running' | 'busy' | 'denied' | 'timeout' |
    // 'bad-secret' | 'network' | 'failed' }
    async authorize() {
      if (authorizing) return { ok: false, reason: 'busy' };
      if (!store.info().setUp) return { ok: false, reason: 'not-set-up' };
      authorizing = true;
      emit();
      try {
        await start();
        if (!sock || !ready) return { ok: false, reason: 'not-running' };
        if (status === 'ready') return { ok: true };
        const app = await store.app();
        if (!app) return { ok: false, reason: 'not-set-up' };
        log.info('discord-authorize');
        const r = await send('AUTHORIZE', { client_id: app.clientId, scopes: SCOPES }, undefined, authorizeMs);
        if (!r) return { ok: false, reason: sock ? 'timeout' : 'not-running' };
        if (failed(r) || !r.data || typeof r.data.code !== 'string' || !r.data.code) {
          log.info('discord-authorize-refused', { code: errorCode(r) });
          return { ok: false, reason: 'denied' };
        }
        const ex = await exchange(app, r.data.code);
        if (!ex.ok) return { ok: false, reason: ex.reason };
        await store.setTokens(ex.tokens);
        if (!sock) return { ok: false, reason: 'not-running' };
        if (!(await authenticate(ex.tokens.access))) return { ok: false, reason: 'failed' };
        await follow(gen);
        return status === 'ready' ? { ok: true } : { ok: false, reason: 'failed' };
      } finally {
        authorizing = false;
        emit();
      }
    },

    // Settings → Discord: a new application (its tokens start over), then connects
    async setApp(clientId, secret) {
      const id = typeof clientId === 'string' ? clientId.trim() : '';
      const sec = typeof secret === 'string' ? secret.trim() : '';
      if (!CLIENT_ID.test(id) || !SECRET.test(sec)) return { ok: false, reason: 'invalid' };
      await store.setApp(id, sec);
      restart();
      return { ok: true };
    },

    forget() {
      store.forget();
      restart();
    },

    close() {
      closed = true;
      gen++;
      clearTimeout(timer);
      timer = null;
      drop();
      subs.clear();
    },
  };
}

module.exports = { createDiscord, createDiscordStore, pipePaths, encode, createDecoder, requestToken, OP, SCOPES, TOKEN_URL, REDIRECT_URI, RETRY_MS, STATUSES };
