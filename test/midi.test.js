// MIDI output (0.8.2): the binding (actions.js), the messages and the port handling (live/midi.js
// with a fake driver), the server's taps, held notes and slider values, and panels.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { validateActions, cleanBinding, cleanMidi, fitsKind, bindingKey, resolveActions, publicActions } = require('../actions');
const { ShardStore } = require('../shard-store');
const { createMidi, triggerMessages, valueMessage, alsaEvent } = require('../live/midi');
const { validatePanel, buildShard, actionLabels } = require('../panel-format');
const { makeShardDir, start, closeClients, authed, waitFor } = require('./helpers');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const WINDOWS = { os: 'windows', desktop: null };
const NOTE = { midi: { type: 'note', channel: 1, number: 60 } };
const CC = { midi: { type: 'cc', channel: 2, number: 7 } };
const PROGRAM = { midi: { type: 'program', channel: 16, number: 5 } };

/* ---------- The binding ---------- */

test('a MIDI binding is a note, a CC or a program change on a channel, with numbers in range', () => {
  assert.deepEqual(cleanMidi({ type: 'note', channel: 1, number: 60, value: 100 }), { type: 'note', channel: 1, number: 60, value: 100 });
  assert.deepEqual(cleanBinding(PROGRAM), PROGRAM);
  for (const bad of [
    { type: 'pitch', channel: 1, number: 0 }, { type: 'note', channel: 0, number: 60 }, { type: 'note', channel: 17, number: 60 },
    { type: 'note', channel: 1, number: 128 }, { type: 'note', channel: 1, number: 1.5 }, { type: 'cc', channel: 1, number: 7, value: -1 },
    { type: 'program', channel: 1, number: 5, value: 1 }, { type: 'note', channel: 1, number: 60, port: 'x' }, { type: 'note', channel: '1', number: 60 },
  ]) assert.equal(cleanMidi(bad), null, JSON.stringify(bad));
  assert.equal(cleanBinding({ midi: NOTE.midi, keys: 'a' }), null);
});

test('a manifest may default to MIDI; a slider only to a CC that takes its value', () => {
  const { errors, actions } = validateActions([
    { id: 'n', label: 'N', default: NOTE },
    { id: 'p', label: 'P', default: PROGRAM },
    { id: 's', label: 'S', kind: 'value', default: CC },
  ]);
  assert.deepEqual(errors, []);
  assert.deepEqual(actions.map((a) => a.default), [NOTE, PROGRAM, CC]);
  for (const raw of [
    { id: 'x', label: 'X', kind: 'value', default: NOTE },
    { id: 'x', label: 'X', kind: 'value', default: { midi: { ...CC.midi, value: 3 } } },
    { id: 'x', label: 'X', kind: 'value', options: true, default: CC },
    { id: 'x', label: 'X', default: { midi: { type: 'note', channel: 1, number: 200 } } },
    { id: 'x', label: 'X', kind: 'open', default: NOTE },
  ]) assert.equal(validateActions([raw]).actions.length, 0, JSON.stringify(raw));
  assert.equal(fitsKind('keys', NOTE), true);
  assert.equal(fitsKind('value', CC), true);
  assert.equal(fitsKind('value', NOTE), false);
  assert.equal(fitsKind('value', CC, true), false, 'texts are no CC');
  assert.notEqual(bindingKey(CC), bindingKey({ midi: { ...CC.midi, value: 127 } }));
  const resolved = resolveActions([{ id: 'n', label: 'N', kind: 'keys', default: NOTE }], { system: WINDOWS, bindings: new Map(), approveAll: true });
  assert.deepEqual(publicActions(resolved), { n: { midi: true } }, 'the tablet only learns that it sends MIDI');
});

/* ---------- Messages ---------- */

test('the messages: a tapped note on and off, a held note, a CC, a program change, a slider\'s CC', () => {
  assert.deepEqual(triggerMessages(NOTE, 'press'), [[0x90, 60, 127], [0x80, 60, 0]]);
  assert.deepEqual(triggerMessages({ midi: { ...NOTE.midi, value: 90 } }, 'down'), [[0x90, 60, 90]]);
  assert.deepEqual(triggerMessages(NOTE, 'up'), [[0x80, 60, 0]]);
  assert.deepEqual(triggerMessages(CC, 'press'), [[0xb1, 7, 127]]);
  assert.deepEqual(triggerMessages(CC, 'up'), [], 'a held CC goes once');
  assert.deepEqual(triggerMessages(PROGRAM, 'down'), [[0xcf, 5]]);
  assert.deepEqual(valueMessage(CC, 64.4), [0xb1, 7, 64]);
  assert.deepEqual(valueMessage(CC, 300), [0xb1, 7, 127]);
  // ALSA's event: type, queue direct, source port, to the subscribers, then the data
  const on = alsaEvent(3, [0x92, 60, 100]);
  assert.deepEqual([on[0], on[3], on[13], on[14], on[16], on[17], on[18]], [6, 253, 3, 254, 2, 60, 100]);
  const cc = alsaEvent(0, [0xb0, 7, 64]);
  assert.deepEqual([cc[0], cc.readUInt32LE(20), cc.readInt32LE(24)], [10, 7, 64]);
  assert.deepEqual([alsaEvent(0, [0xc5, 9])[0], alsaEvent(0, [0xc5, 9]).readInt32LE(24)], [11, 9]);
});

