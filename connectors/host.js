// Runs the enabled connectors, each in its own hidden, sandboxed page (main.js makes the window:
// `open`), and is the only way between that page and the rest of LibreShard. The page talks through
// connector-preload.js with messages; every message is checked here, against the connector's
// manifest and the limits below, before anything happens.
//
// - The page has no network of its own: "fetch", "ws.*" and (0.8.1) "sock.*" messages, for TCP and
//   UDP sockets, go to connectors/net.js, which only reaches the manifest's destinations. A UDP
//   socket opened with { osc: true } carries OSC packets, encoded and decoded here (connectors/osc.js).
//   "grpc.*" messages (0.8.1) make gRPC calls, with messages as bytes, through connectors/grpc.js.
// - It reads (0.8.1) only the files and folders the user picked on the PC for its manifest's "files"
//   ("files.*" messages, connectors/files.js), by name, without ever learning where they are.

// - It publishes state ("state", only declared keys and types) and its status ("status"), which the
//   host passes on at most 10 times a second.
// - Actions go the other way (invoke): checked against the manifest and the published lists, and
//   answered within a time limit. Pausing the PC stops them; state keeps coming.
// - A watchdog pings the page: Chromium never reports a hidden page as unresponsive, so one that
//   doesn't answer in time is treated as hung, closed and restarted. After repeated failures it stays
//   stopped and the PC window says so.
//
// open({ id, root, main, onMessage, onGone }) returns { send(msg), close({ force }) }, so the tests
// run with a fake page.
const { EventEmitter } = require('events');
const { nullLog } = require('../log');
const net = require('./net');
const osc = require('./osc');
const { createFileAccess } = require('./files');
const { createGrpcClient, LIMITS: GRPC_LIMITS } = require('./grpc');

const TIMING = {
  helloMs: 10000, // the page must say hello this soon after opening
  pingEveryMs: 5000,
  pingTimeoutMs: 2000,
  actionMs: 5000,
  healthyMs: 60000, // running this long resets the failure count
  backoffMs: [1000, 2000, 5000, 10000, 30000],
  maxFailures: 5,
  stateEveryMs: 100, // state goes out at most this often
};
const LIMITS = {
  sockets: 8, // WebSockets, TCP/UDP sockets and gRPC streams together
  fetches: 8, // HTTP requests and unary gRPC calls together
  actions: 20, // actions waiting for the page's answer
  stateBytes: 256 * 1024,
  valueBytes: 64 * 1024,
  listItems: 1000,
  logLines: 200,
  logLine: 500,
  messagesPerSecond: 500,
  statusMessage: 200,
  wsMessageBytes: 1024 * 1024,
  reads: 8, // file reads and lists at a time
  watches: 10,
};
const PAGE_STATUSES = ['connected', 'connecting', 'disconnected', 'error'];
const isReq = (v) => Number.isInteger(v) && v > 0 && v < 2 ** 31;
const short = (v, max) => String(v ?? '').slice(0, max);

// A state value of the declared type, or undefined if it doesn't fit; null clears a value
function cleanStateValue(type, v) {
  if (v === null) return null;
  switch (type) {
    case 'boolean': return typeof v === 'boolean' ? v : undefined;
    case 'number': return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
    case 'string': return typeof v === 'string' ? v : undefined;
    case 'list': return Array.isArray(v) && v.length <= LIMITS.listItems && v.every((x) => typeof x === 'string') ? [...v] : undefined;
    default: return undefined;
  }
}

