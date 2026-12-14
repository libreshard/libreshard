// A fixed network name for this PC: answers mDNS queries for "libreshard.local" with the PC's address
// on each network, so a tablet can open http://libreshard.local:<port> even after the PC's IP changes.
//
// Windows already answers <pc-name>.local, but only by multicast. Android (12 and later) asks with
// one-shot queries, sent from another port than 5353, that need a unicast reply to that port with
// the same id (RFC 6762 §6.7), so it never resolves those names. This answers both kinds.
//
// Kept small on purpose: only A records for one name, no services and nothing else about the PC.
// A query is answered only on the network it came from (by subnet), and only from a private address
// unless public networks are allowed. Another device answering for the same name (a second PC with
// LibreShard) is a conflict: the name moves on to libreshard-2.local, -3…

const dgram = require('dgram');
const { isPrivateAddress } = require('./net');

const PORT = 5353;
const GROUP = '224.0.0.251';
const TTL = 60; // seconds tablets may cache the address: short, since it changes with the network
const BASE = 'libreshard';
const MAX_SUFFIX = 9; // libreshard.local, libreshard-2.local … libreshard-9.local
const PROBES = 3; // queries sent before using a name (RFC 6762 §8.1), PROBE_MS apart
const PROBE_MS = 250;
const REFRESH_MS = 30000; // how often the list of networks is checked for changes
const TYPE = { A: 1, AAAA: 28, ANY: 255 };
const MAX_QUESTIONS = 16;
const MAX_RECORDS = 64;

const nameFor = (n) => (n <= 1 ? BASE : `${BASE}-${n}`) + '.local';

/* ---------- Packets ---------- */

// Reads a name at `off`, following compression pointers. Returns { name, end } (end: where the
// record goes on), or null for anything malformed: out of bounds, too long, pointer loops.
function readName(buf, off) {
  const labels = [];
  let end = null;
  let length = 0;
  for (let jumps = 0; ;) {
    if (off >= buf.length) return null;
    const len = buf[off];
    if (len === 0) {
      if (end === null) end = off + 1;
      break;
    }
    if ((len & 0xc0) === 0xc0) {
      if (off + 1 >= buf.length || ++jumps > 16) return null;
      if (end === null) end = off + 2;
      off = ((len & 0x3f) << 8) | buf[off + 1];
      continue;
    }
    if (len & 0xc0) return null; // reserved label types
    if (off + 1 + len > buf.length) return null;
    length += len + 1;
    if (length > 255) return null;
    labels.push(buf.toString('latin1', off + 1, off + 1 + len));
    off += len + 1;
  }
  return { name: labels.join('.').toLowerCase(), end };
}

// The parts this module uses: id, whether it's a response, the questions, and the A records
// answered. Null for anything malformed.
function parseMessage(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  const id = buf.readUInt16BE(0);
  const response = (buf[2] & 0x80) !== 0;
  const qd = buf.readUInt16BE(4);
  const records = buf.readUInt16BE(6) + buf.readUInt16BE(8) + buf.readUInt16BE(10);
  if (qd > MAX_QUESTIONS || records > MAX_RECORDS) return null;
  let off = 12;
  const questions = [];
  for (let i = 0; i < qd; i++) {
    const n = readName(buf, off);
    if (!n || n.end + 4 > buf.length) return null;
    const type = buf.readUInt16BE(n.end);
    const klass = buf.readUInt16BE(n.end + 2);
    questions.push({ name: n.name, type, unicast: (klass & 0x8000) !== 0 });
    off = n.end + 4;
  }
  const answers = [];
  for (let i = 0; i < records; i++) {
    const n = readName(buf, off);
    if (!n || n.end + 10 > buf.length) return null;
    const type = buf.readUInt16BE(n.end);
    const size = buf.readUInt16BE(n.end + 8);
    const data = n.end + 10;
    if (data + size > buf.length) return null;
    if (type === TYPE.A && size === 4) answers.push({ name: n.name, address: [...buf.subarray(data, data + 4)].join('.') });
    off = data + size;
  }
  return { id, response, questions, answers };
}

