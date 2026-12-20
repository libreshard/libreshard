// "Sound" actions on the PC: the library of sounds (sounds.js) and the hidden player window's host
// (sound-host.js), here with a fake window
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { SoundLibrary, soundFormat, soundId, checkFile, LIMITS } = require('../sounds');
const { createSoundHost } = require('../sound-host');

// A small valid-looking WAV: the header and `n` bytes of silence (the player decodes it; here only the
// first bytes matter)
function wav(n = 100, fill = 128) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0, 'latin1');
  h.writeUInt32LE(36 + n, 4);
  h.write('WAVE', 8, 'latin1');
  return Buffer.concat([h, Buffer.alloc(n, fill)]);
}

function lib(limits) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'libreshard-sounds-'));
  return { dir, make: () => new SoundLibrary({ dir, limits }), cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('a sound is recognized by its first bytes, never by its name', () => {
  assert.equal(soundFormat(wav()), 'wav');
  assert.equal(soundFormat(Buffer.concat([Buffer.from('OggS'), Buffer.alloc(20)])), 'ogg');
  assert.equal(soundFormat(Buffer.concat([Buffer.from('ID3'), Buffer.alloc(20)])), 'mp3');
  assert.equal(soundFormat(Buffer.from([0xff, 0xfb, 0x90, 0x64, 0, 0, 0, 0, 0, 0, 0, 0])), 'mp3', 'an MPEG frame');
  assert.equal(soundFormat(Buffer.from([0xff, 0xf1, 0x50, 0x80, 0, 0, 0, 0, 0, 0, 0, 0])), null, 'AAC in ADTS is not mp3');
  assert.equal(soundFormat(Buffer.from('this is plain text, not audio')), null);
  assert.equal(soundFormat(Buffer.from('RIFF')), null, 'too short');
  assert.deepEqual(checkFile(Buffer.alloc(0)), { ok: false, reason: 'format' });
  assert.deepEqual(checkFile(wav(200), { ...LIMITS, fileBytes: 100 }), { ok: false, reason: 'too-big' });
});

test('adding copies the file in, named by its hash; the same file again is the same sound', () => {
  const t = lib();
  try {
    const s = t.make();
    let changes = 0;
    s.on('change', () => changes++);
    const buf = wav(100);
    const r = s.add(buf, { name: '  Air\u0007horn  ', duration: 1.234 });
    assert.equal(r.ok, true);
    assert.equal(r.sound.id, soundId(buf));
    assert.match(r.sound.id, /^[0-9a-f]{16}$/);
    assert.deepEqual(r.sound, { id: soundId(buf), name: 'Airhorn', ext: 'wav', bytes: buf.length, duration: 1.23, volume: 1 });
    assert.ok(fs.readFileSync(path.join(t.dir, r.sound.id + '.wav')).equals(buf));
    assert.deepEqual(s.add(buf, { name: 'Other', duration: 1 }), { ok: true, sound: r.sound, existed: true });
    assert.equal(changes, 1);
    assert.deepEqual(t.make().list(), [r.sound], 'kept in sounds.json');
  } finally { t.cleanup(); }
});

test('the limits: file size, length, the whole library, and what the player could not decode', () => {
  const t = lib({ fileBytes: 300, seconds: 30, totalBytes: 500 });
  try {
    const s = t.make();
    assert.deepEqual(s.add(wav(400), { name: 'big', duration: 1 }), { ok: false, reason: 'too-big' });
    assert.deepEqual(s.add(wav(100, 1), { name: 'long', duration: 30.5 }), { ok: false, reason: 'too-long' });
    assert.deepEqual(s.add(wav(100, 2), { name: 'bad', duration: undefined }), { ok: false, reason: 'format' });
    assert.deepEqual(s.add(Buffer.from('not a sound, just some text here'), { name: 'txt', duration: 1 }), { ok: false, reason: 'format' });
    assert.equal(s.add(wav(200, 3), { name: 'a', duration: 1 }).ok, true);
    assert.equal(s.add(wav(200, 4), { name: 'b', duration: 1 }).ok, true);
    assert.deepEqual(s.add(wav(200, 5), { name: 'c', duration: 1 }), { ok: false, reason: 'full' });
    assert.equal(s.totalBytes(), 488);
    assert.deepEqual(fs.readdirSync(t.dir).filter((f) => f.endsWith('.wav')).length, 2, 'nothing refused was written');
  } finally { t.cleanup(); }
});

test('volume and removing; the index trusts nothing it reads back', () => {
  const t = lib();
  try {
    const s = t.make();
    const a = s.add(wav(100, 1), { name: 'b-sound', duration: 1 }).sound;
    const b = s.add(wav(100, 2), { name: 'a-sound', duration: 2 }).sound;
    assert.deepEqual(s.list().map((x) => x.name), ['a-sound', 'b-sound'], 'sorted by name');
    assert.equal(s.setVolume(a.id, 0.333), true);
    assert.equal(s.get(a.id).volume, 0.33);
    s.setVolume(a.id, 7);
    assert.equal(s.get(a.id).volume, 1);
    assert.equal(s.setVolume('0123456789abcdef', 0.5), false);
    assert.equal(s.remove(b.id), true);
    assert.equal(fs.existsSync(path.join(t.dir, b.id + '.wav')), false);
    assert.equal(s.remove(b.id), false);

    // A hand-edited index: bad entries, a missing file, a file of another size
    const index = JSON.parse(fs.readFileSync(path.join(t.dir, 'sounds.json'), 'utf8'));
    index.sounds.push({ id: '../../evil', name: 'x', ext: 'wav', bytes: 1, duration: 1 });
    index.sounds.push({ id: 'aaaaaaaaaaaaaaaa', name: 'gone', ext: 'wav', bytes: 144, duration: 1 });
    index.sounds.push({ id: a.id, name: 'dup', ext: 'wav', bytes: a.bytes, duration: 1 });
    index.sounds.push({ id: 'bbbbbbbbbbbbbbbb', name: 'exe', ext: 'exe', bytes: 144, duration: 1 });
    fs.writeFileSync(path.join(t.dir, 'sounds.json'), JSON.stringify(index));
    assert.deepEqual(t.make().list().map((x) => x.id), [a.id]);
    fs.appendFileSync(path.join(t.dir, a.id + '.wav'), 'x');
    assert.deepEqual(t.make().list(), [], 'a file that changed size is dropped');
    fs.writeFileSync(path.join(t.dir, 'sounds.json'), '{ not json');
    assert.deepEqual(t.make().list(), []);
  } finally { t.cleanup(); }
});

/* ---------- The player window's host ---------- */

// A fake window: records what it's sent and answers like sound.js would
function fakeWindow({ answer = (m) => ({ ok: true }), opened = [] } = {}) {
  const sent = [];
  const windows = [];
  const open = ({ onMessage, onGone }) => {
    const w = {
      onGone,
      closed: false,
      send: (m) => { sent.push(m); const r = answer(m); if (r && m.req) setImmediate(() => onMessage({ ...r, req: m.req })); },
      close: () => { w.closed = true; },
    };
    windows.push(w);
    opened.push(w);
    return w;
  };
  return { open, sent, windows };
}

function fakeLibrary(entries) {
  const map = new Map(entries.map((e) => [e.id, e]));
  return { get: (id) => map.get(id) || null, read: (id) => Buffer.from('bytes of ' + id), remove: (id) => map.delete(id) };
}
const A = { id: 'aaaaaaaaaaaaaaaa', volume: 0.5 };

test('a sound is sent to the window once, then only played; one that is gone never opens it', async () => {
  const f = fakeWindow();
  const host = createSoundHost({ open: f.open, library: fakeLibrary([A]) });
  assert.deepEqual(await host.play('0000000000000000'), { ok: false, reason: 'missing' });
  assert.equal(f.windows.length, 0);
  assert.deepEqual(await host.play(A.id), { ok: true });
  assert.deepEqual(await host.play(A.id), { ok: true });
  assert.deepEqual(f.sent.map((m) => [m.type, m.id, m.volume]), [['load', A.id, undefined], ['play', A.id, 0.5], ['play', A.id, 0.5]]);
  assert.ok(Buffer.isBuffer(f.sent[0].data));
  host.stopAll();
  host.forget(A.id);
  assert.deepEqual(f.sent.slice(3).map((m) => m.type), ['stop-all', 'forget']);
  host.close();
  assert.equal(f.windows[0].closed, true);
  host.stopAll();
  assert.equal(f.sent.length, 5, 'nothing is sent with no window');
});

test('a window that went away is opened again and gets the sound again; the chosen output goes first', async () => {
  const f = fakeWindow();
  let sink = 'device-1';
  const host = createSoundHost({ open: f.open, library: fakeLibrary([A]), sink: () => sink });
  await host.play(A.id);
  assert.deepEqual(f.sent.map((m) => m.type), ['sink', 'load', 'play']);
  assert.equal(f.sent[0].sinkId, 'device-1');
  f.windows[0].onGone();
  sink = '';
  await host.play(A.id);
  assert.equal(f.windows.length, 2);
  assert.deepEqual(f.sent.slice(3).map((m) => m.type), ['load', 'play'], 'the default output needs no message');
  assert.deepEqual(await host.setSink('device-2'), { ok: true });
  assert.equal(f.sent.at(-1).sinkId, 'device-2');
});

test('no answer, or a failed one, is a failure; decoding gives the length', async () => {
  const silent = fakeWindow({ answer: () => null });
  const host = createSoundHost({ open: silent.open, library: fakeLibrary([A]), timeoutMs: 30 });
  assert.deepEqual(await host.play(A.id), { ok: false, reason: 'failed' });
  assert.deepEqual(await host.decode(Buffer.from('x')), { ok: false });
  assert.deepEqual(await host.outputs(), []);

  const f = fakeWindow({ answer: (m) => (m.type === 'decode' ? { ok: true, duration: 2.5 } : m.type === 'outputs' ? { ok: true, outputs: [{ id: 'x', label: 'Speakers' }] } : m.type === 'play' ? { ok: false, reason: 'missing' } : { ok: true }) });
  const host2 = createSoundHost({ open: f.open, library: fakeLibrary([A]) });
  assert.deepEqual(await host2.decode(Buffer.from('x')), { ok: true, duration: 2.5 });
  assert.deepEqual(await host2.outputs(), [{ id: 'x', label: 'Speakers' }]);
  assert.deepEqual(await host2.play(A.id), { ok: false, reason: 'missing' }, 'the window lost it');

  // A request waiting when the window goes away is answered at once
  const hang = fakeWindow({ answer: () => null });
  const host3 = createSoundHost({ open: hang.open, library: fakeLibrary([A]), timeoutMs: 60000 });
  const p = host3.play(A.id);
  hang.windows[0].onGone();
  assert.deepEqual(await p, { ok: false, reason: 'failed' });
});

/* ---------- The player page (desktop/sound.js) ---------- */

const { createPlayer, MAX_PLAYING } = require('../desktop/sound');

// An AudioContext that decodes anything and records which sources play and stop
function fakeContext() {
  const log = [];
  const node = () => ({ connect: (n) => n, gain: { value: 1 } });
  let n = 0;
  return {
    log,
    state: 'running',
    destination: {},
    decodeAudioData: async (ab) => ({ duration: ab.byteLength / 10 }),
    createGain: node,
    createBufferSource: () => {
      const src = { ...node(), name: 'src' + (++n) };
      src.start = () => log.push(['start', src.name]);
      src.stop = () => { log.push(['stop', src.name]); };
      return src;
    },
    setSinkId: async (id) => { if (id === 'gone') throw new Error('NotFoundError'); log.push(['sink', id]); },
  };
}
const bytes = (n) => new Uint8Array(n);

test(`the player: at most ${MAX_PLAYING} sounds at once, a sound tapped again starts over, a pause stops them all`, async () => {
  const ctx = fakeContext();
  const p = createPlayer(ctx);
  assert.deepEqual(await p.handle({ type: 'decode', data: bytes(25) }), { ok: true, duration: 2.5 });
  assert.deepEqual(await p.handle({ type: 'play', id: 'x', volume: 1 }), { ok: false, reason: 'missing' }, 'not loaded');
  for (const id of ['a', 'b', 'c', 'd', 'e']) assert.deepEqual(await p.handle({ type: 'load', id, data: bytes(10) }), { ok: true });
  for (const id of ['a', 'b', 'c', 'd']) await p.handle({ type: 'play', id, volume: 0.5 });
  assert.deepEqual(p.playing(), ['a', 'b', 'c', 'd']);
  await p.handle({ type: 'play', id: 'b', volume: 0.5 });
  assert.deepEqual(p.playing(), ['a', 'c', 'd', 'b'], 'b starts over');
  await p.handle({ type: 'play', id: 'e', volume: 0.5 });
  assert.deepEqual(p.playing(), ['c', 'd', 'b', 'e'], 'the oldest made room');
  await p.handle({ type: 'forget', id: 'd' });
  assert.deepEqual(p.playing(), ['c', 'b', 'e']);
  assert.deepEqual(await p.handle({ type: 'play', id: 'd', volume: 1 }), { ok: false, reason: 'missing' });
  await p.handle({ type: 'stop-all' });
  assert.deepEqual(p.playing(), []);
  assert.deepEqual(await p.handle({ type: 'sink', sinkId: 'gone' }), { ok: false }, 'an unplugged output');
  assert.deepEqual(ctx.log.at(-1), ['sink', ''], 'falls back to the default one');
  const devices = { enumerateDevices: async () => [
    { kind: 'audiooutput', deviceId: 'default', label: 'Default' }, { kind: 'audiooutput', deviceId: 'abc', label: 'Speakers' },
    { kind: 'audioinput', deviceId: 'mic', label: 'Mic' }, { kind: 'audiooutput', deviceId: 'communications', label: 'Comms' },
  ] };
  assert.deepEqual(await p.handle({ type: 'outputs' }, devices), { ok: true, outputs: [{ id: 'abc', label: 'Speakers' }] });
});

/* ---------- The sound on tap ---------- */

test('a sound on tap: a built-in one is made in the window, a library one plays at the tap volume, a missing one is "tap"', async () => {
  const f = fakeWindow();
  const host = createSoundHost({ open: f.open, library: fakeLibrary([A]) });
  assert.deepEqual(await host.tap('click', { volume: 0.4, variant: 'long' }), { ok: true });
  assert.deepEqual(await host.tap(A.id, { volume: 0.5 }), { ok: true });
  assert.deepEqual(await host.tap('0000000000000000', { volume: 1 }), { ok: true });
  assert.deepEqual(f.sent.map(({ type, name, id, volume, variant }) => ({ type, name, id, volume, variant })), [
    { type: 'synth', name: 'click', id: undefined, volume: 0.4, variant: 'long' },
    { type: 'load', name: undefined, id: A.id, volume: undefined, variant: undefined },
    { type: 'play', name: undefined, id: A.id, volume: 0.25, variant: undefined },
    { type: 'synth', name: 'tap', id: undefined, volume: 1, variant: undefined },
  ]);
});

test('the player makes a built-in sound with the tap sounds it was given, and none without them', async () => {
  const made = [];
  const tapSounds = { play: (ctx, name, opts) => { made.push([name, opts]); return name === 'soft'; } };
  const p = createPlayer(fakeContext(), MAX_PLAYING, tapSounds);
  assert.deepEqual(await p.handle({ type: 'synth', name: 'soft', volume: 0.3, variant: 'double' }), { ok: true });
  assert.deepEqual(await p.handle({ type: 'synth', name: 'nope', volume: 0.3 }), { ok: false });
  assert.deepEqual(made, [['soft', { volume: 0.3, variant: 'double' }], ['nope', { volume: 0.3, variant: undefined }]]);
  assert.deepEqual(await createPlayer(fakeContext()).handle({ type: 'synth', name: 'tap' }), { ok: false });
});

const TapSounds = require('../viewer/tap-sounds');

// An AudioContext that records each tone: its wave, start frequency and when it starts
function toneContext() {
  const tones = [];
  const param = () => ({ setValueAtTime() {}, exponentialRampToValueAtTime() {} });
  return {
    tones,
    currentTime: 10,
    destination: {},
    createGain: () => ({ gain: param(), connect: (n) => n }),
    createOscillator: () => {
      const o = { frequency: { ...param() }, connect: (n) => n, stop() {} };
      o.frequency.setValueAtTime = (hz) => { o.hz = hz; };
      o.start = (at) => tones.push({ type: o.type, hz: o.hz, at });
      return o;
    },
  };
}

test('the built-in sounds: one tone for a tap, a lower one for a long press, two for a double tap', () => {
  assert.deepEqual(TapSounds.NAMES, ['tap', 'click', 'soft']);
  const ctx = toneContext();
  assert.equal(TapSounds.play(ctx, 'tap', { volume: 0.5 }), true);
  assert.equal(TapSounds.play(ctx, 'tap', { volume: 0.5, variant: 'long' }), true);
  assert.equal(TapSounds.play(ctx, 'soft', { volume: 0.5, variant: 'double' }), true);
  assert.equal(ctx.tones.length, 4);
  assert.ok(ctx.tones[1].hz < ctx.tones[0].hz, 'a long press sounds lower');
  assert.equal(ctx.tones[2].type, 'triangle');
  assert.ok(ctx.tones[3].at > ctx.tones[2].at, 'the second of a double tap comes after the first');
  assert.equal(TapSounds.play(ctx, 'toString'), false, 'only its own names');
  assert.equal(TapSounds.play(ctx, 'click', { volume: 0 }), true);
  assert.equal(ctx.tones.length, 4, 'silent at volume 0');
});
