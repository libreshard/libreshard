// The connector host (connectors/host.js) with fake pages: start-up, state, actions, the watchdog,
// restarts and the network messages
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const { createConnectorHost } = require('../connectors/host');
const { validateConnector } = require('../connectors/manifest');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Waits until cond() holds (timing-based checks stay reliable on a slow CI machine)
async function waitFor(cond, ms = 3000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await sleep(5);
  }
}
// Waits until the newest page said hello and got its settings (a fixed sleep raced on slow CI)
const ready = (t) => waitFor(() => t.pages.length > 0 && t.pages.at(-1).sent.some((m) => m.type === 'settings'));
const FAST = { helloMs: 200, pingEveryMs: 40, pingTimeoutMs: 40, actionMs: 100, healthyMs: 10000, backoffMs: [20], maxFailures: 3, stateEveryMs: 10 };

const { manifest } = validateConnector({
  id: 'obs', type: 'connector', name: 'OBS', version: '1.0.0',
  settings: [{ id: 'host', type: 'host', label: 'Host', default: '127.0.0.1' }, { id: 'password', type: 'secret', label: 'Password' }],
  connect: ['ws://{host}:4455', 'http://{host}:8080'],
  state: [
    { id: 'recording', type: 'boolean', label: 'Recording' },
    { id: 'scene', type: 'string', label: 'Scene' },
    { id: 'scenes', type: 'list', label: 'Scenes' },
    { id: 'inputs', type: 'list', label: 'Inputs' },
  ],
  actions: [
    { id: 'record.toggle', label: 'Record' },
    { id: 'scene', label: 'Scene', kind: 'value', options: 'scenes' },
    { id: 'volume', label: 'Volume', kind: 'value', min: 0, max: 1, step: 0.01, params: [{ id: 'input', label: 'Input', from: 'inputs' }] },
  ],
});

function fakeStore({ enabled = true } = {}) {
  const s = {
    entries: [{ id: 'obs', root: '/c/obs', manifest, bundled: true, enabled }],
    saved: null,
    get: (id) => s.entries.find((e) => e.id === id) || null,
    all: () => s.entries,
    forConnector: async () => ({ host: '127.0.0.1', password: 'pw' }),
    settingsOf: () => ({ values: { host: '127.0.0.1' }, secrets: { password: true } }),
    data: () => s.saved,
    setData: (_id, v) => { if (JSON.stringify(v).length > 50) throw new Error('too big'); s.saved = v; },
  };
  return s;
}

// Each opened page: what it was sent, and its onMessage/onGone to play the page's side
function fakePages({ autoPong = true, autoHello = true } = {}) {
  const pages = [];
  const open = ({ onMessage, onGone }) => {
    const p = { sent: [], closed: null, onMessage, onGone, autoPong };
    p.send = (msg) => {
      p.sent.push(msg);
      if (msg.type === 'ping' && p.autoPong) setImmediate(() => onMessage({ type: 'pong', n: msg.n }));
    };
    // Like the real window: destroying it reports it gone right away
    p.close = ({ force } = {}) => { p.closed = force ? 'force' : 'close'; onGone('closed'); };
    pages.push(p);
    if (autoHello) setImmediate(() => onMessage({ type: 'hello' }));
    return p;
  };
  return { pages, open };
}

function setup(opts = {}) {
  const store = opts.store || fakeStore();
  const f = fakePages(opts.pages);
  const host = createConnectorHost({ open: f.open, store, timing: FAST, ...opts.host });
  const statuses = [];
  host.on('status', (id, s) => statuses.push(s.status));
  return { host, store, pages: f.pages, statuses };
}

test('a connector starts, gets its settings on hello and runs', async () => {
  const t = setup();
  t.host.sync();
  assert.equal(t.host.status('obs').status, 'starting');
  await ready(t);
  assert.equal(t.host.status('obs').status, 'running');
  assert.deepEqual(t.pages[0].sent[0], { type: 'settings', values: { host: '127.0.0.1', password: 'pw' } });
  t.pages[0].onMessage({ type: 'status', status: 'connected', message: 'OBS 31' });
  assert.deepEqual(t.host.status('obs'), { status: 'connected', message: 'OBS 31' });
  t.pages[0].onMessage({ type: 'status', status: 'running-free' });
  assert.equal(t.host.status('obs').status, 'connected', 'an unknown status is ignored');
  t.host.stopAll();
  assert.equal(t.host.status('obs').status, 'stopped');
});