function encodeName(name) {
  const parts = name.split('.').map((p) => {
    const b = Buffer.from(p, 'latin1');
    return Buffer.concat([Buffer.from([b.length]), b]);
  });
  return Buffer.concat([...parts, Buffer.from([0])]);
}

// A response with this name's A record. A one-shot reply keeps the query's id, repeats the question
// and leaves out cache-flush (RFC 6762 §6.7); without an address it says the name has no record of
// that type (the AAAA question). A multicast reply has id 0 and no question.
function buildResponse({ name, address, id = 0, oneShot = false, type = TYPE.A }) {
  const head = Buffer.alloc(12);
  head.writeUInt16BE(oneShot ? id : 0, 0);
  head.writeUInt16BE(0x8400, 2); // response, authoritative
  head.writeUInt16BE(oneShot ? 1 : 0, 4);
  head.writeUInt16BE(address ? 1 : 0, 6);
  const encoded = encodeName(name);
  const parts = [head];
  if (oneShot) parts.push(encoded, Buffer.from([type >> 8, type & 255, 0, 1]));
  if (address) {
    const rr = Buffer.alloc(14);
    rr.writeUInt16BE(TYPE.A, 0);
    rr.writeUInt16BE(oneShot ? 1 : 0x8001, 2); // IN, with cache-flush when multicast
    rr.writeUInt32BE(TTL, 4);
    rr.writeUInt16BE(4, 8);
    address.split('.').forEach((n, i) => { rr[10 + i] = Number(n); });
    parts.push(encoded, rr);
  }
  return Buffer.concat(parts);
}

function buildQuery(name) {
  const head = Buffer.alloc(12);
  head.writeUInt16BE(1, 4);
  return Buffer.concat([head, encodeName(name), Buffer.from([0, TYPE.A, 0x80, 1])]); // QU: answers come straight back
}

/* ---------- Networks ---------- */

const toInt = (ip) => ip.split('.').reduce((n, p) => ((n << 8) | Number(p)) >>> 0, 0);
const sameSubnet = (a, b, mask) => ((toInt(a) & toInt(mask)) >>> 0) === ((toInt(b) & toInt(mask)) >>> 0);

/* ---------- Responder ---------- */

