// TCP, UDP and OSC for connectors (0.8.1): tcp:// and udp:// destinations in the manifest, sockets
// opened by connectors/net.js only to them, the host's "sock.*" messages, and OSC packets.
const test = require('node:test');
const assert = require('node:assert/strict');
const nodeNet = require('net');
const dgram = require('dgram');
const { EventEmitter } = require('events');
const { validateConnector } = require('../connectors/manifest');
const { rawSocket, resolveTargets } = require('../connectors/net');
const { createConnectorHost } = require('../connectors/host');
const osc = require('../connectors/osc');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(cond, ms = 3000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await sleep(5);
  }
}
const local = (scheme, port) => [{ scheme, host: '127.0.0.1', port, kind: 'local' }];
const once = (em, ev) => new Promise((resolve) => em.once(ev, resolve));

/* ---------- Manifest ---------- */

test('tcp and udp destinations need a port and have no path; settings fill them in', () => {
  const check = (connect) => validateConnector({
    id: 'x', type: 'connector',
    settings: [{ id: 'host', type: 'host', label: 'Host' }, { id: 'port', type: 'number', label: 'Port', default: 10023 }],
    connect,
  });
  const ok = check(['udp://192.168.1.20:10023', 'tcp://{host}:{port}', 'udp://localhost:9000']);
  assert.equal(ok.ok, true, ok.errors.join('; '));
  assert.deepEqual(ok.manifest.connect.map((d) => [d.scheme, d.kind]), [['udp', 'lan'], ['tcp', 'user'], ['udp', 'local']]);
  assert.deepEqual(resolveTargets(ok.manifest.connect, { host: '10.0.0.5', port: 8000 })[1], { scheme: 'tcp', host: '10.0.0.5', port: 8000, kind: 'user' });
  assert.match(check(['udp://192.168.1.20']).errors[0], /needs a port/);
  assert.match(check(['tcp://192.168.1.20:80/path']).errors[0], /has no path/);
  assert.match(check(['ftp://192.168.1.20:21']).errors[0], /scheme must be/);
});

/* ---------- OSC ---------- */

test('OSC: messages and bundles round-trip, with inferred and explicit types', () => {
  const blob = new Uint8Array([1, 2, 3]);
  const msg = { address: '/ch/01/mix/fader', args: [0.75, 3, 'hi', true, false, null, blob, { type: 'd', value: 1.5 }, { type: 'f', value: 2 }, { type: 'I' }] };
  const bytes = osc.encode(msg);
  assert.equal(bytes.length % 4, 0);
  const back = osc.decode(bytes);
  assert.equal(back.address, '/ch/01/mix/fader');
  assert.equal(back.types, 'fisTFNbdfI');
  assert.deepEqual(back.args.slice(0, 6), [0.75, 3, 'hi', true, false, null]);
  assert.deepEqual([...back.args[6]], [1, 2, 3]);
  assert.deepEqual(back.args.slice(7), [1.5, 2, Infinity]);

  const bundle = { bundle: true, time: [3900000000, 5], packets: [{ address: '/a', args: [1] }, { bundle: true, packets: [{ address: '/b' }] }] };
  assert.deepEqual(osc.decode(osc.encode(bundle)), {
    bundle: true, time: [3900000000, 5],
    packets: [{ address: '/a', args: [1], types: 'i' }, { bundle: true, time: [0, 1], packets: [{ address: '/b', args: [], types: '' }] }],
  });
  // Known bytes: "/x\0\0" ",i\0\0" 00 00 00 07
  assert.deepEqual([...osc.encode({ address: '/x', args: [7] })], [47, 120, 0, 0, 44, 105, 0, 0, 0, 0, 0, 7]);
});

test('OSC: bad packets are refused both ways', () => {
  const bad = (p) => assert.throws(() => osc.encode(p), { code: 'badOsc' });
  bad({ address: 'no-slash' });
  bad({ address: '/a', args: [{ type: 'i', value: 1.5 }] });
  bad({ address: '/a', args: [{ type: 'x', value: 1 }] });
  bad({ address: '/a', args: [{}] });
  bad({ address: '/a\0b' });
  bad({ address: '/a', args: new Array(200).fill(1) });
  bad({ bundle: true, time: [-1, 0], packets: [] });
  let deep = { address: '/a' };
  for (let i = 0; i < 6; i++) deep = { bundle: true, packets: [deep] };
  bad(deep);
  const badIn = (bytes) => assert.throws(() => osc.decode(Buffer.from(bytes)), { code: 'badOsc' });
  badIn([47, 120, 0]); // not a multiple of 4
  badIn([47, 120, 0, 0, 44, 105, 0, 0]); // an int with no bytes
  badIn([47, 120, 0, 0, 44, 122, 0, 0]); // an unknown type
  badIn([120, 0, 0, 0]); // no "/"
  badIn([]);
});

/* ---------- Sockets through the broker ---------- */

