// MIDI output (0.8.2): an action bound to { "midi": { type, channel, number, value? } } sends a
// note, a control change (CC) or a program change; a value action sends a CC with the tablet's value
// on 0–127. Checked in the spike (plan §10, 2026-12-22):
// - Windows: WinMM through koffi, to a port that already exists (a Windows MIDI Services loopback
//   made in MIDI Settings, loopMIDI, or a device), picked by name in the PC's settings. WinMM can't
//   create ports. Its first call may start the midisrv service and take ~10 s, so every WinMM call
//   runs off the main thread (koffi's .async) and the port list is only read when asked for.
// - Linux: the ALSA sequencer through libasound, which creates LibreShard's own port, "LibreShard",
//   for the DAW to connect to. Without /dev/snd/seq (a container) there's no MIDI.
// Messages go out one at a time, in order, so a note's off never passes its on.
// play(binding, phase) / set(binding, level) → { ok: true } or { ok: false, reason: 'no-port' |
// 'unavailable' | 'failed' }.

// How long a tapped note sounds before its note off
const NOTE_MS = 100;
const STATUS = { off: 0x80, on: 0x90, cc: 0xb0, program: 0xc0 };

const ch = (b) => (b.channel - 1) & 0x0f;
const byte = (n) => Math.max(0, Math.min(127, Math.round(n)));

// The messages for a trigger, as [status, data1, data2?]. phase: 'press' (a tap), 'down' or 'up'
// (held: a note sounds while held; a CC or program change goes once, on 'down')
function triggerMessages(b, phase) {
  const m = b.midi;
  if (m.type === 'note') {
    const on = [STATUS.on | ch(m), byte(m.number), byte(m.value ?? 127)];
    const off = [STATUS.off | ch(m), byte(m.number), 0];
    return phase === 'down' ? [on] : phase === 'up' ? [off] : [on, off];
  }
  if (phase === 'up') return [];
  if (m.type === 'cc') return [[STATUS.cc | ch(m), byte(m.number), byte(m.value ?? 127)]];
  return [[STATUS.program | ch(m), byte(m.number)]];
}

// A value action's CC with a level already on 0–127
const valueMessage = (b, level) => [STATUS.cc | ch(b.midi), byte(b.midi.number), byte(level)];

// - driver: { ports() → [{ name }], open(name?) → port, send(port, bytes), close(port) }, async;
//   choosesPort: whether the user picks a port (Windows) or LibreShard has its own (Linux).
// - portName(): the port picked in the settings ('' for none).
function createMidi({ driver, portName = () => '', log = null, noteMs = NOTE_MS } = {}) {
  let open = null; // { name, port }
  let chain = Promise.resolve();
  // One at a time, in order
  const serial = (fn) => {
    const run = chain.then(fn, fn);
    chain = run.catch(() => {});
    return run;
  };

  // The open port, opened if needed; null when there's none to send to. ALSA's first port is 0
  async function port() {
    const name = driver.choosesPort ? portName() : '';
    if (driver.choosesPort && !name) return null;
    if (open && open.name === name) return open.port;
    if (open) { await driver.close(open.port).catch(() => {}); open = null; }
    if (driver.choosesPort && !(await driver.ports()).some((p) => p.name === name)) return null;
    open = { name, port: await driver.open(name) };
    return open.port;
  }

  async function sendAll(messages) {
    if (!driver) return { ok: false, reason: 'unavailable' };
    if (!messages.length) return { ok: true };
    return serial(async () => {
      let p;
      try { p = await port(); } catch (e) {
        log?.warn?.('midi-open-failed', { error: e });
        return { ok: false, reason: e && e.unavailable ? 'unavailable' : 'failed' };
      }
      if (p === null) return { ok: false, reason: 'no-port' };
      try {
        for (const m of messages) await driver.send(p, m);
        return { ok: true };
      } catch (e) {
        // A port that went away (unplugged, the loopback removed) is opened again next time
        log?.warn?.('midi-send-failed', { error: e });
        const was = open;
        open = null;
        if (was) await driver.close(was.port).catch(() => {});
        return { ok: false, reason: 'failed' };
      }
    });
  }

  return {
    choosesPort: !!(driver && driver.choosesPort),
    // The ports to pick from (Windows), [{ name }]; [] where there's none to pick
    async ports() {
      if (!driver || !driver.choosesPort) return [];
      try { return await driver.ports(); } catch (e) { log?.warn?.('midi-list-failed', { error: e }); return []; }
    },
    // Makes LibreShard's own port appear (Linux), so a DAW can connect to it before the first message
    async prepare() {
      if (!driver || driver.choosesPort) return { ok: !!driver };
      return serial(async () => {
        try { await port(); return { ok: true }; } catch { return { ok: false, reason: 'unavailable' }; }
      });
    },
    async play(b, phase = 'press') {
      const messages = triggerMessages(b, phase);
      if (phase === 'press' && b.midi.type === 'note') {
        const r = await sendAll(messages.slice(0, 1));
        if (r.ok) setTimeout(() => sendAll(messages.slice(1)), noteMs);
        return r;
      }
      return sendAll(messages);
    },
    set(b, level) { return sendAll([valueMessage(b, level)]); },
    async close() {
      await chain;
      if (open) { await driver.close(open.port).catch(() => {}); open = null; }
    },
  };
}

/* ---------- Windows: WinMM ---------- */

const CAPS = 84; // MIDIOUTCAPSW: wMid, wPid, vDriverVersion, szPname[32] (WCHAR), wTechnology, wVoices, wNotes, wChannelMask, dwSupport