// interfaces(): [{ name, address, netmask }] of the IPv4 networks to answer on (main.js lanInterfaces).
// allowPublic: answer queries from public addresses too (the "public networks" setting).
// onChange(name): the name in use changed (null: not answering on any network).
// createSocket: injectable for tests (dgram.createSocket).
function createResponder({ interfaces, allowPublic = false, log, onChange = () => {}, createSocket = dgram.createSocket, probeMs = PROBE_MS, refreshMs = REFRESH_MS }) {
  let suffix = 1;
  let state = 'stopped'; // 'probing' → 'answering'; 'stopped' after stop() or with no network
  let sockets = new Map(); // address → { iface, socket }
  let refreshTimer = null;
  let probeTimer = null;
  let current = null;
  const name = () => nameFor(suffix);
  const ours = () => new Set([...sockets.keys()]);
  const ready = () => [...sockets.values()].filter((e) => e.ready);
  const shown = () => (state === 'answering' && ready().length ? name() : null);

  function setCurrent(v) {
    if (v === current) return;
    current = v;
    onChange(v);
  }

  function open(iface) {
    const socket = createSocket({ type: 'udp4', reuseAddr: true });
    const entry = { iface, socket, ready: false };
    socket.on('error', (e) => {
      log.warn('mdns-socket-failed', { error: e });
      close(iface.address);
      setCurrent(shown());
    });
    socket.on('message', (msg, rinfo) => onMessage(entry, msg, rinfo));
    socket.bind(PORT, () => {
      try {
        socket.addMembership(GROUP, iface.address);
        socket.setMulticastInterface(iface.address);
        socket.setMulticastTTL(255);
      } catch {
        // A network without multicast (some VPNs): no name there
        close(iface.address);
        setCurrent(shown());
        return;
      }
      entry.ready = true;
      setCurrent(shown());
    });
    sockets.set(iface.address, entry);
  }

  function close(address) {
    const e = sockets.get(address);
    if (!e) return;
    sockets.delete(address);
    try { e.socket.close(); } catch {}
  }

  function send(socket, buf, port, address) {
    socket.send(buf, port, address, (e) => { if (e) log.warn('mdns-send-failed', { error: e }); });
  }

  // Another device has the name: probing again with the next one
  function conflict() {
    if (suffix >= MAX_SUFFIX) {
      log.warn('mdns-no-free-name');
      state = 'stopped';
      setCurrent(null);
      return;
    }
    suffix++;
    log.info('mdns-name-taken', { next: name() });
    probe();
  }

  function onMessage({ iface, socket, ready: isReady }, msg, rinfo) {
    if (!isReady) return;
    if (!sameSubnet(rinfo.address, iface.address, iface.netmask)) return;
    if (!allowPublic && !isPrivateAddress(rinfo.address)) return;
    const m = parseMessage(msg);
    if (!m) return;
    const me = name();
    if (m.response) {
      if (state !== 'stopped' && m.answers.some((a) => a.name === me && !ours().has(a.address))) conflict();
      return;
    }
    if (state !== 'answering') return;
    const oneShot = rinfo.port !== PORT;
    for (const q of m.questions) {
      if (q.name !== me) continue;
      if (q.type === TYPE.A || q.type === TYPE.ANY) {
        const reply = buildResponse({ name: me, address: iface.address, id: m.id, oneShot, type: q.type });
        if (oneShot || q.unicast) send(socket, reply, rinfo.port, rinfo.address);
        else send(socket, reply, PORT, GROUP);
      } else if (q.type === TYPE.AAAA && oneShot) {
        // No IPv6 address: say so now, or the browser waits for it before using the IPv4 one
        send(socket, buildResponse({ name: me, id: m.id, oneShot, type: q.type }), rinfo.port, rinfo.address);
      }
    }
  }

  // Asks for the name a few times; with no other answer by then, it's ours. The first question
  // waits a moment (RFC 6762 §8.1), which also lets the sockets finish opening.
  function probe() {
    clearTimeout(probeTimer);
    state = 'probing';
    setCurrent(null);
    const asked = name();
    let sent = 0;
    const step = () => {
      if (state !== 'probing' || name() !== asked) return;
      if (sent < PROBES) {
        // Only a question that went out counts: with no network ready yet, it waits for one
        const out = ready();
        if (out.length) sent++;
        for (const { socket } of out) send(socket, buildQuery(asked), PORT, GROUP);
        probeTimer = setTimeout(step, probeMs);
        return;
      }
      state = 'answering';
      log.info('mdns-answering', { name: asked });
      setCurrent(shown());
    };
    probeTimer = setTimeout(step, probeMs);
  }

  // Opens and closes sockets as networks come and go
  function refresh() {
    let list;
    try { list = interfaces().filter((i) => i.netmask); } catch (e) { list = []; }
    const wanted = new Map(list.map((i) => [i.address, i]));
    for (const address of [...sockets.keys()]) {
      const e = sockets.get(address);
      const w = wanted.get(address);
      if (!w || w.netmask !== e.iface.netmask) close(address);
    }
    for (const [address, iface] of wanted) if (!sockets.has(address)) open(iface);
    setCurrent(shown());
  }

  function start() {
    if (refreshTimer) return;
    refresh();
    refreshTimer = setInterval(refresh, refreshMs);
    refreshTimer.unref?.();
    probe();
  }

  function stop() {
    clearInterval(refreshTimer);
    clearTimeout(probeTimer);
    refreshTimer = null;
    state = 'stopped';
    for (const address of [...sockets.keys()]) close(address);
    setCurrent(null);
  }

  return { start, stop, name: () => current };
}

module.exports = { createResponder, parseMessage, buildResponse, buildQuery, readName, nameFor, sameSubnet, PORT, GROUP, TYPE };