test('TCP: a declared destination connects and carries bytes both ways', async () => {
  const srv = nodeNet.createServer((c) => c.on('data', (d) => c.write(Buffer.concat([Buffer.from('echo '), d]))));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  try {
    const s = rawSocket(`tcp://127.0.0.1:${port}`, { targets: local('tcp', port) });
    assert.throws(() => s.send(Buffer.from('early')), { code: 'notOpen' });
    await once(s, 'open');
    s.send(Buffer.from('hi'));
    assert.equal((await once(s, 'data')).toString(), 'echo hi');
    const closed = once(s, 'close');
    s.close();
    await closed;
    assert.throws(() => rawSocket(`tcp://127.0.0.1:${port + 1}`, { targets: local('tcp', port) }), { code: 'notDeclared' });
    assert.throws(() => rawSocket(`udp://127.0.0.1:${port}`, { targets: local('tcp', port) }), { code: 'notDeclared' });
    assert.throws(() => rawSocket(`http://127.0.0.1:${port}`, { targets: local('tcp', port) }), { code: 'badUrl' });
    assert.throws(() => rawSocket('tcp://127.0.0.1', { targets: local('tcp', port) }), { code: 'badUrl' });
    // LibreShard's own server is refused even when declared
    assert.throws(() => rawSocket(`tcp://127.0.0.1:${port}`, { targets: local('tcp', port), deny: (t) => t.port === port }), { code: 'notDeclared' });
  } finally {
    await new Promise((r) => srv.close(r));
  }
});

test('TCP: a refused connection reports an error and closes', async () => {
  const probe = nodeNet.createServer();
  await new Promise((r) => probe.listen(0, '127.0.0.1', r));
  const port = probe.address().port;
  await new Promise((r) => probe.close(r));
  const s = rawSocket(`tcp://127.0.0.1:${port}`, { targets: local('tcp', port) });
  const events = [];
  s.on('error', () => events.push('error'));
  s.on('open', () => events.push('open'));
  await once(s, 'close');
  assert.deepEqual(events, ['error']);
});

test('TCP and UDP: a name must resolve where its kind of place says', async () => {
  const fake = (address) => (_h, _o, cb) => cb(null, [{ address, family: 4 }]);
  const target = [{ scheme: 'tcp', host: 'mixer.example.com', port: 5000, kind: 'internet' }];
  const t = rawSocket('tcp://mixer.example.com:5000', { targets: target, lookup: fake('192.168.1.20') });
  const err = await once(t, 'error');
  assert.equal(err.code, 'notDeclared');
  const u = rawSocket('udp://mixer.example.com:5000', { targets: [{ ...target[0], scheme: 'udp' }], lookup: fake('127.0.0.1') });
  const closed = once(u, 'close');
  assert.equal((await once(u, 'error')).code, 'notDeclared');
  await closed;
});

test('UDP: datagrams both ways, only from the destination, within the size limit', async () => {
  const peer = dgram.createSocket('udp4');
  await new Promise((r) => peer.bind(0, '127.0.0.1', r));
  const port = peer.address().port;
  peer.on('message', (m, from) => peer.send(Buffer.concat([Buffer.from('got '), m]), from.port, from.address));
  try {
    const s = rawSocket(`udp://127.0.0.1:${port}`, { targets: local('udp', port) });
    await once(s, 'open');
    s.send(Buffer.from('ping'));
    assert.equal((await once(s, 'data')).toString(), 'got ping');
    assert.throws(() => s.send(Buffer.alloc(70000)), { code: 'tooBig' });
    const closed = once(s, 'close');
    s.close();
    await closed;
  } finally {
    peer.close();
  }
});

/* ---------- The host's messages ---------- */

const { manifest } = validateConnector({
  id: 'mixer', type: 'connector', name: 'Mixer', version: '1.0.0',
  connect: ['udp://127.0.0.1:10023', 'tcp://127.0.0.1:5000'],
});

function setup(netImpl, limits = {}) {
  const store = {
    entries: [{ id: 'mixer', root: '/c/mixer', manifest, enabled: true }],
    get: (id) => store.entries.find((e) => e.id === id) || null,
    all: () => store.entries,
    forConnector: async () => ({}),
    settingsOf: () => ({ values: {}, secrets: {} }),
  };
  const pages = [];
  const open = ({ onMessage, onGone }) => {
    const p = { sent: [], onMessage, onGone };
    p.send = (msg) => { p.sent.push(msg); if (msg.type === 'ping') setImmediate(() => onMessage({ type: 'pong', n: msg.n })); };
    p.close = () => onGone('closed');
    pages.push(p);
    setImmediate(() => onMessage({ type: 'hello' }));
    return p;
  };
  const host = createConnectorHost({
    open, store, netImpl: { resolveTargets: () => [], ...netImpl },
    timing: { helloMs: 500, pingEveryMs: 1000, pingTimeoutMs: 1000, actionMs: 100, healthyMs: 10000, backoffMs: [20], maxFailures: 3, stateEveryMs: 10 },
    limits,
  });
  return { host, pages };
}

