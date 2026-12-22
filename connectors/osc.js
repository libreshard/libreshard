// OSC 1.0 (Open Sound Control) for connectors' UDP sockets (0.8.1): audio mixers, Bitfocus
// Companion, TouchOSC, video gear. A connector that opens a socket with { osc: true } sends and
// receives packets as objects; LibreShard encodes and decodes them here, in the main process, so
// the bytes are checked on the way out and a malformed packet coming in never reaches the page.
//
//   message: { address: '/ch/01/mix/fader', args: [0.75] }
//   bundle:  { bundle: true, time: [seconds, fraction], packets: [message or bundle, ...] }
//
// Arguments: a whole number is sent as int32 ("i"), any other number as float32 ("f"), text as a
// string ("s"), a Uint8Array as a blob ("b"), true/false as T/F, null as N. { type, value } picks
// the type: "i", "f", "d" (float64), "s", "b", "T", "F", "N" or "I" (infinitum). Decoded messages
// give the values in `args` and their tags in `types` ("ifs"); a bundle's `time` is its NTP time
// tag as [seconds, fraction] ([0, 1] means "now").
const LIMITS = { bytes: 65507, address: 256, args: 128, depth: 4, string: 8192 };
const NOW = [0, 1];

class OscError extends Error {
  constructor(message) {
    super(message);
    this.code = 'badOsc';
  }
}

const pad4 = (n) => (n + 3) & ~3;

function oscString(text) {
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.includes(0)) throw new OscError('OSC text cannot contain a null character');
  const out = Buffer.alloc(pad4(bytes.length + 1));
  bytes.copy(out);
  return out;
}

function oscBlob(bytes) {
  const out = Buffer.alloc(4 + pad4(bytes.length));
  out.writeUInt32BE(bytes.length, 0);
  Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).copy(out, 4);
  return out;
}

const isBytes = (v) => v instanceof Uint8Array;

// One argument as [tag, bytes]
function encodeArg(arg) {
  const typed = arg !== null && typeof arg === 'object' && !isBytes(arg);
  const type = typed ? arg.type : arg === null ? 'N' : typeof arg === 'boolean' ? (arg ? 'T' : 'F')
    : typeof arg === 'string' ? 's' : isBytes(arg) ? 'b' : typeof arg === 'number' ? (Number.isInteger(arg) && arg >= -(2 ** 31) && arg < 2 ** 31 ? 'i' : 'f') : null;
  const value = typed ? arg.value : arg;
  const num = () => {
    if (typeof value !== 'number' || Number.isNaN(value)) throw new OscError(`An OSC "${type}" argument must be a number`);
    return value;
  };
  switch (type) {
    case 'i': {
      const n = num();
      if (!Number.isInteger(n) || n < -(2 ** 31) || n >= 2 ** 31) throw new OscError('An OSC "i" argument must be a whole number that fits in 32 bits');
      const b = Buffer.alloc(4);
      b.writeInt32BE(n);
      return ['i', b];
    }
    case 'f': { const b = Buffer.alloc(4); b.writeFloatBE(num()); return ['f', b]; }
    case 'd': { const b = Buffer.alloc(8); b.writeDoubleBE(num()); return ['d', b]; }
    case 's':
      if (typeof value !== 'string' || value.length > LIMITS.string) throw new OscError(`An OSC "s" argument must be text of up to ${LIMITS.string} characters`);
      return ['s', oscString(value)];
    case 'b':
      if (!isBytes(value)) throw new OscError('An OSC "b" argument must be a Uint8Array');
      return ['b', oscBlob(value)];
    case 'T': case 'F': case 'N': case 'I': return [type, Buffer.alloc(0)];
    default: throw new OscError('Unsupported OSC argument: use a number, text, a Uint8Array, true, false, null or { type, value }');
  }
}

function encodeMessage(p) {
  if (typeof p.address !== 'string' || !p.address.startsWith('/') || p.address.length > LIMITS.address) {
    throw new OscError(`An OSC address must be text starting with "/", up to ${LIMITS.address} characters`);
  }
  const args = p.args === undefined ? [] : p.args;
  if (!Array.isArray(args) || args.length > LIMITS.args) throw new OscError(`"args" must be a list of up to ${LIMITS.args}`);
  const encoded = args.map(encodeArg);
  return Buffer.concat([oscString(p.address), oscString(',' + encoded.map((e) => e[0]).join('')), ...encoded.map((e) => e[1])]);
}