/* ---------- Ports ---------- */

function fakeDriver({ choosesPort = true, ports = ['Loop A', 'Loop B'], failSend = false } = {}) {
  const log = [];
  const d = {
    choosesPort, log, names: [...ports], failSend,
    async ports() { return d.names.map((name) => ({ name })); },
    async open(name) { log.push('open ' + name); await sleep(2); return name; },
    async send(port, m) {
      await sleep(Math.random() * 3); // out-of-order if not serialized
      if (d.failSend) throw new Error('gone');
      log.push(port + ' ' + m.map((x) => x.toString(16)).join(' '));
    },
    async close(port) { log.push('close ' + port); },
  };
  return d;
}

test('messages go to the picked port in order; a tapped note ends after a moment', async () => {
  let port = 'Loop A';
  const d = fakeDriver();
  const midi = createMidi({ driver: d, portName: () => port, noteMs: 20 });
  assert.deepEqual(await midi.ports(), [{ name: 'Loop A' }, { name: 'Loop B' }]);
  const results = await Promise.all([midi.play(NOTE), midi.play(CC), midi.set(CC, 10), midi.play(PROGRAM)]);
  assert.ok(results.every((r) => r.ok));
  await sleep(40);
  assert.deepEqual(d.log, ['open Loop A', 'Loop A 90 3c 7f', 'Loop A b1 7 7f', 'Loop A b1 7 a', 'Loop A cf 5', 'Loop A 80 3c 0']);
  port = 'Loop B';
  await midi.play(PROGRAM);
  assert.deepEqual(d.log.slice(-3), ['close Loop A', 'open Loop B', 'Loop B cf 5'], 'another port: the old one closes');
  await midi.close();
  assert.equal(d.log.at(-1), 'close Loop B');
});

test('no port picked, a port that went away, a failed send and no MIDI at all', async () => {
  let port = '';
  const d = fakeDriver();
  const midi = createMidi({ driver: d, portName: () => port });
  assert.deepEqual(await midi.play(CC), { ok: false, reason: 'no-port' });
  port = 'Gone';
  assert.deepEqual(await midi.play(CC), { ok: false, reason: 'no-port' });
  port = 'Loop A';
  d.failSend = true;
  assert.deepEqual(await midi.play(CC), { ok: false, reason: 'failed' });
  assert.equal(d.log.at(-1), 'close Loop A', 'closed, to be opened again');
  d.failSend = false;
  assert.deepEqual(await midi.play(CC), { ok: true });
  assert.deepEqual(d.log.slice(-2), ['open Loop A', 'Loop A b1 7 7f']);
  const none = createMidi({ driver: null });
  assert.deepEqual(await none.play(CC), { ok: false, reason: 'unavailable' });
  assert.deepEqual(await none.ports(), []);
});

test('Linux: LibreShard\'s own port, made ready before the first message', async () => {
  const d = fakeDriver({ choosesPort: false });
  const midi = createMidi({ driver: d });
  assert.equal(midi.choosesPort, false);
  assert.deepEqual(await midi.ports(), [], 'nothing to pick');
  assert.deepEqual(await midi.prepare(), { ok: true });
  assert.deepEqual(d.log, ['open ']);
  await midi.play(PROGRAM);
  assert.deepEqual(d.log, ['open ', ' cf 5'], 'opened once');
  const broken = createMidi({ driver: { ...fakeDriver({ choosesPort: false }), open: async () => { throw Object.assign(new Error('no seq'), { unavailable: true }); } } });
  assert.deepEqual(await broken.prepare(), { ok: false, reason: 'unavailable' });
  assert.deepEqual(await broken.play(CC), { ok: false, reason: 'unavailable' });
});

/* ---------- Server ---------- */

const ACTIONS = [
  { id: 'note', label: 'Note', default: NOTE },
  { id: 'cc', label: 'CC', default: CC },
  { id: 'fader', label: 'Fader', kind: 'value', min: 0, max: 10, step: 1, default: CC },
];