function fakeRaw() {
  const made = [];
  const rawSocketImpl = (url) => {
    if (url.includes('9999')) { const e = new Error('udp://127.0.0.1:9999 is not one of this connector\'s destinations'); e.code = 'notDeclared'; throw e; }
    const r = new EventEmitter();
    r.url = url;
    r.sent = [];
    r.send = (buf) => { if (buf.length > 10) { const e = new Error('The data is too big'); e.code = 'tooBig'; throw e; } r.sent.push(buf); };
    r.close = () => { r.closed = true; setImmediate(() => r.emit('close')); };
    made.push(r);
    return r;
  };
  return { made, rawSocket: rawSocketImpl };
}

test('host: TCP/UDP sockets open through the broker, pass bytes and close with the page', async () => {
  const f = fakeRaw();
  const t = setup({ rawSocket: f.rawSocket }, { sockets: 2 });
  t.host.sync();
  await waitFor(() => t.pages.length && t.pages[0].sent.some((m) => m.type === 'settings'));
  const page = t.pages[0];
  const events = () => page.sent.filter((m) => m.type === 'sock.event');
  page.onMessage({ type: 'sock.open', sock: 1, url: 'tcp://127.0.0.1:5000' });
  f.made[0].emit('open');
  f.made[0].emit('data', Buffer.from([1, 2]));
  page.onMessage({ type: 'sock.send', sock: 1, data: Buffer.from('hi').toString('base64') });
  assert.deepEqual(f.made[0].sent, [Buffer.from('hi')]);
  page.onMessage({ type: 'sock.send', sock: 1, data: Buffer.alloc(20).toString('base64') });
  assert.deepEqual(events(), [
    { type: 'sock.event', sock: 1, event: 'open' },
    { type: 'sock.event', sock: 1, event: 'data', data: Buffer.from([1, 2]).toString('base64') },
    { type: 'sock.event', sock: 1, event: 'error', message: 'The data is too big' },
  ]);
  // Not declared: refused, and the log says so
  page.onMessage({ type: 'sock.open', sock: 2, url: 'udp://127.0.0.1:9999' });
  assert.deepEqual(events().slice(-2).map((e) => e.event), ['error', 'close']);
  assert.match(t.host.logs('mixer').at(-1).text, /not one of this connector's destinations/);
  // The limit counts WebSockets and raw sockets together
  page.onMessage({ type: 'sock.open', sock: 3, url: 'udp://127.0.0.1:10023' });
  page.onMessage({ type: 'ws.open', sock: 4, url: 'ws://127.0.0.1:1' });
  assert.match(page.sent.find((m) => m.type === 'ws.event' && m.sock === 4 && m.event === 'error').message, /At most 2/);
  // The same id can't be reused while open
  page.onMessage({ type: 'sock.open', sock: 1, url: 'udp://127.0.0.1:10023' });
  assert.equal(f.made.length, 2);
  page.onMessage({ type: 'sock.close', sock: 1 });
  await waitFor(() => events().some((e) => e.sock === 1 && e.event === 'close'));
  t.host.stop('mixer');
  assert.equal(f.made[1].closed, true, 'the page going closes its sockets');
});

test('host: an OSC socket encodes what the page sends and decodes what comes back', async () => {
  const f = fakeRaw();
  f.made.length = 0;
  const big = (url) => { const r = f.rawSocket(url); r.send = (buf) => r.sent.push(buf); return r; };
  const t = setup({ rawSocket: big });
  t.host.sync();
  await waitFor(() => t.pages.length && t.pages[0].sent.some((m) => m.type === 'settings'));
  const page = t.pages[0];
  const events = () => page.sent.filter((m) => m.type === 'sock.event');
  page.onMessage({ type: 'sock.open', sock: 1, url: 'tcp://127.0.0.1:5000', osc: true });
  assert.match(events().at(-2).message, /udp/, 'OSC only over UDP');
  page.onMessage({ type: 'sock.open', sock: 2, url: 'udp://127.0.0.1:10023', osc: true });
  const r = f.made.at(-1);
  page.onMessage({ type: 'sock.send', sock: 2, packet: { address: '/ch/01/mix/on', args: [1] } });
  assert.deepEqual(osc.decode(r.sent[0]), { address: '/ch/01/mix/on', args: [1], types: 'i' });
  page.onMessage({ type: 'sock.send', sock: 2, packet: { address: 'bad' } });
  assert.equal(events().at(-1).event, 'error');
  r.emit('data', osc.encode({ address: '/ch/01/mix/fader', args: [0.5] }));
  assert.deepEqual(events().at(-1), { type: 'sock.event', sock: 2, event: 'data', packet: { address: '/ch/01/mix/fader', args: [0.5], types: 'f' } });
  const before = events().length;
  r.emit('data', Buffer.from([1, 2, 3]));
  assert.equal(events().length, before, 'a malformed packet never reaches the page');
  assert.match(t.host.logs('mixer').at(-1).text, /OSC packet was dropped/);
  t.host.stop('mixer');
});
