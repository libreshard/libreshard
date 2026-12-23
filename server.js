const crypto = require('crypto');
const express = require('express');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const { rateLimit } = require('express-rate-limit');
const { parse, normalize, unavailable, withLayout } = require('./keys');
const { hostAllowed, isLoopback, isPrivateAddress } = require('./net');
const { Pairing, Devices, RateLimiter, cleanName, safeEqual } = require('./pairing');
const { ShardStore } = require('./shard-store');
const { ID: ACTION_ID, valueFits, toPercent, mapRange, isTextValue, STATEFUL_BUILTINS, MIDI_RANGE } = require('./actions');
const BUTTONS = ['left', 'right', 'middle']; // mouse buttons, as pointer.js names them
const { appLabel, appMatches, exeKey, isSelfApp } = require('./focus/apps');
const i18n = require('./i18n');
const { nullLog, once, shortId } = require('./log');
const { NAMES: TAP_NAMES } = require('./viewer/tap-sounds');

// How long a 'press' is held down. Without it, press and release arrive at the same instant
// and games that read the keyboard once per frame (Star Citizen, for example) miss it.
const TAP_MS = 60;
const SESSION_GRACE_MS = 10 * 60 * 1000; // a tablet that reconnects within this keeps its session token
const KEY_GAP_MS = 15; // between the keys of a combo, so the modifier lands first
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Protocol limits
const MAX_PAYLOAD = 4096; // bytes per WebSocket message
const MAX_CONNECTIONS = 32;
const AUTH_TIMEOUT_MS = 10000; // an unauthenticated socket is closed after this
const CONFIRM_TIMEOUT_MS = 60000; // how long a pairing waits for the user's answer on the PC
const RATE = 50; // key messages per second per connection ('up' is never dropped)
const MAX_PENDING = 100; // queued messages per connection before it's considered a flood
const MAX_HELD = 10; // combos held at once per connection
const STEP_GAP_MS = 30; // between a macro's steps, so each one lands before the next
const WAIT_SLICE_MS = 50; // a macro's waits are cut into slices, so pausing stops it at once
const OPEN_EVERY_MS = 1000; // an "open" action runs at most once a second, so a repeating button can't open 20 windows
const BUILTIN_EVERY_MS = 300; // one of the PC's own triggers (the microphone…) at most this often per action
const MAX_FIELD = 64; // length of "shard" and "keys"
const TAP_WHERE = ['none', 'pc', 'tablet']; // where the sound on tap plays
const ALLOW_WINDOW_MS = 60000; // how long after a block the tablet may answer "allow here too"
const FOCUS_POLL_MS = 500; // how often the foreground app is checked while a restricted shard is open or a tablet auto-switches
const STATE_EVERY_MS = 250; // live data goes to a tablet at most 4 times a second (the latest values win)
const SET_NOTICE_MS = 1000; // at most one notice a second per shard for value actions and the mouse
// The mouse (0.7.2): its messages have their own, higher rate (a finger moving sends many), and each
// one moves or scrolls a bounded amount. Moves and scrolls waiting their turn are added together.
const POINTER_TYPES = new Set(['pointer', 'scroll', 'click']);
const POINTER_RATE = 240; // mouse messages per second per connection (a button's 'up' is never dropped)
const MAX_MOVE = 1000; // px per message, each axis
const MAX_SCROLL = 20; // wheel notches per message, each axis
const MAX_POINTER_QUEUE = 64; // mouse steps waiting per connection
const CLICK_MS = 30; // how long a click holds the button down
const POINTER_APPS_MS = 250; // how long a move or scroll trusts the last check of the shard's apps
// HTTP requests per minute per address. A shard loads all its files at once and a tablet may open
// several in a row, so this is far above normal use; it only stops floods that would keep the
// file system busy.
const HTTP_RATE = 1000;
// Moving a tablet to the fixed address: how long its one-time token lasts, and how much of its
// storage (settings, recent shards, shards' saved data) it may carry along
const MOVE_TTL_MS = 60000;
const MOVE_BODY_MAX = '2mb';
const MOVE_KEYS_MAX = 1000;

// WebSocket close codes the viewer understands
const CLOSE = { unknownDevice: 4001, pairingRejected: 4003, authTimeout: 4008, otherPc: 4009, rateLimited: 4029 };

// Shards may be framed by the viewer at their own address or at the fixed names on the same port
// (the viewer opened by name loads them from the PC's IP: see localOrigin)
const FIXED_NAMES = ['libreshard.local', ...[2, 3, 4, 5, 6, 7, 8, 9].map((n) => `libreshard-${n}.local`)];
const shardCsp = (port) => "default-src 'none'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data:; font-src 'self' data:; connect-src 'none'; form-action 'none'; " +
  `frame-ancestors 'self' ${FIXED_NAMES.map((n) => `http://${n}:${port}`).join(' ')}`;

// The viewer only loads its own files, talks to its own WebSocket and can't be framed by other sites.
// From another address it may also reach the fixed one, to check the tablet finds it before moving,
// and frame shards from the PC's IP (see localOrigin).
const viewerCsp = (host, fixed, shards) => "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
  `img-src 'self' data:; media-src 'self'; connect-src 'self' ws://${host}${fixed ? ' ' + fixed : ''}; frame-src 'self'${shards ? ' ' + shards : ''}; ` +
  "frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'";

// Each key of the combo is pressed and released on its own (modifiers first, released last).
// nut-js pressKey(...several) is not used: it sends modifiers as "flags", sends RCtrl as the
// left Ctrl, and with several keys it can leave one stuck on release.
function makeTyper(keyboard, textInput) {
  return {
    async down(keys) {
      for (const [i, k] of keys.entries()) {
        if (i) await sleep(KEY_GAP_MS);
        await keyboard.pressKey(k);
      }
    },
    async up(keys) {
      for (const [i, k] of [...keys].reverse().entries()) {
        if (i) await sleep(KEY_GAP_MS);
        await keyboard.releaseKey(k);
      }
    },
    // A macro's text step, typed as characters (text-input.js); with no text input (tests, other
    // systems), nut-js types it. Resolves { ok } or { ok: false, reason }.
    async text(t, stopped) {
      if (textInput && textInput.supported) return textInput.type(t, { stopped });
      await keyboard.type(t);
      return { ok: true };
    },
  };
}

// The real keyboard, loaded only when no other one is injected (tests use a fake)
function nutKeyboard() {
  const { keyboard } = require('@nut-tree-fork/nut-js');
  keyboard.config.autoDelayMs = 0;
  return keyboard;
}

// What shards see as Shard.platform: 'windows', 'linux', 'mac' or the raw Node name
const shardPlatform = (p) => ({ win32: 'windows', linux: 'linux', darwin: 'mac' })[p] || p;
const LANG_TAG = /^[a-z]{2,3}(-[a-z0-9]{2,8})?$/i;

const remoteIp = (req) => String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');

// Where a tablet loads shards from: the PC's own IPv4 address that its connection reached. A page
// opened by the fixed name would otherwise look the name up again for each shard, and once the
// browser's cache expires (a minute) Android takes ~0.7 s per lookup, twice per shard (its iframe
// does its own). null for loopback (the This PC panel), IPv6 and public addresses: shards then load
// from the page's own address. Always current: a new IP comes with the next connection.
function localOrigin(socket) {
  const ip = String(socket.localAddress || '').replace(/^::ffff:/, '');
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip) || isLoopback(ip) || !isPrivateAddress(ip)) return null;
  return `http://${ip}:${socket.localPort}`;
}
const validField = (v) => typeof v === 'string' && v.length > 0 && v.length <= MAX_FIELD;

// What a moving tablet may carry: string keys and values from its own storage, never its device
// token (it gets a new one)
function cleanCarry(carry) {
  if (!carry || typeof carry !== 'object' || Array.isArray(carry)) return {};
  const entries = Object.entries(carry)
    .filter(([k, v]) => k.length > 0 && k.length <= 200 && k !== 'device-token' && typeof v === 'string')
    .slice(0, MOVE_KEYS_MAX);
  return Object.fromEntries(entries);
}