function encodeTime(time) {
  const t = time === undefined ? NOW : time;
  if (!Array.isArray(t) || t.length !== 2 || !t.every((x) => Number.isInteger(x) && x >= 0 && x < 2 ** 32)) {
    throw new OscError('A bundle\'s "time" must be [seconds, fraction], two whole numbers below 2^32');
  }
  const b = Buffer.alloc(8);
  b.writeUInt32BE(t[0], 0);
  b.writeUInt32BE(t[1], 4);
  return b;
}

function encodePacket(p, depth) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) throw new OscError('An OSC packet must be an object: { address, args } or { bundle: true, packets }');
  if (p.bundle !== true) return encodeMessage(p);
  if (depth >= LIMITS.depth) throw new OscError(`OSC bundles can be nested at most ${LIMITS.depth} deep`);
  if (!Array.isArray(p.packets)) throw new OscError('A bundle needs "packets", a list');
  const parts = [oscString('#bundle'), encodeTime(p.time)];
  for (const inner of p.packets) {
    const bytes = encodePacket(inner, depth + 1);
    const size = Buffer.alloc(4);
    size.writeUInt32BE(bytes.length);
    parts.push(size, bytes);
  }
  return Buffer.concat(parts);
}

// A packet as bytes, or an OscError
function encode(packet) {
  const out = encodePacket(packet, 0);
  if (out.length > LIMITS.bytes) throw new OscError(`An OSC packet can be up to ${LIMITS.bytes} bytes`);
  return out;
}

/* ---------- Decoding ---------- */

function readString(buf, at) {
  const end = buf.indexOf(0, at);
  if (end < 0) throw new OscError('OSC text without its end');
  const next = pad4(end + 1);
  if (next > buf.length) throw new OscError('OSC text runs past the end');
  return [buf.toString('utf8', at, end), next];
}

function need(buf, at, n) {
  if (at + n > buf.length) throw new OscError('OSC packet cut short');
}

function decodeMessage(buf) {
  const [address, afterAddress] = readString(buf, 0);
  if (!address.startsWith('/')) throw new OscError('Not an OSC message');
  // A message without a type tag string is old OSC: no arguments
  if (afterAddress >= buf.length) return { address, args: [], types: '' };
  const [tags, start] = readString(buf, afterAddress);
  if (!tags.startsWith(',')) throw new OscError('OSC type tags must start with ","');
  const types = tags.slice(1);
  if (types.length > LIMITS.args) throw new OscError('Too many OSC arguments');
  const args = [];
  let at = start;
  for (const tag of types) {
    switch (tag) {
      case 'i': need(buf, at, 4); args.push(buf.readInt32BE(at)); at += 4; break;
      case 'f': need(buf, at, 4); args.push(buf.readFloatBE(at)); at += 4; break;
      case 'd': need(buf, at, 8); args.push(buf.readDoubleBE(at)); at += 8; break;
      case 's': { const [text, next] = readString(buf, at); args.push(text); at = next; break; }
      case 'b': {
        need(buf, at, 4);
        const n = buf.readUInt32BE(at);
        need(buf, at + 4, n);
        args.push(new Uint8Array(buf.subarray(at + 4, at + 4 + n)));
        at += 4 + pad4(n);
        break;
      }
      case 'T': args.push(true); break;
      case 'F': args.push(false); break;
      case 'N': args.push(null); break;
      case 'I': args.push(Infinity); break;
      default: throw new OscError(`Unsupported OSC type "${tag}"`);
    }
  }
  return { address, args, types };
}

function decodePacket(buf, depth) {
  if (buf.length % 4 !== 0) throw new OscError('An OSC packet\'s size must be a multiple of 4');
  if (buf.length >= 16 && buf.toString('latin1', 0, 8) === '#bundle\0') {
    if (depth >= LIMITS.depth) throw new OscError('OSC bundles nested too deep');
    const time = [buf.readUInt32BE(8), buf.readUInt32BE(12)];
    const packets = [];
    let at = 16;
    while (at < buf.length) {
      need(buf, at, 4);
      const n = buf.readUInt32BE(at);
      need(buf, at + 4, n);
      packets.push(decodePacket(buf.subarray(at + 4, at + 4 + n), depth + 1));
      at += 4 + n;
    }
    return { bundle: true, time, packets };
  }
  return decodeMessage(buf);
}

// Bytes as a packet, or an OscError
function decode(bytes) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  if (!buf.length || buf.length > LIMITS.bytes) throw new OscError('Not an OSC packet');
  return decodePacket(buf, 0);
}

module.exports = { encode, decode, OscError, LIMITS };
