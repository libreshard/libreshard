const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const { createResponder, parseMessage, buildResponse, buildQuery, sameSubnet, PORT, GROUP, TYPE } = require('../mdns');
const { nullLog } = require('../log');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check, ms = 2000) {
  for (const end = Date.now() + ms; !check() && Date.now() < end;) await sleep(5);
}
const enc = (n) => Buffer.concat([...n.split('.').map((p) => Buffer.concat([Buffer.from([p.length]), Buffer.from(p)])), Buffer.from([0])]);

// A query as a client sends it: id, then one question (type, and the "unicast response" bit)
function query(name, { id = 0, type = TYPE.A, unicast = false } = {}) {
  const head = Buffer.alloc(12);
  head.writeUInt16BE(id, 0);
  head.writeUInt16BE(1, 4);
  return Buffer.concat([head, enc(name), Buffer.from([0, type, unicast ? 0x80 : 0, 1])]);
}

/* ---------- Packets ---------- */

test('a query is read with its id, name, type and unicast bit', () => {
  const m = parseMessage(query('LibreShard.local', { id: 6178, unicast: true }));
  assert.deepEqual(m, { id: 6178, response: false, questions: [{ name: 'libreshard.local', type: TYPE.A, unicast: true }], answers: [] });
});

test('a one-shot reply keeps the id, repeats the question and has no cache-flush', () => {
  const buf = buildResponse({ name: 'libreshard.local', address: '192.168.0.10', id: 6178, oneShot: true });
  assert.equal(buf.readUInt16BE(0), 6178);
  assert.equal(buf.readUInt16BE(2), 0x8400, 'an authoritative response');
  const m = parseMessage(buf);
  assert.deepEqual(m.questions, [{ name: 'libreshard.local', type: TYPE.A, unicast: false }]);
  assert.deepEqual(m.answers, [{ name: 'libreshard.local', address: '192.168.0.10' }]);
  const rr = buf.length - 14;
  assert.equal(buf.readUInt16BE(rr + 2), 1, 'class IN without cache-flush');
  assert.equal(buf.readUInt32BE(rr + 4), 60, 'TTL');
});

test('a multicast reply has id 0, no question and cache-flush; without an address, no answer', () => {
  const buf = buildResponse({ name: 'libreshard.local', address: '10.0.0.7' });
  const m = parseMessage(buf);
  assert.equal(m.id, 0);
  assert.equal(m.questions.length, 0);
  assert.deepEqual(m.answers, [{ name: 'libreshard.local', address: '10.0.0.7' }]);
  assert.equal(buf.readUInt16BE(buf.length - 12), 0x8001);
  const empty = parseMessage(buildResponse({ name: 'libreshard.local', id: 9, oneShot: true, type: TYPE.AAAA }));
  assert.deepEqual(empty.answers, []);
  assert.deepEqual(empty.questions, [{ name: 'libreshard.local', type: TYPE.AAAA, unicast: false }]);
});

test('compressed names are followed', () => {
  // Answer whose name points back at the question's name (offset 12)
  const q = query('libreshard.local');
  q.writeUInt16BE(0x8400, 2);
  q.writeUInt16BE(1, 6);
  const rr = Buffer.from([0xc0, 12, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4, 192, 168, 0, 20]);
  const m = parseMessage(Buffer.concat([q, rr]));
  assert.deepEqual(m.answers, [{ name: 'libreshard.local', address: '192.168.0.20' }]);
});

test('malformed packets are rejected, never thrown on', () => {
  const ok = query('libreshard.local');
  const bad = [
    Buffer.alloc(5),
    ok.subarray(0, 20), // name cut short
    ok.subarray(0, ok.length - 2), // type and class cut short
    Buffer.concat([ok.subarray(0, 12), Buffer.from([0xc0, 12, 0, 1, 0, 1])]), // pointer to itself
    Buffer.concat([ok.subarray(0, 12), Buffer.from([0x40, 1, 2])]), // reserved label type
    Buffer.concat([ok.subarray(0, 12), Buffer.from([60, 1, 2, 3])]), // label longer than the packet
    Buffer.concat([ok.subarray(0, 12), ...Array(5).fill(Buffer.concat([Buffer.from([63]), Buffer.alloc(63, 97)])), Buffer.from([0, 0, 1, 0, 1])]), // name over 255
    (() => { const b = Buffer.from(ok); b.writeUInt16BE(500, 4); return b; })(), // too many questions
    (() => { const b = Buffer.from(ok); b.writeUInt16BE(2, 6); return b; })(), // answers promised, none there
    'not a buffer',
  ];
  for (const b of bad) assert.equal(parseMessage(b), null);
  for (let n = 0; n < ok.length; n++) parseMessage(ok.subarray(0, n)); // any truncation is safe
});