// isPaused(): whether the PC is paused (server.isPaused), which refuses actions
function createConnectorHost({ open, store, log = nullLog, deny, isPaused = () => false, netImpl = net, fileAccess = createFileAccess, grpcClient = createGrpcClient, timing = {}, limits = {}, now = Date.now }) {
  const T = { ...TIMING, ...timing };
  const L = { ...LIMITS, ...limits };
  const events = new EventEmitter();
  const instances = new Map(); // id → the running (or waiting to restart) connector

  const info = (id) => instances.get(id) || null;

  function setStatus(inst, status, message = '') {
    if (inst.status === status && inst.message === message) return;
    inst.status = status;
    inst.message = message;
    events.emit('status', inst.id, { status, message });
    events.emit('change');
  }

  function pushLog(inst, level, text) {
    inst.logs.push({ at: now(), level, text: short(text, L.logLine) });
    if (inst.logs.length > L.logLines) inst.logs.splice(0, inst.logs.length - L.logLines);
  }

  function emitState(inst) {
    inst.stateTimer = null;
    events.emit('state', inst.id, { ...inst.state });
  }

  function send(inst, msg) {
    if (inst.page) inst.page.send(msg);
  }

  // Closes what a page left open, and fails what it was answering
  function cleanup(inst) {
    clearTimeout(inst.helloTimer);
    clearInterval(inst.pingTimer);
    clearTimeout(inst.pongTimer);
    clearTimeout(inst.stateTimer);
    inst.helloTimer = inst.pingTimer = inst.pongTimer = inst.stateTimer = null;
    for (const ws of inst.sockets.values()) { try { ws.terminate ? ws.terminate() : ws.close(); } catch { /* already closed */ } }
    inst.sockets.clear();
    for (const r of inst.raw.values()) { try { r.close(); } catch { /* already closed */ } }
    inst.raw.clear();
    // Cancelled quietly: the page is going
    const calls = [...inst.calls.values()];
    inst.calls.clear();
    for (const c of calls) c.cancel();
    if (inst.grpc) inst.grpc.close();
    inst.grpc = null;
    if (inst.files) inst.files.close();
    inst.files = null;
    inst.watches.clear();
    for (const p of inst.pending.values()) { clearTimeout(p.timer); p.resolve({ ok: false, reason: 'notRunning' }); }
    inst.pending.clear();
    inst.hello = false;
  }

  function start(id) {
    const entry = store.get(id);
    if (!entry) return;
    let inst = instances.get(id);
    if (inst && inst.page) return; // already running
    if (!inst) {
      inst = { id, status: null, message: '', state: {}, logs: [], sockets: new Map(), raw: new Map(), calls: new Map(), grpc: null, watches: new Map(), reads: 0, pending: new Map(), failures: 0, fetches: 0, seq: 0, page: null };
      instances.set(id, inst);
    }
    clearTimeout(inst.restartTimer);
    inst.restartTimer = null;
    if (!entry.enabled) { setStatus(inst, 'disabled'); return; }
    inst.entry = entry;
    inst.files = fileAccess({ files: entry.manifest.files || [], pathOf: (fileId) => (store.fileOf ? store.fileOf(id, fileId) : null) });
    inst.state = {};
    inst.startedAt = now();
    inst.window = { start: now(), count: 0 };
    inst.stopping = false;
    setStatus(inst, 'starting');
    let page;
    try {
      page = open({ id, root: entry.root, main: entry.manifest.main, onMessage: (msg) => onMessage(inst, page, msg), onGone: (reason) => gone(inst, page, reason) });
    } catch (e) {
      log.error('connector-open-failed', { connector: id, error: e });
      setStatus(inst, 'crashed', short(e.message, L.statusMessage));
      return;
    }
    inst.page = page;
    inst.helloTimer = setTimeout(() => {
      if (inst.page === page && !inst.hello) fail(inst, page, 'noStart');
    }, T.helloMs);
    log.info('connector-started', { connector: id, version: entry.manifest.version });
  }

  // The page closed, crashed or was closed for hanging: clean up, then start again after a while
  function gone(inst, page, reason) {
    if (inst.page !== page) return; // an older page
    cleanup(inst);
    inst.page = null;
    if (inst.stopping) return;
    if (now() - inst.startedAt > T.healthyMs) inst.failures = 0;
    inst.failures++;
    log.warn('connector-gone', { connector: inst.id, reason, failures: inst.failures });
    pushLog(inst, 'error', `Stopped (${reason})`);
    if (inst.failures >= T.maxFailures) {
      setStatus(inst, 'crashed', reason);
      log.warn('connector-gave-up', { connector: inst.id });
      return;
    }
    setStatus(inst, 'restarting', reason);
    const wait = T.backoffMs[Math.min(inst.failures - 1, T.backoffMs.length - 1)];
    inst.restartTimer = setTimeout(() => { inst.restartTimer = null; start(inst.id); }, wait);
  }

  // Closes a page that misbehaves (hung, never started) and counts it as a failure. Counted first:
  // closing may report the page gone right away, with a less useful reason.
  function fail(inst, page, reason) {
    gone(inst, page, reason);
    try { page.close({ force: true }); } catch { /* already gone */ }
  }

  function watchdog(inst, page) {
    let n = 0;
    inst.pingTimer = setInterval(() => {
      if (inst.page !== page || inst.pongTimer) return;
      const expected = ++n;
      inst.expectedPong = expected;
      send(inst, { type: 'ping', n: expected });
      inst.pongTimer = setTimeout(() => { inst.pongTimer = null; if (inst.page === page) fail(inst, page, 'hung'); }, T.pingTimeoutMs);
    }, T.pingEveryMs);
  }

  function reply(inst, msg) { send(inst, msg); }

  // Destinations only use plain settings (a host, a port), never secrets
  function targetsOf(inst) {
    return netImpl.resolveTargets(inst.entry.manifest.connect, store.settingsOf(inst.id).values);
  }

  /* ---------- Messages from the page ---------- */

  function onMessage(inst, page, msg) {
    if (inst.page !== page || !msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;
    // A page that floods is cut short: the extra messages are dropped
    const t = now();
    if (t - inst.window.start >= 1000) inst.window = { start: t, count: 0 };
    if (++inst.window.count > L.messagesPerSecond) {
      if (inst.window.count === L.messagesPerSecond + 1) pushLog(inst, 'warn', 'Too many messages: some were dropped');
      return;
    }
    switch (msg.type) {
      case 'hello': {
        if (inst.hello) return;
        inst.hello = true;
        clearTimeout(inst.helloTimer);
        inst.helloTimer = null;
        setStatus(inst, 'running');
        watchdog(inst, page);
        // Decrypting may take a moment: the settings follow as soon as they're ready
        Promise.resolve().then(() => store.forConnector(inst.id)).catch(() => ({})).then((values) => {
          if (inst.page === page) send(inst, { type: 'settings', values });
        });
        return;
      }
      case 'pong':
        if (msg.n === inst.expectedPong) { clearTimeout(inst.pongTimer); inst.pongTimer = null; }
        return;
      case 'status':
        if (!PAGE_STATUSES.includes(msg.status)) return;
        setStatus(inst, msg.status, short(msg.message, L.statusMessage));
        return;
      case 'state': return onState(inst, msg.values);
      case 'reply': {
        const p = isReq(msg.req) && inst.pending.get(msg.req);
        if (!p) return;
        inst.pending.delete(msg.req);
        clearTimeout(p.timer);
        p.resolve(msg.ok === true ? { ok: true } : { ok: false, reason: 'failed', error: short(msg.error, 200) });
        return;
      }
      case 'log': {
        const level = ['info', 'warn', 'error'].includes(msg.level) ? msg.level : 'info';
        pushLog(inst, level, msg.text);
        events.emit('log', inst.id);
        return;
      }
      case 'fetch': return onFetch(inst, msg);
      case 'ws.open': return onSocketOpen(inst, msg);
      case 'ws.send': {
        const ws = inst.sockets.get(msg.sock);
        if (!ws || typeof msg.data !== 'string' || msg.data.length > L.wsMessageBytes * 2) return;
        try { ws.send(msg.binary === true ? Buffer.from(msg.data, 'base64') : msg.data); } catch { /* closed meanwhile */ }
        return;
      }
      case 'ws.close': {
        const ws = inst.sockets.get(msg.sock);
        if (!ws) return;
        const code = Number.isInteger(msg.code) && (msg.code === 1000 || (msg.code >= 3000 && msg.code <= 4999)) ? msg.code : 1000;
        try { ws.close(code, short(msg.reason, 120)); } catch { /* closed meanwhile */ }
        return;
      }
      case 'files.read':
      case 'files.list': return onFileRequest(inst, msg);
      case 'files.watch': return onFileWatch(inst, msg);
      case 'files.unwatch': {
        const stop = inst.watches.get(msg.watch);
        if (stop) { inst.watches.delete(msg.watch); stop(); }
        return;
      }
      case 'grpc.unary': return onGrpcUnary(inst, msg);
      case 'grpc.open': return onGrpcOpen(inst, msg);
      case 'grpc.cancel': {
        const c = inst.calls.get(msg.call);
        if (c) c.cancel();
        return;
      }
      case 'sock.open': return onRawOpen(inst, msg);
      case 'sock.send': return onRawSend(inst, msg);
      case 'sock.close': {
        const r = inst.raw.get(msg.sock);
        if (r) r.close();
        return;
      }
      case 'store.get':
      case 'store.set': {
        if (!isReq(msg.req)) return;
        try {
          if (msg.type === 'store.set') store.setData(inst.id, msg.value);
          reply(inst, { type: 'store.result', req: msg.req, ok: true, value: msg.type === 'store.get' ? store.data(inst.id) : undefined });
        } catch (e) {
          reply(inst, { type: 'store.result', req: msg.req, ok: false, error: short(e.message, 200) });
        }
        return;
      }
      default:
    }
  }

  function onState(inst, values) {
    if (!values || typeof values !== 'object' || Array.isArray(values)) return;
    const declared = inst.entry.manifest.state;
    const next = { ...inst.state };
    for (const [k, v] of Object.entries(values)) {
      const item = declared.find((s) => s.id === k);
      const clean = item && cleanStateValue(item.type, v);
      if (clean === undefined) { pushLog(inst, 'warn', `State "${short(k, 64)}" ignored: not declared, or not a ${item ? item.type : 'known key'}`); continue; }
      if (clean !== null && Buffer.byteLength(JSON.stringify(clean)) > L.valueBytes) { pushLog(inst, 'warn', `State "${k}" ignored: larger than 64 KB`); continue; }
      if (clean === null) delete next[k];
      else next[k] = clean;
    }
    if (Buffer.byteLength(JSON.stringify(next)) > L.stateBytes) { pushLog(inst, 'warn', 'State ignored: it would be larger than 256 KB'); return; }
    inst.state = next;
    if (!inst.stateTimer) inst.stateTimer = setTimeout(() => emitState(inst), T.stateEveryMs);
  }

  async function onFetch(inst, msg) {
    if (!isReq(msg.req)) return;
    const page = inst.page;
    const answer = (r) => { if (inst.page === page) reply(inst, { type: 'fetch.result', req: msg.req, ...r }); };
    if (inst.fetches >= L.fetches) return answer({ ok: false, error: { code: 'busy', message: `At most ${L.fetches} requests at a time` } });
    inst.fetches++;
    try {
      const response = await netImpl.request(msg.url, msg.init || {}, { targets: targetsOf(inst), deny });
      answer({ ok: true, response });
    } catch (e) {
      if (e.code === 'notDeclared') pushLog(inst, 'warn', e.message);
      answer({ ok: false, error: { code: e.code || 'network', message: short(e.message, 200) } });
    } finally {
      inst.fetches--;
    }
  }

  function onSocketOpen(inst, msg) {
    const sock = msg.sock;
    if (!isReq(sock) || inst.sockets.has(sock) || inst.raw.has(sock)) return;
    const event = (e) => send(inst, { type: 'ws.event', sock, ...e });
    if (connections(inst) >= L.sockets) {
      event({ event: 'error', message: `At most ${L.sockets} connections at a time` });
      return event({ event: 'close', code: 1006, reason: '' });
    }
    let ws;
    try {
      ws = netImpl.socket(msg.url, { targets: targetsOf(inst), protocols: msg.protocols, deny });
    } catch (e) {
      if (e.code === 'notDeclared') pushLog(inst, 'warn', e.message);
      event({ event: 'error', message: short(e.message, 200) });
      return event({ event: 'close', code: 1006, reason: '' });
    }
    inst.sockets.set(sock, ws);
    const page = inst.page;
    const live = () => inst.page === page && inst.sockets.get(sock) === ws;
    ws.on('open', () => { if (live()) event({ event: 'open', protocol: ws.protocol || '' }); });
    ws.on('message', (data, isBinary) => {
      if (!live()) return;
      if (isBinary) event({ event: 'message', binary: true, data: Buffer.from(data).toString('base64') });
      else event({ event: 'message', data: data.toString('utf8') });
    });
    ws.on('error', (e) => {
      if (!live()) return;
      if (e && e.code === 'EDESTINATION') pushLog(inst, 'warn', e.message);
      event({ event: 'error', message: short(e && e.message, 200) });
    });
    ws.on('close', (code, reason) => {
      if (inst.sockets.get(sock) === ws) inst.sockets.delete(sock);
      if (inst.page === page) event({ event: 'close', code, reason: short(reason && reason.toString('utf8'), 120) });
    });
  }

  const connections = (inst) => inst.sockets.size + inst.raw.size + inst.calls.size;

  /* ---------- gRPC (0.8.1) ---------- */

  // One client per running connector: its connections close with the page
  function grpcOf(inst) {
    if (!inst.grpc) inst.grpc = grpcClient();
    return inst.grpc;
  }

  // The message a page sends, as bytes: base64 of up to gRPC's message size
  function grpcBytes(data) {
    if (data === undefined || data === '') return Buffer.alloc(0);
    if (typeof data !== 'string' || data.length > Math.ceil(GRPC_LIMITS.messageBytes / 3) * 4) return null;
    return Buffer.from(data, 'base64');
  }

  // Starts a call; `onEnd` gets the end ({ status?, code, message, metadata }), once, later
  function grpcCall(inst, msg, bytes, stream, onMessage, onEnd) {
    const c = grpcOf(inst).call(msg.url, msg.method, bytes, { metadata: msg.metadata, timeout: msg.timeout, stream }, { targets: targetsOf(inst), deny });
    c.on('message', onMessage);
    c.on('end', (end) => {
      if (end.code === 'notDeclared') pushLog(inst, 'warn', end.message);
      onEnd(end);
    });
    return c;
  }

  // "grpc.unary" { req, url, method, data, metadata, timeout } → "grpc.result" { req, ok, value:
  // { data, metadata } } or { req, ok: false, error: { code, status?, message, metadata } }
  function onGrpcUnary(inst, msg) {
    if (!isReq(msg.req)) return;
    const page = inst.page;
    const answer = (r) => { if (inst.page === page) reply(inst, { type: 'grpc.result', req: msg.req, ...r }); };
    if (inst.fetches >= L.fetches) return answer({ ok: false, error: { code: 'busy', message: `At most ${L.fetches} requests at a time`, metadata: {} } });
    const bytes = grpcBytes(msg.data);
    if (!bytes) return answer({ ok: false, error: { code: 'badRequest', message: 'The message must be bytes', metadata: {} } });
    inst.fetches++;
    let data = null;
    grpcCall(inst, msg, bytes, false, (m) => { data = m; }, (end) => {
      inst.fetches--;
      if (end.status === 0) answer({ ok: true, value: { data: data.toString('base64'), metadata: end.metadata } });
      else answer({ ok: false, error: { code: end.code, ...(end.status === undefined ? {} : { status: end.status }), message: short(end.message, 500), metadata: end.metadata } });
    });
  }

  // "grpc.open" { call, url, method, data, metadata, timeout } → "grpc.event" { call, event:
  // 'message', data } for each message, then { call, event: 'end', code, status?, message, metadata }
  function onGrpcOpen(inst, msg) {
    const id = msg.call;
    if (!isReq(id) || inst.calls.has(id)) return;
    const page = inst.page;
    const event = (e) => { if (inst.page === page) send(inst, { type: 'grpc.event', call: id, ...e }); };
    const end = (e) => event({ event: 'end', code: e.code, ...(e.status === undefined ? {} : { status: e.status }), message: short(e.message, 500), metadata: e.metadata || {} });
    if (connections(inst) >= L.sockets) return end({ code: 'busy', message: `At most ${L.sockets} connections at a time` });
    const bytes = grpcBytes(msg.data);
    if (!bytes) return end({ code: 'badRequest', message: 'The message must be bytes' });
    const c = grpcCall(inst, msg, bytes, true, (m) => { if (inst.calls.get(id) === c) event({ event: 'message', data: m.toString('base64') }); }, (e) => {
      if (inst.calls.get(id) !== c) return; // cancelled with the page
      inst.calls.delete(id);
      end(e);
    });
    inst.calls.set(id, c);
  }

  // A TCP or UDP socket (0.8.1): "sock.open" { sock, url, osc }, then "sock.event" messages back:
  // open, data (base64, or an OSC packet), error and close (once)
  function onRawOpen(inst, msg) {
    const sock = msg.sock;
    if (!isReq(sock) || inst.sockets.has(sock) || inst.raw.has(sock)) return;
    const event = (e) => send(inst, { type: 'sock.event', sock, ...e });
    const refuse = (message) => { event({ event: 'error', message: short(message, 200) }); event({ event: 'close' }); };
    if (connections(inst) >= L.sockets) return refuse(`At most ${L.sockets} connections at a time`);
    const withOsc = msg.osc === true;
    if (withOsc && !/^udp:/i.test(String(msg.url))) return refuse('OSC works over udp:// addresses');
    let r;
    try {
      r = netImpl.rawSocket(msg.url, { targets: targetsOf(inst), deny });
    } catch (e) {
      if (e.code === 'notDeclared') pushLog(inst, 'warn', e.message);
      return refuse(e.message);
    }
    r.osc = withOsc;
    inst.raw.set(sock, r);
    const page = inst.page;
    const live = () => inst.page === page && inst.raw.get(sock) === r;
    r.on('open', () => { if (live()) event({ event: 'open' }); });
    r.on('data', (buf) => {
      if (!live()) return;
      if (!withOsc) return event({ event: 'data', data: Buffer.from(buf).toString('base64') });
      let packet;
      try { packet = osc.decode(buf); } catch (e) { return pushLog(inst, 'warn', `An OSC packet was dropped: ${e.message}`); }
      event({ event: 'data', packet });
    });
    r.on('error', (e) => {
      if (!live()) return;
      if (e && e.code === 'notDeclared') pushLog(inst, 'warn', e.message);
      event({ event: 'error', message: short(e && e.message, 200) });
    });
    r.on('close', () => {
      if (inst.raw.get(sock) === r) inst.raw.delete(sock);
      if (inst.page === page) event({ event: 'close' });
    });
  }

  function onRawSend(inst, msg) {
    const r = inst.raw.get(msg.sock);
    if (!r) return;
    let buf;
    try {
      if (r.osc) buf = osc.encode(msg.packet);
      else if (typeof msg.data === 'string' && msg.data.length <= L.wsMessageBytes * 2) buf = Buffer.from(msg.data, 'base64');
      else return;
      r.send(buf);
    } catch (e) {
      send(inst, { type: 'sock.event', sock: msg.sock, event: 'error', message: short(e.message, 200) });
    }
  }

  // Reading a picked file or listing a picked folder: answered with "files.result"
  async function onFileRequest(inst, msg) {
    if (!isReq(msg.req) || !inst.files) return;
    const page = inst.page;
    const files = inst.files;
    const answer = (r) => { if (inst.page === page) reply(inst, { type: 'files.result', req: msg.req, ...r }); };
    if (inst.reads >= L.reads) return answer({ ok: false, error: { code: 'busy', message: `At most ${L.reads} reads at a time` } });
    inst.reads++;
    try {
      const value = msg.type === 'files.read'
        ? await files.read(msg.file, { name: msg.name, start: msg.start === undefined ? 0 : msg.start })
        : await files.list(msg.file);
      answer({ ok: true, value });
    } catch (e) {
      answer({ ok: false, error: { code: e.code || 'unreadable', message: short(e.message, 200) } });
    } finally {
      inst.reads--;
    }
  }

  // Watching a picked file or folder: "files.event" { watch, name? } on each change, or { watch,
  // error } once if it can't be watched
  function onFileWatch(inst, msg) {
    const id = msg.watch;
    if (!isReq(id) || inst.watches.has(id) || !inst.files) return;
    const event = (e) => send(inst, { type: 'files.event', watch: id, ...e });
    if (inst.watches.size >= L.watches) return event({ error: { code: 'busy', message: `At most ${L.watches} watches at a time` } });
    const page = inst.page;
    try {
      const stop = inst.files.watch(msg.file, (change) => { if (inst.page === page && inst.watches.has(id)) event(change.name ? { name: change.name } : {}); });
      inst.watches.set(id, stop);
    } catch (e) {
      event({ error: { code: e.code || 'unreadable', message: short(e.message, 200) } });
    }
  }

  /* ---------- Actions ---------- */

  // Runs one of the connector's actions. { ok } or { ok: false, reason } with reason one of
  // notRunning, paused, busy, unknownAction, badValue, badParams, timeout, failed (with `error`).
  function invoke(id, actionId, { value, params } = {}) {
    const inst = instances.get(id);
    if (!inst || !inst.page || !inst.hello) return Promise.resolve({ ok: false, reason: 'notRunning' });
    if (isPaused()) return Promise.resolve({ ok: false, reason: 'paused' });
    if (inst.pending.size >= L.actions) return Promise.resolve({ ok: false, reason: 'busy' });
    const action = inst.entry.manifest.actions.find((a) => a.id === actionId);
    if (!action) return Promise.resolve({ ok: false, reason: 'unknownAction' });
    if (action.kind === 'value') {
      const fits = action.options
        ? typeof value === 'string' && Array.isArray(inst.state[action.options]) && inst.state[action.options].includes(value)
        : typeof value === 'number' && Number.isFinite(value) && value >= action.min && value <= action.max;
      if (!fits) return Promise.resolve({ ok: false, reason: 'badValue' });
    } else if (value !== undefined) return Promise.resolve({ ok: false, reason: 'badValue' });
    const given = params && typeof params === 'object' && !Array.isArray(params) ? params : {};
    const declared = action.params || [];
    if (Object.keys(given).some((k) => !declared.some((p) => p.id === k))) return Promise.resolve({ ok: false, reason: 'badParams' });
    for (const p of declared) {
      const list = inst.state[p.from];
      if (typeof given[p.id] !== 'string' || !Array.isArray(list) || !list.includes(given[p.id])) return Promise.resolve({ ok: false, reason: 'badParams' });
    }
    const req = ++inst.seq;
    return new Promise((resolve) => {
      const timer = setTimeout(() => { inst.pending.delete(req); resolve({ ok: false, reason: 'timeout' }); }, T.actionMs);
      inst.pending.set(req, { resolve, timer });
      send(inst, { type: 'action', req, action: actionId, ...(value !== undefined ? { value } : {}), params: { ...given } });
    });
  }

  /* ---------- Starting and stopping ---------- */

  function stop(id, status = 'stopped') {
    const inst = instances.get(id);
    if (!inst) return;
    clearTimeout(inst.restartTimer);
    inst.restartTimer = null;
    inst.stopping = true;
    inst.failures = 0; // stopping isn't a failure: the next start begins a fresh count
    const page = inst.page;
    cleanup(inst);
    inst.page = null;
    if (page) { try { page.close({ force: false }); } catch { /* already gone */ } }
    inst.state = {};
    setStatus(inst, status);
    events.emit('state', id, {});
  }

  // Starts again from scratch: after an update, a settings change or the user's "Restart"
  function restart(id) {
    stop(id);
    start(id);
  }

  // Brings the running connectors in line with the store: enabled ones run, disabled ones stop,
  // uninstalled ones go
  function sync() {
    const ids = new Set(store.all().map((e) => e.id));
    for (const id of [...instances.keys()]) {
      if (!ids.has(id)) { stop(id); instances.delete(id); events.emit('change'); }
    }
    for (const e of store.all()) {
      const inst = instances.get(e.id);
      if (!e.enabled) { if (!inst || inst.status !== 'disabled') { if (inst) stop(e.id, 'disabled'); else start(e.id); } continue; }
      if (!inst || (!inst.page && !inst.restartTimer && inst.status !== 'crashed')) start(e.id);
    }
  }

  function stopAll() { for (const id of instances.keys()) stop(id); }

  return {
    start, stop, restart, sync, stopAll, invoke,
    status(id) { const i = info(id); return i ? { status: i.status, message: i.message } : { status: 'stopped', message: '' }; },
    state(id) { const i = info(id); return i ? { ...i.state } : {}; },
    logs(id) { const i = info(id); return i ? i.logs.map((l) => ({ ...l })) : []; },
    on: (event, fn) => events.on(event, fn),
    off: (event, fn) => events.off(event, fn),
  };
}

module.exports = { createConnectorHost, cleanStateValue, TIMING, LIMITS };