async function withServer(fn, { triggers, targets } = {}) {
  const user = makeShardDir({ mine: { manifest: { id: 'mine', version: '1.0.0', actions: ACTIONS } } });
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'libreshard-midi-'));
  const store = new ShardStore({
    dirs: [{ dir: user, bundled: false }], installDir: user, system: WINDOWS,
    stateFile: path.join(data, 'shards-state.json'), bindingsFile: path.join(data, 'action-bindings.json'),
  });
  store.approve('mine');
  const sent = [];
  let answer = { ok: true };
  const s = await start({
    store,
    triggers: triggers || { midi: async (b, phase) => { sent.push([phase, b.midi.type]); return answer; } },
    targets: targets || { midi: async (level, b) => { sent.push(['set', b.midi.number, level]); return answer; } },
  });
  try {
    await fn({ ...s, sent, answer: (a) => { answer = a; } });
  } finally {
    closeClients();
    s.pairing.stop();
    await new Promise((r) => s.server.close(r));
    store.close();
    [user, data].forEach((d) => fs.rmSync(d, { recursive: true, force: true }));
  }
}

const msg = (type, action) => ({ type, shard: 'mine', action });

test('taps send at once, as fast as they come; a held note sounds until it\'s let go', () => withServer(async (s) => {
  const c = await authed(s);
  c.send(msg('press', 'note'));
  c.send(msg('press', 'note'));
  c.send(msg('down', 'cc'));
  c.send(msg('up', 'cc'));
  await waitFor(() => s.sent.length === 3);
  assert.deepEqual(s.sent, [['press', 'note'], ['press', 'note'], ['press', 'cc']], 'a held CC goes once; no limit between taps');
  c.send(msg('down', 'note'));
  await waitFor(() => s.sent.length === 4);
  c.send(msg('up', 'note'));
  await waitFor(() => s.sent.length === 5);
  assert.deepEqual(s.sent.slice(3), [['down', 'note'], ['up', 'note']]);
  assert.equal(s.keyboard.events.length, 0, 'no key pressed');
}));

test('pausing or leaving lets go of a held note', () => withServer(async (s) => {
  const c = await authed(s);
  c.send(msg('down', 'note'));
  await waitFor(() => s.sent.length === 1);
  await s.server.setPaused(true);
  assert.deepEqual(s.sent, [['down', 'note'], ['up', 'note']]);
  await s.server.setPaused(false);
  c.send(msg('down', 'note'));
  await waitFor(() => s.sent.length === 3);
  c.ws.close();
  await waitFor(() => s.sent.length === 4);
  assert.deepEqual(s.sent.at(-1), ['up', 'note']);
}));

test('a slider sends its value on 0–127; failures say why, at most once a second', () => withServer(async (s) => {
  const c = await authed(s);
  c.send({ type: 'set', shard: 'mine', action: 'fader', value: 5 });
  await waitFor(() => s.sent.length === 1);
  assert.deepEqual(s.sent[0], ['set', 7, 64]);
  s.answer({ ok: false, reason: 'no-port' });
  c.send({ type: 'set', shard: 'mine', action: 'fader', value: 10 });
  assert.deepEqual(await c.next(), { type: 'error', code: 'midi-failed', reason: 'no-port' });
  c.send(msg('press', 'note'));
  await waitFor(() => s.sent.length === 3);
  await sleep(50);
  assert.equal(c.inbox.filter((m) => m.code === 'midi-failed').length, 0, 'the tap\'s failure within the second is not told again');
}));

test('without MIDI on this PC, a tap says so', () => withServer(async (s) => {
  const c = await authed(s);
  c.send(msg('press', 'note'));
  assert.deepEqual(await c.next(), { type: 'error', code: 'midi-failed', reason: 'unavailable' });
}, { triggers: {}, targets: {} }));

/* ---------- Panels ---------- */

test('a panel keeps MIDI defaults in its manifest, names them, and needs 0.8.2', () => {
  const r = validatePanel({
    format: 2, grid: { cols: 2, rows: 1 },
    actions: [{ id: 'kick', default: { midi: { type: 'note', channel: 10, number: 36 } } }, { id: 'f', kind: 'value', default: CC }, { id: 'bad', kind: 'value', default: NOTE }],
    pages: [{ id: 'p', name: 'P', buttons: [{ id: 'a', type: 'press', action: 'kick', col: 0, row: 0 }, { id: 'b', type: 'slider', action: 'f', col: 1, row: 0 }] }],
  });
  assert.equal(r.warnings.length, 1, 'a slider can\'t send a note');
  assert.ok(!r.panel.actions.some((a) => a.id === 'bad' && a.default), 'dropped');
  const { manifest } = buildShard({ panel: r.panel, meta: { name: 'Drums' } });
  assert.deepEqual(manifest.actions.slice(0, 2).map((a) => a.default), [{ midi: { type: 'note', channel: 10, number: 36 } }, CC]);
  assert.equal(manifest.minAppVersion, '0.8.2');
  assert.equal(actionLabels(r.panel).kick, 'MIDI note 36 · ch 10');
});