test('subnets are compared with the mask', () => {
  assert.ok(sameSubnet('192.168.0.82', '192.168.0.10', '255.255.255.0'));
  assert.ok(!sameSubnet('192.168.1.82', '192.168.0.10', '255.255.255.0'));
  assert.ok(sameSubnet('10.1.2.3', '10.200.0.1', '255.0.0.0'));
});

/* ---------- Responder ---------- */

// Sockets that record what is sent, and that tests feed messages into
function fakeNet({ failMembership = false } = {}) {
  const sockets = [];
  const createSocket = (opts) => {
    const s = new EventEmitter();
    Object.assign(s, {
      opts, sent: [], closed: false, membership: null,
      bind: (port, cb) => { s.port = port; setImmediate(cb); },
      addMembership: (group, iface) => { if (failMembership) throw new Error('no multicast'); s.membership = [group, iface]; },
      setMulticastInterface: (iface) => { s.iface = iface; },
      setMulticastTTL: () => {},
      send: (buf, port, address, cb) => { s.sent.push({ m: parseMessage(buf), port, address }); cb?.(null); },
      close: () => { s.closed = true; },
    });
    sockets.push(s);
    return s;
  };
  const on = (iface) => sockets.find((s) => !s.closed && s.iface === iface);
  return { sockets, createSocket, on };
}

const LAN = { name: 'Wi-Fi', address: '192.168.0.10', netmask: '255.255.255.0' };
const TABLET = { address: '192.168.0.82', port: 41685, family: 'IPv4' };

async function answering(opts = {}) {
  const net = fakeNet(opts);
  const changes = [];
  let list = opts.interfaces || [LAN];
  const r = createResponder({
    interfaces: () => list, log: nullLog, createSocket: net.createSocket, probeMs: 5, refreshMs: 20,
    allowPublic: opts.allowPublic, onChange: (n) => changes.push(n),
  });
  r.start();
  // Until it answers (or, when it can't, a moment)
  for (let i = 0; i < 100 && !r.name(); i++) await sleep(opts.failMembership ? 1 : 10);
  return { r, net, changes, setInterfaces: (l) => { list = l; } };
}

test('after probing three times the name is answered, and shown', async () => {
  const { r, net, changes } = await answering();
  const s = net.on(LAN.address);
  assert.equal(s.port, PORT);
  assert.equal(s.opts.reuseAddr, true, 'shares 5353 with the system responder');
  assert.deepEqual(s.membership, [GROUP, LAN.address]);
  const probes = s.sent.filter((x) => !x.m.response);
  assert.equal(probes.length, 3);
  assert.deepEqual(probes[0], { m: { id: 0, response: false, questions: [{ name: 'libreshard.local', type: TYPE.A, unicast: true }], answers: [] }, port: PORT, address: GROUP });
  assert.equal(r.name(), 'libreshard.local');
  assert.deepEqual(changes, ['libreshard.local']);
  r.stop();
  assert.equal(r.name(), null);
  assert.ok(s.closed);
});

test("Android's one-shot query gets a unicast reply to its port with its id; others by multicast", async () => {
  const { r, net } = await answering();
  const s = net.on(LAN.address);
  s.sent.length = 0;
  s.emit('message', query('libreshard.local', { id: 6178 }), TABLET);
  assert.equal(s.sent.length, 1);
  assert.equal(s.sent[0].port, 41685);
  assert.equal(s.sent[0].address, '192.168.0.82');
  assert.equal(s.sent[0].m.id, 6178);
  assert.deepEqual(s.sent[0].m.answers, [{ name: 'libreshard.local', address: LAN.address }]);

  // Asked from 5353 (iPad, Mac, Linux): to the group; with the unicast bit: straight back
  s.emit('message', query('LIBRESHARD.local'), { ...TABLET, port: PORT });
  assert.deepEqual([s.sent[1].port, s.sent[1].address, s.sent[1].m.id], [PORT, GROUP, 0]);
  s.emit('message', query('libreshard.local', { unicast: true }), { ...TABLET, port: PORT });
  assert.deepEqual([s.sent[2].port, s.sent[2].address], [PORT, '192.168.0.82']);

  // IPv6: no address, said at once so the browser doesn't wait; by multicast, nothing
  s.emit('message', query('libreshard.local', { id: 7, type: TYPE.AAAA }), TABLET);
  assert.deepEqual([s.sent[3].m.id, s.sent[3].m.answers], [7, []]);
  s.emit('message', query('libreshard.local', { type: TYPE.AAAA }), { ...TABLET, port: PORT });
  assert.equal(s.sent.length, 4);
  r.stop();
});