test('a disabled connector does not start', () => {
  const t = setup({ store: fakeStore({ enabled: false }) });
  t.host.sync();
  assert.equal(t.pages.length, 0);
  assert.equal(t.host.status('obs').status, 'disabled');
});

test('state: only declared keys of their type, merged and sent at most every few ms', async () => {
  const t = setup();
  const sent = [];
  t.host.on('state', (_id, s) => sent.push(s));
  t.host.sync();
  await ready(t);
  const page = t.pages[0];
  page.onMessage({ type: 'state', values: { recording: true, scene: 'Game' } });
  page.onMessage({ type: 'state', values: { scenes: ['Game', 'Chat'], ghost: 1, scene: 5, recording: 'yes' } });
  page.onMessage({ type: 'state', values: { scenes: ['a', 2] } });
  await waitFor(() => sent.length >= 1);
  await sleep(20);
  assert.equal(sent.length, 1, 'merged into one');
  assert.deepEqual(sent[0], { recording: true, scene: 'Game', scenes: ['Game', 'Chat'] });
  page.onMessage({ type: 'state', values: { scene: null, inputs: ['x'.repeat(70 * 1024)] } });
  await waitFor(() => sent.length >= 2);
  assert.deepEqual(t.host.state('obs'), { recording: true, scenes: ['Game', 'Chat'] }, 'null removes; a value over 64 KB is ignored');
  assert.ok(t.host.logs('obs').some((l) => /ghost/.test(l.text)), 'the ignored keys are in its log');
  page.onMessage({ type: 'state', values: [1, 2] });
  page.onMessage({ type: 'state' });
  t.host.stopAll();
});

test('actions: checked against the manifest and the published lists, answered or timed out', async () => {
  let paused = false;
  const t = setup({ host: { isPaused: () => paused } });
  assert.deepEqual(await t.host.invoke('obs', 'record.toggle'), { ok: false, reason: 'notRunning' });
  t.host.sync();
  await ready(t);
  const page = t.pages[0];
  page.onMessage({ type: 'state', values: { scenes: ['Game', 'Chat'], inputs: ['Mic'] } });
  const answer = (ok, error) => {
    const msg = page.sent.filter((m) => m.type === 'action').at(-1);
    page.onMessage({ type: 'reply', req: msg.req, ok, error });
    return msg;
  };
  let p = t.host.invoke('obs', 'record.toggle');
  assert.deepEqual(answer(true), { type: 'action', req: 1, action: 'record.toggle', params: {} });
  assert.deepEqual(await p, { ok: true });
  p = t.host.invoke('obs', 'scene', { value: 'Chat' });
  answer(false, 'OBS said no');
  assert.deepEqual(await p, { ok: false, reason: 'failed', error: 'OBS said no' });
  p = t.host.invoke('obs', 'volume', { value: 0.5, params: { input: 'Mic' } });
  assert.deepEqual(answer(true).params, { input: 'Mic' });
  await p;

  const reason = async (...args) => (await t.host.invoke('obs', ...args)).reason;
  assert.equal(await reason('ghost'), 'unknownAction');
  assert.equal(await reason('scene', { value: 'Not a scene' }), 'badValue', 'not in the published list');
  assert.equal(await reason('volume', { value: 2, params: { input: 'Mic' } }), 'badValue');
  assert.equal(await reason('record.toggle', { value: 1 }), 'badValue', 'a trigger takes no value');
  assert.equal(await reason('volume', { value: 0.5 }), 'badParams', 'a missing param');
  assert.equal(await reason('volume', { value: 0.5, params: { input: 'Desktop' } }), 'badParams');
  assert.equal(await reason('volume', { value: 0.5, params: { input: 'Mic', extra: 'x' } }), 'badParams');
  assert.equal(await reason('record.toggle'), 'timeout', 'no answer');
  paused = true;
  assert.equal(await reason('record.toggle'), 'paused');
  paused = false;
  page.onMessage({ type: 'reply', req: 999, ok: true });
  t.host.stopAll();
});