function winmmDriver() {
  const koffi = require('koffi');
  const winmm = koffi.load('winmm.dll');
  const fns = {
    count: winmm.func('uint32_t __stdcall midiOutGetNumDevs()'),
    caps: winmm.func('uint32_t __stdcall midiOutGetDevCapsW(uintptr_t, void *, uint32_t)'),
    open: winmm.func('uint32_t __stdcall midiOutOpen(void *, uint32_t, uintptr_t, uintptr_t, uint32_t)'),
    short: winmm.func('uint32_t __stdcall midiOutShortMsg(uintptr_t, uint32_t)'),
    close: winmm.func('uint32_t __stdcall midiOutClose(uintptr_t)'),
  };
  const call = (fn, ...args) => new Promise((resolve, reject) => fn.async(...args, (e, r) => (e ? reject(e) : resolve(r))));
  const fail = (r, where) => { if (r !== 0) throw new Error(`WinMM ${r} at ${where}`); };

  async function ports() {
    const n = await call(fns.count);
    const out = [];
    for (let i = 0; i < n; i++) {
      const buf = Buffer.alloc(CAPS);
      if (await call(fns.caps, i, buf, CAPS) !== 0) continue;
      const name = buf.toString('utf16le', 8, 72).replace(/\0.*$/s, '');
      if (name) out.push({ name, index: i });
    }
    return out;
  }

  return {
    choosesPort: true,
    ports: async () => (await ports()).map(({ name }) => ({ name })),
    async open(name) {
      const p = (await ports()).find((x) => x.name === name);
      if (!p) throw new Error('No such port');
      const h = Buffer.alloc(8);
      fail(await call(fns.open, h, p.index, 0, 0, 0), 'open');
      return h.readBigUInt64LE(0);
    },
    // Short messages are status | data1 << 8 | data2 << 16
    async send(h, [s, d1 = 0, d2 = 0]) { fail(await call(fns.short, h, (s | (d1 << 8) | (d2 << 16)) >>> 0), 'send'); },
    async close(h) { await call(fns.close, h); },
  };
}

/* ---------- Linux: the ALSA sequencer ---------- */

const SND_SEQ_OPEN_OUTPUT = 1;
const CAP_READ = 1 << 0;
const CAP_SUBS_READ = 1 << 5;
const TYPE_MIDI_GENERIC = 1 << 1;
const TYPE_APPLICATION = 1 << 20;
const EV = { on: 6, off: 7, cc: 10, program: 11 };
const QUEUE_DIRECT = 253;
const ADDRESS_SUBSCRIBERS = 254;
const ADDRESS_UNKNOWN = 253;

// A short message as a 28-byte snd_seq_event_t: type, flags, tag, queue, time (8), source
// { client, port }, dest { client, port }, data (12)
function alsaEvent(port, [s, d1 = 0, d2 = 0]) {
  const e = Buffer.alloc(28);
  const kind = s & 0xf0;
  e[0] = kind === STATUS.on ? EV.on : kind === STATUS.off ? EV.off : kind === STATUS.cc ? EV.cc : EV.program;
  e[3] = QUEUE_DIRECT;
  e[13] = port; // the source's client is filled in by ALSA
  e[14] = ADDRESS_SUBSCRIBERS;
  e[15] = ADDRESS_UNKNOWN;
  e[16] = s & 0x0f; // channel
  if (kind === STATUS.on || kind === STATUS.off) { e[17] = d1; e[18] = d2; } else if (kind === STATUS.cc) { e.writeUInt32LE(d1, 20); e.writeInt32LE(d2, 24); } else e.writeInt32LE(d1, 24);
  return e;
}

function alsaDriver() {
  let lib = null;
  let seq = null;
  function load() {
    if (lib) return lib;
    const koffi = require('koffi');
    let asound;
    try { asound = koffi.load('libasound.so.2'); } catch (e) { throw Object.assign(new Error('No libasound'), { unavailable: true }); }
    lib = {
      open: asound.func('int snd_seq_open(_Out_ void **, const char *, int, int)'),
      name: asound.func('int snd_seq_set_client_name(void *, const char *)'),
      port: asound.func('int snd_seq_create_simple_port(void *, const char *, unsigned int, unsigned int)'),
      send: asound.func('int snd_seq_event_output_direct(void *, void *)'),
      close: asound.func('int snd_seq_close(void *)'),
      error: asound.func('const char *snd_strerror(int)'),
    };
    return lib;
  }
  const check = (r, where) => { if (r < 0) throw new Error(`ALSA ${where}: ${lib.error(r)}`); return r; };
  return {
    choosesPort: false,
    async ports() { return []; },
    async open() {
      const l = load();
      if (!seq) {
        const s = [null];
        // No sequencer device (a container): nothing to send through
        if (l.open(s, 'default', SND_SEQ_OPEN_OUTPUT, 0) < 0) throw Object.assign(new Error('No ALSA sequencer'), { unavailable: true });
        seq = s[0];
        check(l.name(seq, 'LibreShard'), 'name');
      }
      return check(l.port(seq, 'LibreShard', CAP_READ | CAP_SUBS_READ, TYPE_MIDI_GENERIC | TYPE_APPLICATION), 'port');
    },
    async send(port, m) { check(lib.send(seq, alsaEvent(port, m)), 'send'); },
    async close() {
      if (seq) { lib.close(seq); seq = null; }
    },
  };
}

// The MIDI output for this system (null driver elsewhere: every send is 'unavailable')
function createSystemMidi({ platform = process.platform, portName, log } = {}) {
  let driver = null;
  try {
    if (platform === 'win32') driver = winmmDriver();
    else if (platform === 'linux') driver = alsaDriver();
  } catch (e) { log?.warn?.('midi-unavailable', { error: e }); }
  return createMidi({ driver, portName, log });
}

module.exports = { createMidi, createSystemMidi, triggerMessages, valueMessage, alsaEvent, NOTE_MS };