test('other names, other networks, public addresses and garbage get no answer', async () => {
  const { r, net } = await answering();
  const s = net.on(LAN.address);
  s.sent.length = 0;
  s.emit('message', query('gabriel-pc.local', { id: 1 }), TABLET);
  s.emit('message', query('libreshard.local', { id: 1 }), { ...TABLET, address: '192.168.1.82' });
  s.emit('message', Buffer.from('garbage'), TABLET);
  s.emit('message', buildResponse({ name: 'libreshard.local', address: LAN.address }), TABLET); // our own echo
  assert.equal(s.sent.length, 0);
  assert.equal(r.name(), 'libreshard.local', 'our own answer is no conflict');
  r.stop();

  const pub = { name: 'Ethernet', address: '203.0.113.5', netmask: '255.255.255.0' };
  for (const allowPublic of [false, true]) {
    const p = await answering({ interfaces: [pub], allowPublic });
    const ps = p.net.on(pub.address);
    ps.sent.length = 0;
    ps.emit('message', query('libreshard.local', { id: 2 }), { address: '203.0.113.9', port: 5000 });
    assert.equal(ps.sent.length, allowPublic ? 1 : 0, `public networks ${allowPublic ? 'allowed' : 'refused'}`);
    p.r.stop();
  }
});

test('each network gets its own address', async () => {
  const eth = { name: 'Ethernet', address: '10.0.0.4', netmask: '255.0.0.0' };
  const { r, net } = await answering({ interfaces: [LAN, eth] });
  const e = net.on(eth.address);
  e.sent.length = 0;
  e.emit('message', query('libreshard.local', { id: 3 }), { address: '10.20.30.40', port: 5000 });
  assert.deepEqual(e.sent[0].m.answers, [{ name: 'libreshard.local', address: '10.0.0.4' }]);
  // A query from the Wi-Fi reaching the Ethernet socket too is left to the Wi-Fi one
  e.emit('message', query('libreshard.local', { id: 3 }), TABLET);
  assert.equal(e.sent.length, 1);
  r.stop();
});

test('another device with the name moves this PC to libreshard-2.local, then -3', async () => {
  const net = fakeNet();
  const changes = [];
  const r = createResponder({ interfaces: () => [LAN], log: nullLog, createSocket: net.createSocket, probeMs: 5, onChange: (n) => changes.push(n) });
  r.start();
  await sleep(8);
  const s = net.on(LAN.address);
  s.emit('message', buildResponse({ name: 'libreshard.local', address: '192.168.0.20' }), { address: '192.168.0.20', port: PORT });
  await until(() => r.name() === 'libreshard-2.local');
  assert.equal(r.name(), 'libreshard-2.local');
  assert.ok(s.sent.some((x) => !x.m.response && x.m.questions[0].name === 'libreshard-2.local'), 'probed the new name');

  // Found later, while answering
  s.emit('message', buildResponse({ name: 'libreshard-2.local', address: '192.168.0.30' }), { address: '192.168.0.30', port: PORT });
  assert.equal(r.name(), null, 'not shown while probing again');
  await until(() => r.name() === 'libreshard-3.local');
  assert.equal(r.name(), 'libreshard-3.local');
  assert.deepEqual(changes, ['libreshard-2.local', null, 'libreshard-3.local']);
  r.stop();
});

test('networks coming and going open and close sockets; with none, no name', async () => {
  const { r, net, changes, setInterfaces } = await answering();
  const first = net.on(LAN.address);
  setInterfaces([]);
  await until(() => first.closed);
  assert.ok(first.closed);
  assert.equal(r.name(), null);
  const moved = { ...LAN, address: '192.168.0.11' };
  setInterfaces([moved]);
  await until(() => r.name() !== null);
  assert.ok(net.on(moved.address));
  assert.equal(r.name(), 'libreshard.local');
  assert.deepEqual(changes, ['libreshard.local', null, 'libreshard.local']);
  r.stop();
});

test('without multicast on the network there is no name', async () => {
  const { r, net } = await answering({ failMembership: true });
  assert.equal(r.name(), null);
  assert.ok(net.sockets.every((s) => s.membership === null), 'tried again on each refresh, never joined');
  r.stop();
});