test('actions waiting for an answer are limited: one more is busy until one is answered', async () => {
  const t = setup({ host: { limits: { actions: 2 } } });
  t.host.sync();
  await ready(t);
  const page = t.pages[0];
  const first = t.host.invoke('obs', 'record.toggle');
  t.host.invoke('obs', 'record.toggle');
  assert.deepEqual(await t.host.invoke('obs', 'record.toggle'), { ok: false, reason: 'busy' });
  const msg = page.sent.find((m) => m.type === 'action');
  page.onMessage({ type: 'reply', req: msg.req, ok: true });
  assert.deepEqual(await first, { ok: true });
  const again = t.host.invoke('obs', 'record.toggle');
  assert.equal(page.sent.filter((m) => m.type === 'action').length, 3, 'room again for one');
  t.host.stopAll();
  assert.deepEqual(await again, { ok: false, reason: 'notRunning' });
});

test('a page that hangs is closed and started again; after repeated failures it stays stopped', async () => {
  const t = setup({ pages: { autoPong: false } });
  t.host.sync();
  await waitFor(() => t.host.status('obs').status === 'crashed');
  await sleep(50);
  assert.equal(t.pages.length, FAST.maxFailures, 'restarted until the limit');
  assert.ok(t.pages.every((p) => p.closed === 'force'));
  assert.deepEqual(t.host.status('obs'), { status: 'crashed', message: 'hung' });
  assert.ok(t.statuses.includes('restarting'));
  t.host.restart('obs');
  assert.equal(t.pages.length, FAST.maxFailures + 1, 'the user can start it again');
  t.host.stopAll();
});

test('a page that never says hello counts as a failure; one that answers pings keeps running', async () => {
  const t = setup({ pages: { autoHello: false } });
  const seen = [];
  t.host.on('status', (_id, s) => seen.push(`${s.status} ${s.message}`));
  t.host.sync();
  await waitFor(() => t.pages[0].closed);
  assert.equal(t.pages[0].closed, 'force');
  assert.ok(seen.includes('restarting noStart'), seen.join(', '));
  t.host.stopAll();

  const ok = setup();
  ok.host.sync();
  await waitFor(() => ok.pages[0] && ok.pages[0].sent.filter((m) => m.type === 'ping').length >= 2);
  assert.equal(ok.pages.length, 1);
  assert.equal(ok.host.status('obs').status, 'running');
  assert.ok(ok.pages[0].sent.filter((m) => m.type === 'ping').length >= 2);
  ok.host.stopAll();
});

test('a crash restarts the connector, failing what it was answering', async () => {
  const t = setup();
  t.host.sync();
  await ready(t);
  const p = t.host.invoke('obs', 'record.toggle');
  t.pages[0].onGone('crashed');
  assert.deepEqual(await p, { ok: false, reason: 'notRunning' });
  assert.equal(t.host.status('obs').status, 'restarting');
  await waitFor(() => t.host.status('obs').status === 'running');
  assert.equal(t.pages.length, 2);
  assert.equal(t.host.status('obs').status, 'running');
  t.host.stopAll();
});

test('sync stops disabled connectors and forgets uninstalled ones', async () => {
  const t = setup();
  t.host.sync();
  await ready(t);
  t.store.entries[0] = { ...t.store.entries[0], enabled: false };
  t.host.sync();
  assert.equal(t.pages[0].closed, 'close');
  assert.equal(t.host.status('obs').status, 'disabled');
  t.store.entries[0] = { ...t.store.entries[0], enabled: true };
  t.host.sync();
  await ready(t);
  assert.equal(t.host.status('obs').status, 'running');
  t.store.entries = [];
  t.host.sync();
  assert.equal(t.host.status('obs').status, 'stopped');
  assert.deepEqual(t.host.logs('obs'), []);
});