// Resolves with the listening server, or rejects (EADDRINUSE, for example) if the port can't be used.
// - store: a ShardStore. Without one, `shardDirs` (+ `rulesFile`) are loaded as bundled shards.
// - appVersion: the app's version, told to the viewer (/api/strings and every ok/paired), so a tablet
//   that kept an older page open while the PC updated can offer to reload.
// - keyboard, focus: injectable; by default nut-js and ./focus.
// - textInput: types a macro's text steps ({ supported, type(text, { stopped }) }, text-input.js). By
//   default text-input.js, or none when a keyboard is passed (then keyboard.type types the text).
// - devices, pairing, limiter: default to in-memory instances (the app passes ones backed by files).
// - confirmPairing({ name, ip, signal }): optional; return true to accept a new device right away, or
//   a promise of true/false to make the tablet wait for the user's answer on the PC. `signal` aborts
//   when the answer no longer matters (the tablet left or confirmTimeoutMs passed): close the question.
// - confirmTimeoutMs: how long a pairing waits for that answer (CONFIRM_TIMEOUT_MS; shorter in tests).
// - allowAppsFromTablet: boolean or function; when true, a block offers "allow here too" and the
//   tablet may add the detected program to that shard's apps.
// - autoSwitchLocal(): whether the This PC panel (the local device) auto-switches. Set on the PC, so
//   the panel never sends 'auto-switch'; call server.autoSwitchChanged() when it changes.
// - unavailableKeys(combo): keys this system can't press safely (keys.unavailable; injectable for tests).
// - language: 'auto' | 'es' | 'en', or a function returning it: the viewer's language (auto follows the tablet).
// - platform: the PC's system as shards see it (Shard.platform); defaults to this process's.
// - isSelf(app): whether a detected app is LibreShard itself (focus/apps isSelfApp; injectable for tests).
// - isElevated(app): true when the detected app surely runs at a higher integrity level than LibreShard
//   (Windows drops our keys then), null when unknown (focus/elevation above; injectable for tests).
// - httpRate: HTTP requests per minute per address (HTTP_RATE; lower in tests).
// - focusPollMs: how often the foreground app is polled (FOCUS_POLL_MS; shorter in tests).
// - fixedUrl(): the PC's fixed address (http://libreshard.local:<port>) or null while it has none.
//   Told to the viewer on every ok/paired, so a tablet that came in by IP can move there.
// - moveTtlMs: how long a move token lasts (MOVE_TTL_MS; shorter in tests).
// - opener(open): opens what an "open" action's binding names ({ kind, target, name }) and resolves
//   { ok } or { ok: false, reason } (main.js: open-targets.js with Electron's shell). Without one,
//   "open" actions fail.
// - webRequest(http): sends what a "Web request" binding names ({ method, url, headers, body, name },
//   http-action.js) and resolves { ok, status } or { ok: false, reason, status? }. Without one, web
//   requests fail.
// - player: { play(id), tap(sound, { volume, variant }), stopAll() } for "sound" actions and the sound
//   on tap: play resolves { ok } or { ok: false, reason } ('missing' when the sound left the library);
//   tap plays a built-in sound (tap-sounds.js) or a library one; stopAll() when the PC is paused.
//   Without one, "sound" actions fail and taps make no sound.
// - tapSound(): the sound on tap, set on the PC: { where: 'none' | 'pc' | 'tablet', sound, volume },
//   sound a built-in name or a library sound's id. Told to tablets on every ok/paired and, after
//   server.tapSoundChanged(), in a 'tap-sound' message; played here when it's 'pc'.
// - liveData: live/index.js createLiveData(), for shards with permissions.state ({ watch, values,
//   cover }). Without one, 'watch' is ignored and shards get no live data.
// - pointer: the mouse for shards with permissions.pointer ({ supported, move(dx, dy), scroll(dx, dy),
//   button(name, down) }, each → { ok } or { ok: false, reason }; pointer.js). By default pointer.js,
//   or none when a keyboard is passed (tests pass a fake). Without one, the mouse fails.
// - isOverSelf(): whether the pointer is over one of LibreShard's own windows, or one of its dialogs
//   is open (main.js). A click or a button press then is blocked: a shard must never click "Allow" or
//   "Approve". By default false.
// - connectors: connectors/hub.js createConnectorHub(), for actions bound to a connector and shards
//   with permissions.connectors ({ has, action, invoke, values, watch }). Without one, those actions
//   fail and shards read no connector.
// - targets: the PC's own targets for value actions, { volume: async (level 0–100) → { ok } or
//   { ok: false, reason }, 'app-volume': async (level, binding) → the same, midi: async (level
//   0–127, binding) → the same } (main.js: live/volume-*.js, live/audio.js, live/midi.js). Without
//   one, setting it fails.
// - triggers: the PC's own targets for triggers (0.8.2), { 'audio-output' | 'mic-mute' | 'lock':
//   async (binding) → { ok } or { ok: false, reason }, midi: async (binding, phase: 'press' |
//   'down' | 'up') → the same } (main.js: live/audio.js, live/lock.js, live/midi.js). Without one,
//   they fail.
// - actionStates: live/audio.js createActionStates(), the state of actions bound to those targets
//   ({ watch, ready, of, refresh }), sent with live data to the shard that has them open. Without one,
//   tablets get no action states.
// - log: where events and errors go (log.js); by default nowhere. Never device names, IPs or keys typed.
// The returned server also has releaseAll(), setPaused(on) and isPaused().
function startServer({
  port, host = '0.0.0.0', store, shardDirs, rulesFile, appVersion,
  keyboard, focus, devices, pairing, limiter, allowPublic = false, onAlert, confirmPairing,
  allowAppsFromTablet = false, autoSwitchLocal = () => false, unavailableKeys = unavailable, language = 'auto',
  platform = shardPlatform(process.platform), isSelf = isSelfApp, isElevated, httpRate = HTTP_RATE, sessionGraceMs = SESSION_GRACE_MS, focusPollMs = FOCUS_POLL_MS, log = nullLog,
  fixedUrl = () => null, moveTtlMs = MOVE_TTL_MS, pcId = null,
  confirmTimeoutMs = CONFIRM_TIMEOUT_MS, onShardOpened, layoutModifiers, textInput, opener = async () => ({ ok: false, reason: 'failed' }), webRequest = async () => ({ ok: false, reason: 'network' }),
  player = { play: async () => ({ ok: false, reason: 'failed' }), stopAll: () => {} },
  tapSound = () => null, liveData = null, targets = {}, triggers = {}, actionStates = null, pointer, isOverSelf = () => false, connectors = null,
}) {
  const warnOnce = once(log);
  // The sound on tap as tablets get it: they only play built-in sounds, so a library one is "tap" there
  const tapForTablets = () => {
    const g = tapSound() || {};
    return {
      where: TAP_WHERE.includes(g.where) ? g.where : 'none',
      sound: TAP_NAMES.includes(g.sound) ? g.sound : 'tap',
      volume: typeof g.volume === 'number' && g.volume >= 0 && g.volume <= 1 ? g.volume : 1,
    };
  };
  const canAllow = () => (typeof allowAppsFromTablet === 'function' ? allowAppsFromTablet() : allowAppsFromTablet) === true;
  // Text of macros: text-input.js, unless a test passes its own keyboard (and no text input)
  if (textInput === undefined) textInput = keyboard ? null : require('./text-input');
  if (pointer === undefined) pointer = keyboard ? null : require('./pointer');
  const typer = makeTyper(keyboard || nutKeyboard(), textInput);
  // The modifiers the keyboard layout needs for digits and symbols (layout.js). Only with the real
  // keyboard, unless a test passes its own.
  if (layoutModifiers === undefined) layoutModifiers = keyboard ? null : require('./layout').modifiersFor;
  const keysOf = (combo) => withLayout(parse(combo), layoutModifiers);
  focus = focus || require('./focus');
  isElevated = isElevated || require('./focus/elevation').above;
  devices = devices || new Devices(null);
  pairing = pairing || new Pairing();
  limiter = limiter || new RateLimiter();
  const ownStore = !store;
  store = store || new ShardStore({ dirs: (shardDirs || []).map((dir) => ({ dir, bundled: true })), rulesFile, appVersion });

  const app = express();
  app.disable('x-powered-by');
  const viewerDir = path.join(__dirname, 'viewer');

  // Only answer to the PC's own names and addresses (no DNS rebinding) and to private networks
  app.use((req, res, next) => {
    if (!hostAllowed(req.headers.host)) return res.status(403).send('Forbidden host');
    if (!allowPublic && !isPrivateAddress(remoteIp(req))) return res.status(403).send('Forbidden network');
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': viewerCsp(req.headers.host, fixedUrl(), localOrigin(req.socket)),
    });
    next();
  });

  // Every route reads files or the store. Each address is counted on its own: the server only
  // answers private networks, where grouping IPv6 addresses by subnet would merge all the tablets.
  app.use(rateLimit({ windowMs: 60000, limit: httpRate, ipv6Subnet: false, standardHeaders: 'draft-8', legacyHeaders: false }));

  // The shard list and the shards' files are only for paired devices. Each device gets a session
  // token when it signs in on the WebSocket ("ok"/"paired"): the list asks for it in a header, the
  // files carry it in their path (/s/<token>/<id>/…), so a shard's relative links keep working.
  // Cookies can't do it: the shard's sandboxed iframe has an opaque origin. A token lives while the
  // device has a connection open and sessionGraceMs (10 minutes) after the last one closes (a reconnecting
  // tablet keeps it), and dies at once when the device is unpaired.
  const sessions = new Map(); // token → { deviceId, conns, until }
  const sessionAlive = (s) => s.conns > 0 || s.until > Date.now();
  function sessionFor(deviceId) {
    for (const [token, s] of sessions) {
      if (!sessionAlive(s)) sessions.delete(token);
      else if (s.deviceId === deviceId) return token;
    }
    const token = crypto.randomBytes(16).toString('hex');
    sessions.set(token, { deviceId, conns: 0, until: 0 });
    return token;
  }
  function sessionOf(token) {
    if (typeof token !== 'string' || !/^[0-9a-f]{32}$/.test(token)) return null;
    const s = sessions.get(token);
    if (!s) return null;
    if (!sessionAlive(s)) { sessions.delete(token); return null; }
    return s;
  }
  const validSession = (token) => sessionOf(token) !== null;

  app.get('/api/shards', (req, res) => {
    if (!validSession(req.get('x-libreshard-session'))) return res.sendStatus(401);
    res.json(store.publicList());
  });

  // The viewer's strings: the language chosen on the PC, or else the tablet's (?lang=), or English
  app.get('/api/strings', (req, res) => {
    const preference = typeof language === 'function' ? language() : language;
    const locale = i18n.pickLocale(preference, String(req.query.lang || ''));
    // The viewer's own strings, plus the category names it shares with the gallery
    const viewer = Object.entries(i18n.strings(locale)).filter(([k]) => k.startsWith('viewer.') || k.startsWith('gallery.tag.'));
    // Shards get the raw language (a shard may ship languages the app doesn't) and the PC's system
    const wanted = preference && preference !== 'auto' ? preference : String(req.query.lang || '');
    const shardLang = LANG_TAG.test(wanted) ? wanted.toLowerCase() : locale;
    res.json({ locale, strings: Object.fromEntries(viewer), shardLang, platform, version: appVersion });
  });

  // Shard files: strict CSP (no network, no external resources), never outside the shard's folder
  app.get('/s/:session/:id/*', (req, res) => {
    if (!validSession(req.params.session)) return res.sendStatus(404);
    const shard = store.get(req.params.id);
    if (!shard) return res.sendStatus(404);
    const rel = req.params[0] || 'index.html';
    if (rel.split(/[\\/]/).some((seg) => seg.startsWith('.'))) return res.sendStatus(404); // .., dotfiles
    const file = path.resolve(shard.root, rel);
    if (!file.startsWith(path.resolve(shard.root) + path.sep) || !fs.existsSync(file)) return res.sendStatus(404);
    // Links inside the folder could point anywhere: compare real paths. The root's own real path is
    // used, so a shard folder that is itself a link (a development junction) keeps working.
    const real = fs.realpathSync(file);
    if (!real.startsWith(shard.realRoot + path.sep) || !fs.statSync(real).isFile()) return res.sendStatus(404);
    res.set('Content-Security-Policy', shardCsp(req.socket.localPort));
    if (rel === 'index.html') {
      const html = fs.readFileSync(real, 'utf8') + '\n<script src="/shard-api.js"></script>';
      return res.type('html').send(html);
    }
    res.sendFile(real);
  });

  // Moving a tablet that came in by IP to the fixed address (the IP may change, the name doesn't).
  // The viewer posts its own storage, since the new address starts empty, and gets a one-time
  // token bound to its device. It then opens <fixedUrl>/?move=<token>, and the 'move' message there
  // gives the same device a new token and that storage back; the old token stops working.
  // A JSON body needs a custom header too, so other sites can't post here.
  // The session is checked before the body is read: only paired devices get that far.
  const moves = new Map(); // deviceId → { token, until, carry }
  app.post('/api/move', (req, res, next) => {
    const s = sessionOf(req.get('x-libreshard-session'));
    if (!s) return res.sendStatus(401);
    const device = devices.all().find((d) => d.id === s.deviceId);
    if (!device || device.local) return res.sendStatus(403);
    if (!fixedUrl()) return res.sendStatus(409);
    req.device = device;
    next();
  }, express.json({ limit: MOVE_BODY_MAX }), (req, res) => {
    const url = fixedUrl();
    if (!url) return res.sendStatus(409);
    const id = req.device.id;
    const entry = { token: crypto.randomBytes(16).toString('base64url'), until: Date.now() + moveTtlMs, carry: cleanCarry(req.body && req.body.carry) };
    moves.set(id, entry);
    // The carried storage may be large: drop it when the token expires, not at the next move
    setTimeout(() => { if (moves.get(id) === entry) moves.delete(id); }, moveTtlMs).unref();
    log.info('move-token', { device: shortId(id) });
    res.json({ url: `${url}/?move=${entry.token}` });
  }, (err, _req, res, _next) => res.sendStatus(err.status >= 400 && err.status < 500 ? err.status : 400));

  // The cover of what's playing, for a shard with live data about media ('state' messages carry only
  // its hash, passed back as ?v=). Only for a device that is watching media right now.
  app.get('/live/:session/:id/cover', (req, res) => {
    const token = req.params.session;
    if (!validSession(token)) return res.sendStatus(404);
    const watching = [...conns].some((c) => c.session === token && c.watch && c.watch.shard === req.params.id && c.watch.kinds.includes('media'));
    const cover = watching && liveData ? liveData.cover() : null;
    if (!cover || (req.query.v !== undefined && req.query.v !== cover.hash)) return res.sendStatus(404);
    res.set({ 'Content-Type': cover.type, 'Cache-Control': 'private, max-age=3600', 'Content-Security-Policy': "default-src 'none'" });
    res.send(cover.bytes);
  });

  app.get('/shard-api.js', (_req, res) => {
    res.set('Content-Security-Policy', "default-src 'none'");
    res.sendFile(path.join(viewerDir, 'shard-api.js'));
  });
  app.use(express.static(viewerDir, { dotfiles: 'ignore' }));

  const server = http.createServer(app);
  const conns = new Set();
  let stopping = false;
  let paused = false;
  let pauseCount = 0; // pauses so far: a running macro stops if this changes
  const lastOpen = new Map(); // "shard\naction" → when it last opened something
  const lastBuiltin = new Map(); // "shard\naction" → when one of the PC's own triggers last ran

  const broadcast = (obj) => {
    const data = JSON.stringify(obj);
    for (const c of conns) if (c.authed && c.ws.readyState === c.ws.OPEN) c.ws.send(data);
  };

  const wss = new WebSocketServer({
    server,
    path: '/ws',
    maxPayload: MAX_PAYLOAD,
    // Browsers always send Origin. It must be the viewer itself, served from an allowed host.
    verifyClient: ({ req, origin }, done) => {
      const h = req.headers.host;
      if (!hostAllowed(h) || origin !== `http://${h}`) return done(false, 403);
      if (!allowPublic && !isPrivateAddress(remoteIp(req))) return done(false, 403);
      if (conns.size >= MAX_CONNECTIONS) return done(false, 503);
      done(true);
    },
  });

  // A revoked device is disconnected at once; tablets refresh their menu when shards change
  const onRemoved = (id) => {
    for (const [token, s] of sessions) if (s.deviceId === id) sessions.delete(token);
    moves.delete(id);
    for (const c of conns) if (c.device?.id === id) c.ws.close(CLOSE.unknownDevice, 'Device removed');
  };
  const onShards = () => { broadcast({ type: 'shards-changed' }); updateFocusPolling(); refreshWatches(); };
  const onSettings = (id, values) => broadcast({ type: 'settings', shard: id, values });
  // Rebinding an action may start or stop following its state
  const onActions = (id, actions) => { broadcast({ type: 'actions', shard: id, actions }); refreshWatches(); };
  const onFiles = (id) => broadcast({ type: 'shard-files-changed', shard: id });
  devices.on('removed', onRemoved);
  store.on('change', onShards);
  store.on('settings', onSettings);
  store.on('actions', onActions);
  store.on('files', onFiles);
  const detach = () => {
    devices.off('removed', onRemoved);
    store.off('change', onShards);
    store.off('settings', onSettings);
    store.off('actions', onActions);
    store.off('files', onFiles);
    clearInterval(focusTimer);
    focusTimer = null;
    if (ownStore) store.close();
  };

  // Live indicator: each tablet says which shard it has open ('open'). While any of them has a
  // shard limited to certain apps, the foreground app is checked every focusPollMs and each tablet
  // is told when its shard becomes active or paused ('focus'), only when that changes.
  // Auto-switch: a tablet that turned it on ('auto-switch') is told which shard to open ('switch')
  // when the app in front changes, if a shard is limited to that app.
  let focusTimer = null;
  let polling = false;
  const restricted = (c) => {
    const shard = c.authed && c.open ? store.get(c.open) : null;
    return shard && shard.apps.length ? shard : null;
  };
  // A tablet turns it on itself; the This PC panel follows the PC's setting
  const autoSwitching = (c) => c.authed && (c.device.local ? autoSwitchLocal() === true : !!c.autoSwitch);
  const autoSwitchLogged = new Map(); // device id → last state logged, so reconnecting logs nothing
  function updateFocusPolling() {
    const needed = [...conns].some((c) => restricted(c) || autoSwitching(c));
    if (needed && !focusTimer) focusTimer = setInterval(pollFocus, focusPollMs);
    if (!needed && focusTimer) { clearInterval(focusTimer); focusTimer = null; }
  }
  async function pollFocus() {
    if (polling) return;
    polling = true;
    try {
      if ([...conns].some(autoSwitching)) await autoSwitch();
      for (const c of conns) {
        const shard = restricted(c);
        if (!shard) continue;
        const r = await focus.check(shard.apps);
        const state = r.ok ? 'ok' : `${r.reason}:${r.active}`;
        if (c.focusState === state) continue;
        c.focusState = state;
        if (c.ws.readyState === c.ws.OPEN) {
          c.ws.send(JSON.stringify({ type: 'focus', shard: shard.id, ok: r.ok, active: r.active || '', apps: shard.apps.map(appLabel) }));
        }
      }
    } catch (e) {
      warnOnce('focus-poll-failed', { error: e });
    } finally {
      polling = false;
    }
  }
  // Only the shard's id is sent and switches aren't logged: the app's name stays on the PC.
  // Decides only when the app in front changes, so a shard picked by hand stays until the user moves
  // to another app. An unknown app or LibreShard itself (the user went to the PC window for a moment)
  // changes nothing. With several matching shards the open one stays if it is one of them, otherwise
  // the first in menu order (favorites first) opens; with none, the tablet stays where it is.
  async function autoSwitch() {
    const front = await focus.active();
    if (!front || isSelf(front)) return;
    const key = front.exe ? exeKey(front.exe) : 'title:' + front.title;
    let candidates = null;
    for (const c of conns) {
      if (!autoSwitching(c) || c.autoFront === key) continue;
      c.autoFront = key;
      candidates = candidates || store.all().filter((e) => e.enabled && !e.pendingKeys.length && !e.pendingActions.length
        && e.apps.some((entry) => appMatches(front, entry))).map((e) => e.id);
      if (!candidates.length || candidates.includes(c.open)) continue;
      if (c.ws.readyState === c.ws.OPEN) c.ws.send(JSON.stringify({ type: 'switch', shard: candidates[0] }));
    }
  }
  server.on('close', detach);

  // Live data (permissions.state) and connectors (permissions.connectors, 0.8): a tablet asks for
  // them for the shard it has open ('watch') and gets 'state' with the values of the kinds and the
  // state of the connectors the user approved for that shard ({ connectors: { id: values },
  // connectorStatus: { id: status } }), at most every STATE_EVERY_MS. It lasts while that shard
  // stays open on that connection; a pause doesn't stop it (reading acts on nothing).
  const liveKindsOf = (shard) => (liveData && shard ? [...shard.liveKinds] : []);
  const connectorsOf = (shard) => (connectors && shard ? [...(shard.connectors || [])] : []);
  // The shard's actions with a state of their own (0.8.2): approved, bound to one of the PC's targets
  // that has one. Their state needs no permission: the shard only learns about its own actions.
  const statefulOf = (shard) => (actionStates && shard ? [...shard.actionMap.values()]
    .filter((a) => a.binding && !a.pending && STATEFUL_BUILTINS.includes(a.binding.builtin)) : []);
  const statefulKey = (list) => JSON.stringify(list.map((a) => [a.id, a.binding, a.min, a.max, a.step]));
  function stopWatch(c) {
    if (!c.watch) return;
    c.watch.stop();
    clearTimeout(c.watch.timer);
    c.watch = null;
  }
  function startWatch(c, shard) {
    stopWatch(c);
    const kinds = liveKindsOf(shard);
    const ids = connectorsOf(shard);
    const stateful = statefulOf(shard);
    if (!kinds.length && !ids.length && !stateful.length) return;
    // Live data and action states wait for their first values (live/index.js, live/audio.js);
    // connectors have theirs at once
    const w = { shard: shard.id, kinds, ids, stateful: statefulKey(stateful), last: 0, timer: null, ready: !kinds.length, statesReady: !stateful.length };
    const flush = () => {
      w.timer = null;
      if (c.watch !== w) return;
      w.last = Date.now();
      const values = { ...(kinds.length ? liveData.values(kinds) : {}), ...(ids.length ? connectors.values(ids) : {}) };
      if (stateful.length) values.actions = actionStates.of(stateful);
      if (c.ws.readyState === c.ws.OPEN) c.ws.send(JSON.stringify({ type: 'state', shard: w.shard, values }));
    };
    const changed = () => {
      if (!w.ready || !w.statesReady || w.timer || c.watch !== w) return;
      const wait = w.last + STATE_EVERY_MS - Date.now();
      if (wait <= 0) flush(); else w.timer = setTimeout(flush, wait);
    };
    c.watch = w;
    const stops = [];
    if (kinds.length) stops.push(liveData.watch(kinds, () => { w.ready = true; changed(); }));
    if (ids.length) stops.push(connectors.watch(ids, changed));
    if (stateful.length) stops.push(actionStates.watch(() => { w.statesReady = true; changed(); }));
    w.stop = () => stops.forEach((stop) => stop());
    if (!kinds.length && !stateful.length) queueMicrotask(changed);
  }
  // The shards changed (approved, updated, disabled): each watch follows what its shard may read now.
  // A shard that may read nothing any more gets empty values.
  function refreshWatches() {
    for (const c of conns) {
      if (!c.watch) continue;
      const shard = store.get(c.watch.shard);
      const kinds = liveKindsOf(shard);
      const ids = connectorsOf(shard);
      const stateful = statefulOf(shard);
      if (kinds.join() === c.watch.kinds.join() && ids.join() === c.watch.ids.join() && statefulKey(stateful) === c.watch.stateful) continue;
      const id = c.watch.shard;
      if (kinds.length || ids.length || stateful.length) startWatch(c, shard);
      else {
        stopWatch(c);
        if (c.ws.readyState === c.ws.OPEN) c.ws.send(JSON.stringify({ type: 'state', shard: id, values: {} }));
      }
    }
  }

  wss.on('connection', (ws, req) => {
    // held: combo → the keys pressed for it, released exactly so even if the layout changes meanwhile,
    // or (0.8.2) → { midi: binding }, a note held down, released with its note off.
    // A held action is kept as "<shard>\n<action>", so its 'up' releases what its 'down' pressed even
    // if the user picked another key in between.
    const c = { ws, ip: remoteIp(req), shardOrigin: localOrigin(req.socket), authed: false, device: null, held: new Map(), pending: 0, tokens: RATE, ptokens: POINTER_RATE, last: Date.now(), buttons: new Set() };
    conns.add(c);
    const authTimer = setTimeout(() => { if (!c.authed) ws.close(CLOSE.authTimeout, 'Authentication timeout'); }, AUTH_TIMEOUT_MS);
    const send = (obj) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(obj));
    // Protocol errors (an oversized message, for example) are emitted here before ws closes the
    // socket. Without a listener, a single bad message would crash the whole app.
    ws.on('error', () => {});

    // Each connection's messages are handled in order: otherwise an 'up' (which doesn't wait
    // for focus.check) could run before its 'down' and leave the key stuck.
    let queue = Promise.resolve();
    ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw); } catch { return; }
      if (!msg || typeof msg !== 'object') return;

      // Token buckets, one for keys and one for the mouse: excess messages are dropped, except
      // releases ('up', a button's 'up'), which must always get through
      const now = Date.now();
      c.tokens = Math.min(RATE, c.tokens + ((now - c.last) * RATE) / 1000);
      c.ptokens = Math.min(POINTER_RATE, c.ptokens + ((now - c.last) * POINTER_RATE) / 1000);
      c.last = now;
      if (POINTER_TYPES.has(msg.type)) {
        if (!(msg.type === 'click' && msg.phase === 'up')) {
          if (c.ptokens < 1) return;
          c.ptokens--;
        }
      } else if (msg.type !== 'up') {
        if (c.tokens < 1) return;
        c.tokens--;
      }
      if (++c.pending > MAX_PENDING) {
        log.warn('connection-flooded', { device: shortId(c.device?.id) });
        return ws.close(1008, 'Too many messages');
      }
      queue = queue.then(() => handle(msg)).catch((e) => log.error('message-failed', { type: msg.type, error: e })).finally(() => { c.pending--; });
    });

    // Held combos ('down' without its 'up') are released if the connection drops
    ws.on('close', () => {
      c.closed = true;
      clearTimeout(authTimer);
      stopWatch(c);
      const session = c.session && sessions.get(c.session);
      if (session && --session.conns <= 0) { session.conns = 0; session.until = Date.now() + sessionGraceMs; }
      queue = queue.then(async () => {
        for (const keys of c.held.values()) await letGo(keys).catch((e) => log.error('release-failed', { error: e }));
        c.held.clear();
        releaseButtons(c);
        conns.delete(c);
        updateFocusPolling();
      });
    });

    // Whether the app in front lets this shard act now: null, or the 'blocked' message to send.
    // `keys` is only echoed back to the tablet ('' for a macro). `appsOnly`: only the shard's own
    // apps limit, for what types nothing ("open"), which LibreShard or an elevated app in front
    // can't receive.
    async function frontBlock(shard, keys, { appsOnly = false, overSelf = false } = {}) {
      const front = appsOnly ? null : await focus.active();
      // A click (`overSelf`) is checked against the windows under the pointer, not the app in front:
      // clicking another app while LibreShard is in front is fine, clicking LibreShard never is
      if (overSelf && isOverSelf()) {
        log.info('blocked', { shard: shard.id, device: shortId(c.device.id), reason: 'self' });
        return { type: 'blocked', shard: shard.id, keys, apps: [], active: '', reason: 'self', pointer: true };
      }
      // Never type into LibreShard itself, from any device: its keys would land in the app (reload,
      // developer tools…), and a tablet with tab and enter approved could answer one of its dialogs
      // ("Allow" a new device, confirm an uninstall). A failed detection doesn't block here; the app
      // check below still fails closed.
      if (!appsOnly && !overSelf && isSelf(front)) {
        log.info('blocked', { shard: shard.id, device: shortId(c.device.id), reason: 'self' });
        return { type: 'blocked', shard: shard.id, keys, apps: [], active: '', reason: 'self' };
      }
      // An app running as administrator (with LibreShard not) silently ignores injected keys:
      // say so instead of pressing for nothing. Only a sure reading blocks; unknown presses as usual.
      if (!appsOnly && isElevated(front) === true) {
        log.info('blocked', { shard: shard.id, device: shortId(c.device.id), reason: 'elevated' });
        return { type: 'blocked', shard: shard.id, keys, apps: [], active: front.name || front.exe || '', reason: 'elevated' };
      }
      // If the shard is limited to certain apps, it only acts while one of them is in the foreground.
      // Releasing keys ('up') is never checked, so no key is left stuck.
      if (shard.apps.length) {
        const r = await focus.check(shard.apps);
        if (!r.ok) {
          const allowable = canAllow() && !!r.app?.exe;
          c.lastBlocked = allowable ? { shard: shard.id, app: r.app, at: Date.now() } : null;
          log.info('blocked', { shard: shard.id, device: shortId(c.device.id), reason: r.reason });
          return {
            type: 'blocked', shard: shard.id, keys,
            apps: shard.apps.map(appLabel), active: r.active, reason: r.reason,
            ...(allowable ? { canAllow: true, app: r.app.name } : {}),
          };
        }
      }
      return null;
    }

    // The sound on tap, when it plays on the PC: once a press or a 'down' is accepted (a blocked or
    // denied one makes none; the tablet says why). The button's own choice (a built-in name or
    // 'none', from the message) wins over the shard's, which wins over the general one. A repeat
    // after the first press, and an 'up', make none.
    function tapFeedback(shard, msg) {
      if (msg.type === 'up' || msg.repeat === true || typeof player.tap !== 'function') return;
      const g = tapSound();
      if (!g || g.where !== 'pc') return;
      const own = msg.tapSound === 'none' || TAP_NAMES.includes(msg.tapSound) ? msg.tapSound : null;
      const sound = own || store.tapSoundOf?.(shard.id) || g.sound;
      if (!sound || sound === 'none') return;
      const variant = msg.gesture === 'long' || msg.gesture === 'double' ? msg.gesture : undefined;
      Promise.resolve(player.tap(sound, { volume: g.volume, variant }))
        .then((r) => { if (!r || !r.ok) warnOnce('tap-sound-failed', { reason: (r && r.reason) || 'failed' }); })
        .catch((e) => warnOnce('tap-sound-failed', { error: e }));
    }

    // A macro runs beside the connection's queue, so the messages behind it (an 'up', above all)
    // aren't held for its whole length; one at a time per connection, another gets 'busy'.
    async function startMacro(shard, steps, msg) {
      if (c.macro) return send({ type: 'error', code: 'busy' });
      const missing = [...new Set(steps.flatMap((st) => (st.keys ? unavailableKeys(st.keys) : [])))];
      if (missing.length) {
        log.warn('key-unavailable', { shard: shard.id, keys: missing.join('+') });
        return send({ type: 'error', code: 'key-unavailable', keys: missing.join('+') });
      }
      const block = await frontBlock(shard, '');
      if (block) return send(block);
      tapFeedback(shard, msg);
      c.macro = runMacro(shard.id, steps)
        .catch((e) => log.error('macro-failed', { shard: shard.id, error: e }))
        .finally(() => { c.macro = null; });
    }

    // "Open": what the user picked on the PC for this action. It runs beside the queue (an app can
    // take a while to start) and at most once a second per action, on every connection together.
    async function startOpen(shard, actionId, open, msg) {
      const key = shard.id + '\n' + actionId;
      const now = Date.now();
      if (now - (lastOpen.get(key) || 0) < OPEN_EVERY_MS) return;
      lastOpen.set(key, now);
      const block = await frontBlock(shard, '', { appsOnly: true });
      if (block) return send(block);
      tapFeedback(shard, msg);
      Promise.resolve(opener(open)).then((r) => {
        log.info('open', { shard: shard.id, kind: open.kind, ok: !!(r && r.ok), reason: r && !r.ok ? r.reason : undefined });
        if (!r || !r.ok) send({ type: 'error', code: 'open-failed', name: open.name, reason: (r && r.reason) || 'failed' });
      }).catch((e) => log.error('open-failed', { shard: shard.id, error: e }));
    }

    // "Web request": what the user typed on the PC for this action. The same checks and pace as
    // "open"; it runs beside the queue (a server can take up to 10 s to answer). The log keeps the
    // host only: addresses often carry tokens.
    async function startHttp(shard, actionId, http, msg) {
      const key = shard.id + '\n' + actionId;
      const now = Date.now();
      if (now - (lastOpen.get(key) || 0) < OPEN_EVERY_MS) return;
      lastOpen.set(key, now);
      const block = await frontBlock(shard, '', { appsOnly: true });
      if (block) return send(block);
      tapFeedback(shard, msg);
      let host = '';
      try { host = new URL(http.url).host; } catch { /* checked when saved */ }
      Promise.resolve(webRequest(http)).then((r) => {
        log.info('web-request', { shard: shard.id, host, ok: !!(r && r.ok), status: r && r.status, reason: r && !r.ok ? r.reason : undefined });
        if (!r || !r.ok) send({ type: 'error', code: 'http-failed', name: http.name, reason: (r && r.reason) || 'network', ...(r && r.status ? { status: r.status } : {}) });
      }).catch((e) => log.error('web-request-failed', { shard: shard.id, error: e }));
    }

    // A sound: the same checks as "open" (no key reaches the window in front). Tapping again while it
    // plays starts it over, in the player; the message rate limit is the only limit needed here.
    async function startSound(shard, id, msg) {
      const block = await frontBlock(shard, '', { appsOnly: true });
      if (block) return send(block);
      tapFeedback(shard, msg);
      Promise.resolve(player.play(id)).then((r) => {
        if (!r || !r.ok) {
          log.info('sound-failed', { shard: shard.id, reason: (r && r.reason) || 'failed' });
          send({ type: 'error', code: 'sound-failed', reason: (r && r.reason) || 'failed' });
        }
      }).catch((e) => log.error('sound-failed', { shard: shard.id, error: e }));
    }

    // A connector's action (0.8): run once, on 'press' or 'down', beside the queue (the connector
    // answers within its own time limit, connectors/host.js). It acts in another program through
    // its connection, not with keys, so neither the window in front nor the shard's apps matter.
    const connectorName = (id) => (connectors ? connectors.name(id) : id);
    function startConnector(shard, action, msg) {
      const b = action.binding;
      if (action.kind === 'value') return; // a value action takes 'set'
      if (!connectors || !connectors.has(b.connector)) return send({ type: 'error', code: 'connector-missing', name: connectorName(b.connector) });
      tapFeedback(shard, msg);
      Promise.resolve(connectors.invoke(b.connector, b.action, { value: b.value, params: b.params })).then((r) => {
        if (r && r.ok) return;
        const reason = (r && r.reason) || 'failed';
        log.info('connector-action-failed', { shard: shard.id, connector: b.connector, reason });
        send({ type: 'error', code: 'connector-failed', name: connectorName(b.connector), reason });
      }).catch((e) => log.error('connector-action-failed', { shard: shard.id, error: e }));
    }

    // One of the PC's own triggers (0.8.2): the default output, the microphone. The same checks as a
    // sound (no key reaches the window in front), at most once every BUILTIN_EVERY_MS per action.
    // The action's state is read again at once, so its button follows without waiting.
    async function startBuiltin(shard, actionId, action, msg) {
      const b = action.binding;
      if (action.kind === 'value') return; // a value action takes 'set'
      const key = shard.id + '\n' + actionId;
      const now = Date.now();
      if (now - (lastBuiltin.get(key) || 0) < BUILTIN_EVERY_MS) return;
      lastBuiltin.set(key, now);
      const run = triggers[b.builtin];
      if (typeof run !== 'function') return send({ type: 'error', code: 'builtin-failed', builtin: b.builtin, reason: 'unavailable' });
      const block = await frontBlock(shard, '', { appsOnly: true });
      if (block) return send(block);
      tapFeedback(shard, msg);
      let r;
      try { r = await run(b); } catch (e) {
        log.error('builtin-failed', { shard: shard.id, builtin: b.builtin, error: e });
        r = { ok: false, reason: 'failed' };
      }
      actionStates?.refresh?.();
      if (r && r.ok) return;
      const reason = (r && r.reason) || 'failed';
      log.info('builtin-failed', { shard: shard.id, builtin: b.builtin, reason });
      send({ type: 'error', code: 'builtin-failed', builtin: b.builtin, reason, ...(b.device ? { name: b.device.name } : {}) });
    }

    // MIDI (0.8.2): a tap sends its message (a note sounds for a moment); a held button ('down')
    // holds a note until its 'up', or sends a CC or program change once. No limit of its own beyond
    // the connection's: drum pads repeat fast. Failures reach the tablet at most once a second.
    async function startMidi(shard, actionId, action, msg) {
      if (action.kind === 'value') return; // a value action takes 'set'
      const b = action.binding;
      if (typeof triggers.midi !== 'function') return notice(shard.id, { type: 'error', code: 'midi-failed', reason: 'unavailable' });
      const block = await frontBlock(shard, '', { appsOnly: true });
      if (block) return send(block);
      const heldKey = shard.id + '\n' + actionId;
      const hold = msg.type === 'down' && b.midi.type === 'note';
      if (hold && !c.held.has(heldKey) && c.held.size >= MAX_HELD) {
        log.warn('too-many-held', { device: shortId(c.device.id) });
        return send({ type: 'error', code: 'too-many-held' });
      }
      tapFeedback(shard, msg);
      if (hold) c.held.set(heldKey, { midi: b });
      let r;
      try { r = await triggers.midi(b, hold ? 'down' : 'press'); } catch (e) {
        log.error('midi-failed', { shard: shard.id, error: e });
        r = { ok: false, reason: 'failed' };
      }
      if (r && r.ok) return;
      if (hold) c.held.delete(heldKey);
      const reason = (r && r.reason) || 'failed';
      warnOnce('midi-failed', { shard: shard.id, reason });
      notice(shard.id, { type: 'error', code: 'midi-failed', reason });
    }

    // Value actions ('set', 0.7.2): a slider sends many values. Only the latest of each action is
    // kept, and they're applied one at a time beside the queue, so a slow target never holds the
    // messages behind it.
    const sets = new Map(); // "shard\naction" → the latest value
    let setting = false;
    // A slider or a finger on a touchpad that can't do anything (denied, unassigned, blocked, no
    // sound device) would say so on every move: the tablet hears it at most once every SET_NOTICE_MS
    // per shard
    const notices = new Map(); // shard id → when it was last told
    const notice = (shardId, msg) => {
      const now = Date.now();
      if (now - (notices.get(shardId) || 0) < SET_NOTICE_MS) return;
      notices.set(shardId, now);
      send(msg);
    };
    function queueSet(msg) {
      if (paused || stopping) return;
      if (!validField(msg.shard) || typeof msg.action !== 'string' || !ACTION_ID.test(msg.action)) return;
      // A number, or a text for an action with options (0.8); applySet checks which the action takes
      if (!(typeof msg.value === 'number' && Number.isFinite(msg.value)) && !isTextValue(msg.value)) return;
      sets.set(msg.shard + '\n' + msg.action, msg.value);
      if (!setting) runSets();
    }
    async function runSets() {
      setting = true;
      try {
        while (sets.size && !c.closed) {
          const [key, value] = sets.entries().next().value;
          sets.delete(key);
          const [shardId, actionId] = key.split('\n');
          await applySet(shardId, actionId, value).catch((e) => log.error('set-failed', { shard: shardId, error: e }));
        }
      } finally { setting = false; }
    }
    // The same checks as "open": the action approved and bound, then the shard's apps (nothing
    // reaches the window in front). The value must fit the action's range and steps. To a connector
    // (0.8), the value goes onto its action's range (a text as it is) and the window in front doesn't
    // matter, as for its triggers.
    async function applySet(shardId, actionId, value) {
      if (paused || stopping) return;
      const shard = store.get(shardId);
      if (!shard) return;
      const action = shard.actionMap.get(actionId);
      if (!action || action.pending || action.kind !== 'value') {
        warnOnce('denied', { shard: shardId, device: shortId(c.device.id) });
        return notice(shardId, { type: 'denied', shard: shardId, action: actionId });
      }
      // `value`: the tablet says "this slider sets nothing yet", not "has no key"
      if (!action.binding || !(action.binding.builtin || action.binding.connector || action.binding.midi)) return notice(shardId, { type: 'unbound', shard: shardId, action: actionId, value: true });
      // A range input sends its number as text; an action with options takes a text
      if (!action.options && typeof value === 'string') value = /^-?\d+(\.\d+)?$/.test(value.trim()) ? Number(value) : NaN;
      else if (action.options && typeof value === 'number') value = String(value);
      if (!valueFits(action, value)) return warnOnce('value-out-of-range', { shard: shardId });
      if (action.binding.connector) return setConnector(shard, action, value);
      // A MIDI CC (0.8.2) takes 0–127; the PC's own targets 0–100
      const midi = !!action.binding.midi;
      const failed = midi ? 'midi-failed' : 'set-failed';
      const target = targets[midi ? 'midi' : action.binding.builtin];
      if (typeof target !== 'function') return notice(shardId, { type: 'error', code: failed, reason: 'unavailable' });
      const block = await frontBlock(shard, '', { appsOnly: true });
      if (block) return notice(shardId, block);
      let r;
      try { r = await target(midi ? mapRange(action, MIDI_RANGE, value) : toPercent(action, value), action.binding); } catch (e) {
        log.error('set-failed', { shard: shardId, error: e });
        r = { ok: false, reason: 'failed' };
      }
      if (r && r.ok) {
        if (action.binding.builtin === 'volume') liveData?.refresh?.('volume'); else if (!midi) actionStates?.refresh?.();
        return;
      }
      const reason = (r && r.reason) || 'failed';
      warnOnce('set-failed', { shard: shardId, reason });
      notice(shardId, { type: 'error', code: failed, reason, ...(action.binding.app ? { name: action.binding.app.name } : {}) });
    }

    async function setConnector(shard, action, value) {
      const b = action.binding;
      if (!connectors || !connectors.has(b.connector)) return notice(shard.id, { type: 'error', code: 'connector-missing', name: connectorName(b.connector) });
      // The connector's action as its manifest says now (an update may have changed it)
      const ca = connectors.action(b.connector, b.action);
      let r;
      if (!ca || ca.kind !== 'value' || !!ca.options !== !!action.options) r = { ok: false, reason: 'unknownAction' };
      else {
        try { r = await connectors.invoke(b.connector, b.action, { value: action.options ? value : mapRange(action, ca, value), params: b.params }); } catch (e) {
          log.error('connector-set-failed', { shard: shard.id, error: e });
          r = { ok: false, reason: 'failed' };
        }
      }
      if (r && r.ok) return;
      const reason = (r && r.reason) || 'failed';
      warnOnce('connector-set-failed', { shard: shard.id, connector: b.connector, reason });
      notice(shard.id, { type: 'error', code: 'connector-failed', name: connectorName(b.connector), reason });
    }

    // The mouse (0.7.2): steps run in order, one at a time beside the message queue; a move or scroll
    // waiting behind another of the same kind and shard is added to it, so a burst of small moves
    // becomes one. A button's 'up' always runs, so none stays pressed.
    const pointerOps = [];
    let pointing = false;
    let appsCheck = null; // { shard, at, block }: the last check of a shard's apps for moves and scrolls
    const num = (v, max) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= max;
    function queuePointer(msg) {
      if (!validField(msg.shard)) return;
      let op;
      if (msg.type === 'click') {
        if (!BUTTONS.includes(msg.button) || ![undefined, 'down', 'up'].includes(msg.phase)) return;
        op = { kind: msg.phase || 'click', shard: msg.shard, button: msg.button };
      } else {
        const max = msg.type === 'pointer' ? MAX_MOVE : MAX_SCROLL;
        if (!num(msg.dx, max) || !num(msg.dy, max) || (!msg.dx && !msg.dy)) return;
        op = { kind: msg.type, shard: msg.shard, dx: msg.dx, dy: msg.dy };
      }
      const last = pointerOps[pointerOps.length - 1];
      if (last && (op.kind === 'pointer' || op.kind === 'scroll') && last.kind === op.kind && last.shard === op.shard) {
        last.dx += op.dx;
        last.dy += op.dy;
      } else if (pointerOps.length < MAX_POINTER_QUEUE || op.kind === 'up') pointerOps.push(op);
      else return;
      if (!pointing) runPointer();
    }
    async function runPointer() {
      pointing = true;
      try {
        while (pointerOps.length && !c.closed) {
          const op = pointerOps.shift();
          await applyPointer(op).catch((e) => log.error('pointer-failed', { shard: op.shard, error: e }));
        }
      } finally { pointing = false; }
    }
    async function applyPointer(op) {
      if (op.kind === 'up') {
        if (c.buttons.delete(op.button) && pointer) pointer.button(op.button, false);
        return;
      }
      if (paused || stopping) return;
      const shard = store.get(op.shard);
      if (!shard) return;
      if (!shard.pointer) {
        warnOnce('denied', { shard: shard.id, device: shortId(c.device.id) });
        return notice(shard.id, { type: 'denied', shard: shard.id, pointer: true });
      }
      if (!pointer || !pointer.supported) return notice(shard.id, { type: 'error', code: 'pointer-failed', reason: 'unavailable' });
      let block;
      if (op.kind === 'pointer' || op.kind === 'scroll') {
        // Moving and scrolling act on no window in particular: only the shard's apps limit them,
        // checked at most every POINTER_APPS_MS while the finger moves
        if (!shard.apps.length) block = null;
        else if (appsCheck && appsCheck.shard === shard.id && Date.now() - appsCheck.at < POINTER_APPS_MS) block = appsCheck.block;
        else {
          block = await frontBlock(shard, '', { appsOnly: true });
          appsCheck = { shard: shard.id, at: Date.now(), block };
        }
      } else block = await frontBlock(shard, '', { overSelf: true });
      if (block) return notice(shard.id, block);
      let r;
      // What waited is added up, within four messages' worth
      const clamp = (v, max) => Math.max(-4 * max, Math.min(4 * max, v));
      if (op.kind === 'pointer') r = pointer.move(clamp(op.dx, MAX_MOVE), clamp(op.dy, MAX_MOVE));
      else if (op.kind === 'scroll') r = pointer.scroll(clamp(op.dx, MAX_SCROLL), clamp(op.dy, MAX_SCROLL));
      else if (op.kind === 'down') {
        if (c.buttons.has(op.button)) return;
        r = pointer.button(op.button, true);
        if (r.ok) c.buttons.add(op.button);
      } else {
        r = pointer.button(op.button, true);
        if (r.ok) {
          await sleep(CLICK_MS);
          r = pointer.button(op.button, false);
        }
      }
      if (!r.ok) {
        warnOnce('pointer-failed', { shard: shard.id, reason: r.reason });
        notice(shard.id, { type: 'error', code: 'pointer-failed', reason: r.reason });
      }
    }

    // Before each step: stopped if the PC was paused, the app is quitting, the tablet left or the
    // shard is gone, and the app in front checked again (it may have changed during a wait). Each
    // keys step comes up before the next one, so a macro cut short leaves nothing pressed.
    async function runMacro(shardId, steps) {
      // Any pause since it began stops it, even one shorter than a wait's slice
      const pauses = pauseCount;
      const stopped = () => paused || pauseCount !== pauses || stopping || c.closed;
      for (const [i, st] of steps.entries()) {
        if (i) await sleep(STEP_GAP_MS);
        if (stopped()) return;
        if (st.wait !== undefined) {
          for (let left = st.wait; left > 0 && !stopped(); left -= WAIT_SLICE_MS) await sleep(Math.min(left, WAIT_SLICE_MS));
          continue;
        }
        const shard = store.get(shardId);
        if (!shard) return;
        const block = await frontBlock(shard, '');
        if (block) return send(block);
        if (stopped()) return;
        if (st.keys) {
          const keys = keysOf(st.keys);
          try {
            await typer.down(keys);
            await sleep(TAP_MS);
          } finally {
            await typer.up(keys);
          }
        } else {
          const r = await typer.text(st.text, stopped);
          if (!r.ok) {
            log.warn('text-not-typed', { shard: shardId, reason: r.reason });
            return send({ type: 'error', code: 'text-failed', reason: r.reason });
          }
        }
      }
    }

    function authOk(device, extra = {}) {
      c.authed = true;
      c.device = device;
      c.session = sessionFor(device.id);
      sessions.get(c.session).conns++;
      clearTimeout(authTimer);
      send({ type: extra.token ? 'paired' : 'ok', device: { id: device.id, name: device.name }, paused, version: appVersion, session: c.session, fixedUrl: fixedUrl(), shardOrigin: c.shardOrigin, pc: pcId, tapSound: tapForTablets(), ...extra });
    }

    async function pair(msg) {
      const gate = limiter.check(c.ip);
      if (!gate.ok) {
        log.warn('pair-rate-limited');
        send({ type: 'error', code: 'rate-limited', retryAfter: gate.retryAfter });
        return ws.close(CLOSE.rateLimited, 'Too many attempts');
      }
      const attempt = typeof msg.token === 'string' ? { token: msg.token }
        : typeof msg.code === 'string' ? { code: msg.code } : {};
      if (!pairing.consume(attempt)) {
        const { alert } = limiter.fail(c.ip);
        log.warn('pair-failed', { alert });
        if (alert && onAlert) onAlert({ ip: c.ip });
        send({ type: 'error', code: 'pair-failed' });
        return ws.close(CLOSE.unknownDevice, 'Invalid pairing code');
      }
      limiter.success(c.ip);
      const name = cleanName(msg.name);

      // Optional confirmation on the PC: the tablet waits (the auth timeout doesn't apply meanwhile)
      // The question on the PC is closed (signal) as soon as its answer can no longer count: the
      // tablet disconnected or the time ran out. Answering a stale dialog would do nothing.
      const asking = new AbortController();
      const decision = confirmPairing ? confirmPairing({ name, ip: c.ip, signal: asking.signal }) : true;
      if (decision !== true) {
        clearTimeout(authTimer);
        send({ type: 'pending' });
        let timer;
        let onClose;
        let timedOut = false;
        const accepted = await Promise.race([
          Promise.resolve(decision).catch((e) => { log.error('pair-confirm-failed', { error: e }); return false; }),
          new Promise((r) => { timer = setTimeout(() => { timedOut = true; r(false); }, confirmTimeoutMs); }),
          new Promise((r) => { onClose = () => r(false); ws.once('close', onClose); }),
        ]);
        clearTimeout(timer);
        ws.off('close', onClose);
        asking.abort();
        if (ws.readyState !== ws.OPEN) return log.info('pair-abandoned');
        if (accepted !== true) {
          log.info('pair-rejected', { reason: timedOut ? 'timeout' : 'user' });
          send({ type: 'error', code: 'pair-rejected' });
          return ws.close(CLOSE.pairingRejected, 'Pairing rejected');
        }
      }
      const { device, token } = devices.add(name, c.ip);
      log.info('device-paired', { device: shortId(device.id), confirmed: decision !== true });
      authOk(device, { token });
    }

    // The tablet arrived at the fixed address with a move token (see /api/move). Like a device
    // token, it's 128 random bits, so failures aren't rate limited.
    function move(token) {
      const now = Date.now();
      let found = null;
      for (const [id, m] of moves) {
        if (m.until <= now) moves.delete(id);
        else if (safeEqual(token, m.token)) found = { id, carry: m.carry };
      }
      if (found) moves.delete(found.id);
      const renewed = found && devices.renewToken(found.id);
      if (!renewed) {
        log.info('move-unknown-token');
        return ws.close(CLOSE.unknownDevice, 'Unknown move token');
      }
      log.info('device-moved', { device: shortId(renewed.device.id) });
      authOk(renewed.device, { token: renewed.token, carry: found.carry });
    }

    async function handle(msg) {
      if (!c.authed) {
        // A paired device: its token is 256 random bits, so failures aren't rate limited (and an
        // attacker can't lock real devices out by failing on purpose)
        if (msg.type === 'auth' && typeof msg.token === 'string') {
          const device = devices.verify(msg.token, c.ip);
          // The local panel's device only exists for this PC: from anywhere else it is unknown
          if (device && (!device.local || isLoopback(c.ip))) return authOk(device);
          // The tablet says which PC it paired with (`pc` from its last ok/paired). Another one means
          // another LibreShard answers at this address now (it took the fixed name while that PC was
          // off): the tablet keeps its token instead of forgetting it. Only this mismatch is told,
          // never this PC's id.
          if (pcId && typeof msg.pc === 'string' && msg.pc && msg.pc !== pcId) {
            log.info('auth-other-pc');
            return ws.close(CLOSE.otherPc, 'Paired with another PC');
          }
          log.info('auth-unknown-device');
          return ws.close(CLOSE.unknownDevice, 'Unknown device');
        }
        if (msg.type === 'pair') return pair(msg);
        if (msg.type === 'move' && typeof msg.token === 'string') return move(msg.token);
        return ws.close(CLOSE.unknownDevice, 'Authentication required');
      }

      // The tablet opened a shard (or went back to the menu): drives the live indicator
      if (msg.type === 'open') {
        c.open = validField(msg.shard) ? msg.shard : null;
        if (c.open && store.get(c.open)) onShardOpened?.(c.open);
        if (c.watch && c.watch.shard !== c.open) stopWatch(c);
        c.focusState = null;
        updateFocusPolling();
        if (restricted(c)) pollFocus();
        return;
      }

      // The open shard asked for live data (Shard.state, Shard.onState). Only for the shard this
      // connection has open; what it may read was approved on the PC.
      if (msg.type === 'watch') {
        if (!validField(msg.shard) || msg.shard !== c.open) return;
        const shard = store.get(msg.shard);
        if (liveKindsOf(shard).length || connectorsOf(shard).length || statefulOf(shard).length) startWatch(c, shard);
        return;
      }

      // Auto-switch on or off for this tablet, sent after each sign-in. Turning it on decides at once
      // for the app that is in front now.
      if (msg.type === 'auto-switch') {
        if (c.device.local) return;
        c.autoSwitch = msg.on === true;
        c.autoFront = null;
        if (autoSwitchLogged.get(c.device.id) !== c.autoSwitch) {
          autoSwitchLogged.set(c.device.id, c.autoSwitch);
          log.info('auto-switch', { device: shortId(c.device.id), on: c.autoSwitch });
        }
        updateFocusPolling();
        if (c.autoSwitch) pollFocus();
        return;
      }

      // "Allow here too" after a block: the program comes from what the PC detected, never from the message
      if (msg.type === 'allow-app') {
        const b = c.lastBlocked;
        if (!canAllow() || !b || b.shard !== msg.shard || Date.now() - b.at > ALLOW_WINDOW_MS) {
          return send({ type: 'error', code: 'allow-failed' });
        }
        c.lastBlocked = null;
        try { store.addApp(b.shard, b.app); } catch { return send({ type: 'error', code: 'allow-failed' }); }
        return send({ type: 'allowed', shard: b.shard, app: b.app.name });
      }

      if (msg.type === 'set') return queueSet(msg);
      if (POINTER_TYPES.has(msg.type)) return queuePointer(msg);

      if (stopping || !['press', 'down', 'up'].includes(msg.type)) return;
      // A key message names keys, or one of the shard's actions (the PC decides its keys)
      const byAction = msg.action !== undefined;
      if (!validField(msg.shard) || (byAction ? typeof msg.action !== 'string' || !ACTION_ID.test(msg.action) : !validField(msg.keys))) return;
      const heldKey = byAction ? msg.shard + '\n' + msg.action : null;
      // An action held down is released with the keys it pressed, whatever happened since (paused,
      // shard disabled, key changed): 'up' is never blocked
      if (byAction && msg.type === 'up' && c.held.has(heldKey)) {
        const keys = c.held.get(heldKey);
        c.held.delete(heldKey);
        try { await letGo(keys); } catch (e) { log.error('typing-failed', { shard: msg.shard, type: msg.type, error: e }); }
        return;
      }
      // While paused nothing is pressed, but releasing is still allowed so no key stays down
      if (paused && msg.type !== 'up') return;
      const shard = store.get(msg.shard);
      if (!shard) return;
      let combo;
      if (byAction) {
        // An action released without being held here has nothing to release
        if (msg.type === 'up') return;
        const action = shard.actionMap.get(msg.action);
        // Validation lives here, in the agent: only an action whose key the user approved or chose
        if (!action || action.pending) {
          log.warn('denied', { shard: shard.id, device: shortId(c.device.id) });
          return send({ type: 'denied', shard: msg.shard, action: msg.action });
        }
        if (!action.binding) return send({ type: 'unbound', shard: msg.shard, action: msg.action });
        // A macro, an "open" or a web request runs once, on 'press' or 'down' (its 'up' has nothing to release)
        if (action.binding.macro) return startMacro(shard, action.binding.macro, msg);
        if (action.binding.open) return startOpen(shard, msg.action, action.binding.open, msg);
        if (action.binding.http) return startHttp(shard, msg.action, action.binding.http, msg);
        if (action.binding.sound) return startSound(shard, action.binding.sound, msg);
        if (action.binding.connector) return startConnector(shard, action, msg);
        if (action.binding.builtin) return startBuiltin(shard, msg.action, action, msg);
        if (action.binding.midi) return startMidi(shard, msg.action, action, msg);
        combo = action.binding.keys;
      } else {
        combo = normalize(msg.keys);
        // Validation lives here, in the agent: a shard can only use what it declared and the user approved.
        if (!shard.allowed.has(combo)) {
          log.warn('denied', { shard: shard.id, device: shortId(c.device.id) });
          return send({ type: 'denied', shard: msg.shard, keys: combo });
        }
      }
      const holdAs = heldKey || combo;
      if (msg.type === 'down' && !c.held.has(holdAs) && c.held.size >= MAX_HELD) {
        log.warn('too-many-held', { device: shortId(c.device.id) });
        return send({ type: 'error', code: 'too-many-held' });
      }
      // A key missing from this system's keyboard map would crash the app (see keys.unavailable).
      // It can't have been pressed, so there's nothing to release either.
      const missing = unavailableKeys(combo);
      if (missing.length) {
        log.warn('key-unavailable', { shard: shard.id, keys: missing.join('+') });
        return send({ type: 'error', code: 'key-unavailable', keys: missing.join('+') });
      }

      if (msg.type !== 'up') {
        const block = await frontBlock(shard, combo);
        if (block) return send(block);
        tapFeedback(shard, msg);
      }

      try {
        if (msg.type === 'press') {
          const keys = keysOf(combo);
          try {
            await typer.down(keys);
            await sleep(TAP_MS);
          } finally {
            await typer.up(keys);
          }
        } else if (msg.type === 'down') {
          const keys = keysOf(combo);
          c.held.set(holdAs, keys);
          await typer.down(keys);
        } else {
          const keys = c.held.get(combo) || keysOf(combo);
          c.held.delete(combo);
          await typer.up(keys);
        }
      } catch (e) {
        log.error('typing-failed', { shard: shard.id, type: msg.type, error: e });
      }
    }
  });

  // Lets go of something held: keys, or a MIDI note (its note off)
  const letGo = async (held) => {
    if (!held.midi) return typer.up(held);
    if (typeof triggers.midi === 'function') await triggers.midi(held.midi, 'up');
  };

  // The mouse buttons a connection holds down (a drag), let go
  function releaseButtons(c) {
    for (const b of c.buttons) {
      const r = pointer ? pointer.button(b, false) : { ok: true };
      if (!r.ok) log.error('release-failed', { reason: r.reason });
    }
    c.buttons.clear();
  }

  const releaseHeld = async () => {
    for (const c of conns) {
      for (const keys of c.held.values()) await letGo(keys).catch((e) => log.error('release-failed', { error: e }));
      c.held.clear();
      releaseButtons(c);
    }
  };

  // Releases every held combo on every connection and stops typing. Called before the app quits.
  server.releaseAll = async () => {
    stopping = true;
    // A running macro stops before its next step; wait for the step it's in to let its keys go
    await Promise.all([...conns].map((c) => c.macro));
    await releaseHeld();
  };

  // Pausing releases whatever is held and tells every tablet
  server.setPaused = async (on) => {
    paused = !!on;
    if (paused) pauseCount++;
    log.info('paused', { on: paused });
    if (paused) {
      try { player.stopAll(); } catch (e) { log.error('sound-stop-failed', { error: e }); }
      await releaseHeld();
    }
    broadcast({ type: 'paused', value: paused });
  };
  server.isPaused = () => paused;

  // The sound on tap changed on the PC: every tablet hears the new one
  server.tapSoundChanged = () => broadcast({ type: 'tap-sound', ...tapForTablets() });

  // The PC's setting for the This PC panel changed: turned on, it decides at once for the app in front
  server.autoSwitchChanged = () => {
    for (const c of conns) if (c.device?.local) c.autoFront = null;
    updateFocusPolling();
    if ([...conns].some(autoSwitching)) pollFocus();
  };
  server.store = store;

  // ws re-emits the HTTP server's errors on the WebSocketServer; without a listener they would crash
  // the process. Listen errors are reported through the returned promise instead.
  wss.on('error', () => {});

  return new Promise((resolve, reject) => {
    const fail = (e) => {
      detach();
      reject(e);
    };
    server.once('error', fail);
    server.listen(port, host, () => {
      server.off('error', fail);
      resolve(server);
    });
  });
}

module.exports = { localOrigin, startServer, CLOSE };