test('fetch and store messages go through the broker and the store, and are answered', async () => {
  const calls = [];
  const netImpl = {
    resolveTargets: (connect, values) => require('../connectors/net').resolveTargets(connect, values),
    request: async (url, init, { targets }) => {
      calls.push({ url, init, targets });
      if (url.includes('bad')) { const e = new Error('nope'); e.code = 'notDeclared'; throw e; }
      return { status: 200, statusText: 'OK', headers: {}, body: 'hi', url };
    },
  };
  const t = setup({ host: { netImpl } });
  t.host.sync();
  await ready(t);
  const page = t.pages[0];
  page.onMessage({ type: 'fetch', req: 7, url: 'http://127.0.0.1:8080/x', init: { method: 'GET' } });
  page.onMessage({ type: 'fetch', req: 8, url: 'http://bad/' });
  page.onMessage({ type: 'store.set', req: 9, value: { a: 1 } });
  page.onMessage({ type: 'store.get', req: 10 });
  page.onMessage({ type: 'store.set', req: 11, value: 'x'.repeat(100) });
  await waitFor(() => [7, 8, 9, 10, 11].every((req) => page.sent.some((m) => m.req === req)));
  const results = Object.fromEntries(page.sent.filter((m) => m.req >= 7).map((m) => [m.req, m]));
  assert.equal(results[7].response.body, 'hi');
  assert.deepEqual(calls[0].targets.map((x) => `${x.scheme}://${x.host}:${x.port}`), ['ws://127.0.0.1:4455', 'http://127.0.0.1:8080']);
  assert.deepEqual(results[8].error, { code: 'notDeclared', message: 'nope' });
  assert.equal(results[9].ok, true);
  assert.deepEqual(results[10].value, { a: 1 });
  assert.equal(results[11].ok, false);
  t.host.stopAll();
});

test('sockets: opened through the broker, events passed on, limited and closed with the page', async () => {
  const made = [];
  const netImpl = {
    resolveTargets: () => [],
    socket: (url) => {
      if (url.includes('bad')) { const e = new Error('not declared'); e.code = 'notDeclared'; throw e; }
      const ws = new EventEmitter();
      ws.sent = [];
      ws.send = (d) => ws.sent.push(d);
      ws.close = () => setImmediate(() => ws.emit('close', 1000, Buffer.from('bye')));
      ws.terminate = () => { ws.terminated = true; };
      made.push(ws);
      return ws;
    },
  };
  const t = setup({ host: { netImpl, limits: { sockets: 2 } } });
  t.host.sync();
  await ready(t);
  const page = t.pages[0];
  const events = () => page.sent.filter((m) => m.type === 'ws.event');
  page.onMessage({ type: 'ws.open', sock: 1, url: 'ws://127.0.0.1:4455' });
  made[0].emit('open');
  made[0].emit('message', Buffer.from('hello'), false);
  made[0].emit('message', Buffer.from([1, 2, 3]), true);
  page.onMessage({ type: 'ws.send', sock: 1, data: 'out' });
  page.onMessage({ type: 'ws.send', sock: 1, data: Buffer.from([9]).toString('base64'), binary: true });
  assert.deepEqual(made[0].sent, ['out', Buffer.from([9])]);
  assert.deepEqual(events().slice(0, 3), [
    { type: 'ws.event', sock: 1, event: 'open', protocol: '' },
    { type: 'ws.event', sock: 1, event: 'message', data: 'hello' },
    { type: 'ws.event', sock: 1, event: 'message', binary: true, data: Buffer.from([1, 2, 3]).toString('base64') },
  ]);
  page.onMessage({ type: 'ws.open', sock: 2, url: 'ws://bad' });
  assert.deepEqual(events().slice(-2).map((e) => e.event), ['error', 'close']);
  page.onMessage({ type: 'ws.open', sock: 3, url: 'ws://127.0.0.1:4455' });
  page.onMessage({ type: 'ws.open', sock: 4, url: 'ws://127.0.0.1:4455' });
  assert.equal(made.length, 2, 'at most two at a time here');
  assert.match(events().find((e) => e.sock === 4 && e.event === 'error').message, /At most 2/);
  page.onMessage({ type: 'ws.close', sock: 1 });
  await waitFor(() => events().some((e) => e.sock === 1 && e.event === 'close'));
  assert.deepEqual(events().at(-1), { type: 'ws.event', sock: 1, event: 'close', code: 1000, reason: 'bye' });
  t.host.stop('obs');
  assert.equal(made[1].terminated, true, 'the page going closes its sockets');
});

test('a page that floods has its extra messages dropped', async () => {
  const t = setup({ host: { limits: { messagesPerSecond: 20 } } });
  t.host.sync();
  await ready(t);
  for (let i = 0; i < 50; i++) t.pages[0].onMessage({ type: 'log', text: `line ${i}` });
  const logs = t.host.logs('obs');
  assert.ok(logs.length < 25);
  assert.ok(logs.some((l) => /Too many messages/.test(l.text)));
  t.host.stopAll();
});
