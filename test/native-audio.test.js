// The PC's audio targets (0.8.2): a program's volume, the default output and the microphone. The
// bindings (actions.js), the Linux tools with a fake run (live/audio-linux.js), the action states
// (live/audio.js), the server's triggers, values and 'state' messages, and the panel format.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  validateActions, cleanBuiltin, cleanBinding, fitsKind, bindingKey, resolveActions, publicActions,
} = require('../actions');
const { ShardStore } = require('../shard-store');
const { createLinuxAudio, parsePactlInputs, parsePactlSinks, parsePwDump } = require('../live/audio-linux');
const { createActionStates, stateOf, onRange } = require('../live/audio');
const { validatePanel, buildShard, connectorsOf, pickedHere } = require('../panel-format');
const { makeShardDir, start, closeClients, authed, waitFor } = require('./helpers');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const WINDOWS = { os: 'windows', desktop: null };
const SPOTIFY = { builtin: 'app-volume', app: { exe: 'Spotify.exe', name: 'Spotify' } };
const PHONES = { builtin: 'audio-output', device: { id: '{0.0.0}.{phones}', name: 'Headphones' } };
const MIC = { builtin: 'mic-mute' };

/* ---------- actions.js ---------- */

test('a target that names a program or a device keeps a file name and an id, never a path', () => {
  assert.deepEqual(cleanBuiltin(SPOTIFY), SPOTIFY);
  assert.deepEqual(cleanBuiltin({ builtin: 'app-volume', app: { exe: 'spotify' } }), { builtin: 'app-volume', app: { exe: 'spotify', name: 'spotify' } });
  assert.deepEqual(cleanBuiltin({ builtin: 'app-volume', app: { exe: 'Game.exe', name: ' Game\n ' } }).app.name, 'Game', 'one line');
  assert.deepEqual(cleanBuiltin(PHONES), PHONES);
  assert.deepEqual(cleanBuiltin(MIC), MIC);
  for (const bad of [
    { builtin: 'app-volume' }, { builtin: 'app-volume', app: { exe: 'C:\\Games\\x.exe' } }, { builtin: 'app-volume', app: { exe: '/usr/bin/x' } },
    { builtin: 'app-volume', app: { exe: '' } }, { builtin: 'app-volume', app: { exe: 'a'.repeat(261) } }, { builtin: 'app-volume', app: { exe: 'x', id: 'y' } },
    { builtin: 'app-volume', device: { id: 'x' } }, { builtin: 'audio-output' }, { builtin: 'audio-output', device: { id: '' } },
    { builtin: 'audio-output', device: { id: 'x\n' } }, { builtin: 'mic-mute', device: { id: 'x' } }, { builtin: 'lock', app: { exe: 'x' } }, { builtin: 'shutdown' }, { builtin: 'volume', app: { exe: 'x' } },
  ]) assert.equal(cleanBuiltin(bad), null, JSON.stringify(bad));
  assert.deepEqual(cleanBinding(SPOTIFY), SPOTIFY, 'a saved binding is read the same way');
});

test('a manifest may default to muting the microphone, never to a program or an output', () => {
  const { errors, actions } = validateActions([
    { id: 'mic', label: 'Mic', default: MIC },
    { id: 'vol', label: 'Volume', kind: 'value', default: { builtin: 'volume' } },
  ]);
  assert.deepEqual(errors, []);
  assert.deepEqual(actions.map((a) => a.default), [MIC, { builtin: 'volume' }]);
  for (const raw of [
    { id: 'x', label: 'X', kind: 'value', default: SPOTIFY },
    { id: 'x', label: 'X', default: PHONES },
    { id: 'x', label: 'X', kind: 'value', default: MIC },
    { id: 'x', label: 'X', default: { builtin: 'volume' } },
    { id: 'x', label: 'X', kind: 'open', default: MIC },
  ]) {
    const r = validateActions([raw]);
    assert.equal(r.actions.length, 0, JSON.stringify(raw));
    assert.equal(r.errors.length, 1, JSON.stringify(raw));
  }
});

test('each target serves its own kind of action, and bindings to different programs or outputs differ', () => {
  assert.equal(fitsKind('value', SPOTIFY), true);
  assert.equal(fitsKind('keys', SPOTIFY), false);
  assert.equal(fitsKind('value', SPOTIFY, true), false, 'a program\'s volume takes numbers, not texts');
  for (const b of [PHONES, MIC]) {
    assert.equal(fitsKind('keys', b), true);
    assert.equal(fitsKind(undefined, b), true);
    assert.equal(fitsKind('value', b), false);
  }
  assert.equal(fitsKind('keys', { builtin: 'nothing' }), false);
  const keys = [SPOTIFY, { ...SPOTIFY, app: { exe: 'spotify.EXE', name: 'x' } }, { ...SPOTIFY, app: { exe: 'Discord.exe', name: 'Discord' } }, PHONES, MIC].map(bindingKey);
  assert.equal(keys[0], keys[1], 'the same program, whatever the case or name');
  assert.equal(new Set(keys).size, 4);
});

test('the tablet gets a program\'s or an output\'s name, never the output\'s id', () => {
  const resolved = resolveActions([
    { id: 'sp', label: 'S', kind: 'value', min: 0, max: 100, step: 1 },
    { id: 'hp', label: 'H', kind: 'keys' },
    { id: 'mic', label: 'M', kind: 'keys', default: MIC },
  ], { system: WINDOWS, bindings: new Map([['sp', SPOTIFY], ['hp', PHONES]]), approveAll: true });
  assert.deepEqual(publicActions(resolved), {
    sp: { builtin: 'app-volume', name: 'Spotify' },
    hp: { builtin: 'audio-output', name: 'Headphones' },
    mic: { builtin: 'mic-mute' },
  });
});

/* ---------- live/audio-linux.js ---------- */

const PACTL_INPUTS = JSON.stringify([
  { index: 7, properties: { 'application.name': 'Firefox', 'application.process.binary': 'firefox' }, volume: { 'front-left': { value_percent: '35%' }, 'front-right': { value_percent: '40%' } } },
  { index: 9, properties: { 'application.name': 'Firefox', 'application.process.binary': 'firefox' }, volume: { mono: { value_percent: '20%' } } },
  { index: 11, properties: { 'application.name': 'LibreShard', 'application.process.binary': 'libreshard' }, volume: { mono: { value_percent: '100%' } } },
  { index: 12, properties: {}, volume: {} },
]);
const PACTL_SINKS = JSON.stringify([{ name: 'alsa_output.analog', description: 'Speakers' }, { name: 'bluez_output.phones', description: 'Headphones' }]);

test('pactl\'s JSON: streams by program at their highest channel, outputs by name', () => {
  assert.deepEqual(parsePactlInputs(PACTL_INPUTS).map((s) => [s.index, s.exe, s.name, s.level]), [
    [7, 'firefox', 'Firefox', 40], [9, 'firefox', 'Firefox', 20], [11, 'libreshard', 'LibreShard', 100],
  ]);
  assert.deepEqual(parsePactlSinks(PACTL_SINKS), [{ id: 'alsa_output.analog', name: 'Speakers' }, { id: 'bluez_output.phones', name: 'Headphones' }]);
});

// A pw-dump with a client, its stream at wpctl's 0.35 (0.35³ in pw-dump), two sinks and the default
function pwDump({ defaultSink = 'sink-a' } = {}) {
  return JSON.stringify([
    { id: 1, type: 'PipeWire:Interface:Client', info: { props: { 'application.process.binary': 'spotify', 'application.name': 'Spotify' } } },
    { id: 5, type: 'PipeWire:Interface:Node', info: { props: { 'media.class': 'Stream/Output/Audio', 'client.id': 1 }, params: { Props: [{ channelVolumes: [0.042875, 0.042875] }] } } },
    { id: 7, type: 'PipeWire:Interface:Node', info: { props: { 'media.class': 'Audio/Sink', 'node.name': 'sink-a', 'node.description': 'Speakers' } } },
    { id: 8, type: 'PipeWire:Interface:Node', info: { props: { 'media.class': 'Audio/Sink', 'node.name': 'sink-b', 'node.description': 'Headphones' } } },
    { id: 30, type: 'PipeWire:Interface:Metadata', props: { 'metadata.name': 'default' }, metadata: [{ key: 'default.configured.audio.sink', value: { name: 'gone' } }, { key: 'default.audio.sink', value: { name: defaultSink } }] },
  ], null, 2) + '\n';
}

test('pw-dump: cubic volumes, the default in use, and later arrays merged by id', () => {
  const d = parsePwDump(pwDump());
  assert.deepEqual(d.streams, [{ id: 5, exe: 'spotify', name: 'Spotify', level: 35 }]);
  assert.deepEqual(d.sinks.map((s) => [s.id, s.node, s.name]), [['sink-a', 7, 'Speakers'], ['sink-b', 8, 'Headphones']]);
  assert.equal(d.defaultSink, 'sink-a');
  // Something changed while it dumped: a second array follows, with the stream gone
  const more = pwDump() + JSON.stringify([{ id: 5, info: null }, { id: 9, type: 'PipeWire:Interface:Node', info: { props: { 'media.class': 'Audio/Sink', 'node.name': 'sink-c' } } }], null, 2) + '\n';
  const merged = parsePwDump(more);
  assert.deepEqual(merged.streams, []);
  assert.deepEqual(merged.sinks.map((s) => s.id), ['sink-a', 'sink-b', 'sink-c']);
});

// A fake run for one tool: records calls and answers like it
function fakeRun(tool, state) {
  const calls = [];
  const run = async (cmd, args) => {
    calls.push([cmd, ...args].join(' '));
    if (tool === 'pactl' && cmd === 'pactl') {
      if (args.join(' ') === '-f json list sink-inputs') return state.inputs;
      if (args.join(' ') === '-f json list sinks') return PACTL_SINKS;
      if (args[0] === 'get-default-sink') return state.sink + '\n';
      if (args[0] === 'get-source-mute') { if (!state.mic) throw new Error('no source'); return `Mute: ${state.muted ? 'yes' : 'no'}\n`; }
      if (args[0] === 'set-source-mute') { state.muted = !state.muted; return ''; }
      if (args[0] === 'set-default-sink') { state.sink = args[1]; return ''; }
      return '';
    }
    if (tool === 'wpctl' && cmd === 'pw-dump') return pwDump({ defaultSink: state.sink });
    if (tool === 'wpctl' && cmd === 'wpctl') {
      if (args[0] === 'get-volume') return `Volume: 1.00${state.muted ? ' [MUTED]' : ''}\n`;
      if (args[0] === 'set-mute') { state.muted = !state.muted; return ''; }
      if (args[0] === 'set-default') { state.sink = { 7: 'sink-a', 8: 'sink-b' }[args[1]]; return ''; }
      return '';
    }
    throw new Error(`${cmd}: not found`);
  };
  return { run, calls };
}

test('with pactl: snapshot, a program\'s volume on all its streams, the output and the microphone', async () => {
  const st = { inputs: PACTL_INPUTS, sink: 'alsa_output.analog', muted: false, mic: true };
  const f = fakeRun('pactl', st);
  const audio = createLinuxAudio({ run: f.run, self: ['libreshard'] });
  assert.deepEqual(await audio.snapshot(), { apps: { firefox: 40 }, output: 'alsa_output.analog', mic: { muted: false } }, 'LibreShard\'s own stream left out');
  assert.deepEqual(await audio.apps(), [{ exe: 'firefox', name: 'Firefox' }]);
  assert.deepEqual(await audio.setAppVolume('Firefox', 120), { ok: true });
  assert.deepEqual(f.calls.filter((c) => c.startsWith('pactl set-sink-input-volume')), ['pactl set-sink-input-volume 7 100%', 'pactl set-sink-input-volume 9 100%']);
  assert.deepEqual(await audio.setAppVolume('libreshard', 50), { ok: false, reason: 'not-playing' });
  assert.deepEqual(await audio.outputs(), [{ id: 'alsa_output.analog', name: 'Speakers', default: true }, { id: 'bluez_output.phones', name: 'Headphones', default: false }]);
  assert.deepEqual(await audio.setOutput('bluez_output.phones'), { ok: true });
  assert.equal(st.sink, 'bluez_output.phones');
  assert.deepEqual(await audio.setOutput('nowhere'), { ok: false, reason: 'no-device' });
  assert.deepEqual(await audio.toggleMic(), { ok: true, muted: true });
  assert.deepEqual(await audio.toggleMic(), { ok: true, muted: false });
  st.mic = false;
  assert.equal((await audio.snapshot()).mic, null, 'no microphone: not known');
});

test('with PipeWire alone: pw-dump to read, wpctl to change, the output looked up by name', async () => {
  const st = { sink: 'sink-a', muted: false };
  const f = fakeRun('wpctl', st);
  const audio = createLinuxAudio({ run: f.run, self: [] });
  assert.deepEqual(await audio.snapshot(), { apps: { spotify: 35 }, output: 'sink-a', mic: { muted: false } });
  assert.deepEqual(await audio.setAppVolume('spotify', 50), { ok: true });
  assert.ok(f.calls.includes('wpctl set-volume -l 1.0 5 0.50'));
  assert.deepEqual(await audio.setOutput('sink-b'), { ok: true });
  assert.ok(f.calls.includes('wpctl set-default 8'), 'by its node id now');
  assert.equal((await audio.snapshot()).output, 'sink-b');
  assert.deepEqual(await audio.toggleMic(), { ok: true, muted: true });
});

test('without either tool everything reads empty and changes fail', async () => {
  const audio = createLinuxAudio({ run: async () => { throw new Error('not found'); } });
  assert.equal(await audio.snapshot(), null);
  assert.deepEqual(await audio.apps(), []);
  assert.deepEqual(await audio.outputs(), []);
  assert.deepEqual(await audio.setAppVolume('x', 5), { ok: false, reason: 'unavailable' });
  assert.deepEqual(await audio.setOutput('x'), { ok: false, reason: 'unavailable' });
  assert.deepEqual(await audio.toggleMic(), { ok: false, reason: 'unavailable' });
});

/* ---------- live/audio.js ---------- */

test('an action\'s state: the microphone muted, its output in use, a program\'s volume on its range', () => {
  const snap = { apps: { 'spotify.exe': 40 }, output: PHONES.device.id, mic: { muted: true } };
  assert.deepEqual(stateOf({ binding: MIC }, snap), { on: true });
  assert.deepEqual(stateOf({ binding: PHONES }, snap), { on: true });
  assert.deepEqual(stateOf({ binding: { ...PHONES, device: { id: 'other', name: 'x' } } }, snap), { on: false });
  assert.deepEqual(stateOf({ binding: SPOTIFY, min: 0, max: 100, step: 1 }, snap), { value: 40 });
  assert.deepEqual(stateOf({ binding: SPOTIFY, min: 0, max: 10, step: 0.5 }, snap), { value: 4 });
  assert.deepEqual(stateOf({ binding: { ...SPOTIFY, app: { exe: 'Discord.exe', name: 'D' } }, min: 0, max: 100, step: 1 }, snap), { value: null }, 'not playing');
  assert.deepEqual(stateOf({ binding: MIC }, { apps: {}, output: null, mic: null }), { on: null }, 'no microphone');
  assert.deepEqual(stateOf({ binding: MIC }, null), { on: null });
  for (const b of [{ builtin: 'volume' }, { keys: 'f13' }, null]) assert.equal(stateOf({ binding: b }, snap), undefined);
  assert.equal(onRange({ min: -1, max: 1, step: 0.1 }, 50), 0);
  assert.equal(onRange({ min: 0, max: 10, step: 3 }, 100), 9, 'on a step, never past the maximum');
});

test('action states are read only while watched, and each change is heard once', async () => {
  let snap = { apps: {}, output: 'a', mic: { muted: false } };
  let reads = 0;
  const audio = { name: 'fake', snapshot: async () => { reads++; return snap; } };
  const states = createActionStates({ audio, every: 20 });
  await sleep(50);
  assert.equal(reads, 0, 'nothing read before someone watches');
  let heard = 0;
  const stop = states.watch(() => heard++);
  await waitFor(() => heard === 1);
  assert.deepEqual(states.of([{ id: 'mic', binding: MIC }, { id: 'k', binding: { keys: 'f13' } }]), { mic: { on: false } });
  await sleep(60);
  assert.equal(heard, 1, 'the same snapshot again is no change');
  snap = { ...snap, mic: { muted: true } };
  await waitFor(() => heard === 2);
  assert.deepEqual(states.of([{ id: 'mic', binding: MIC }]), { mic: { on: true } });
  stop();
  const after = reads;
  await sleep(60);
  assert.equal(reads, after, 'stopped with its last watcher');
  states.close();
});

test('a failing read gives unknown states, once logged', async () => {
  const logged = [];
  const log = { info: () => {}, warn: (event) => logged.push(event), error: () => {} };
  const states = createActionStates({ audio: { name: 'x', snapshot: async () => { throw new Error('gone'); } }, every: 10, log });
  let heard = 0;
  const stop = states.watch(() => heard++);
  await waitFor(() => heard === 1);
  await sleep(40);
  assert.deepEqual(states.of([{ id: 'mic', binding: MIC }]), { mic: { on: null } });
  assert.deepEqual(logged, ['audio-read-failed']);
  stop();
  states.close();
});

/* ---------- server.js ---------- */

const ACTIONS = [
  { id: 'mic', label: 'Mic', default: MIC },
  { id: 'phones', label: 'Phones' },
  { id: 'spotify', label: 'Spotify', kind: 'value', min: 0, max: 10, step: 1 },
  { id: 'plain', label: 'Plain', default: 'f13' },
];

async function withServer(fn, { triggers = {}, targets = {}, audio, bind = true } = {}) {
  const user = makeShardDir({ mine: { manifest: { id: 'mine', version: '1.0.0', actions: ACTIONS } } });
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'libreshard-audio-'));
  const store = new ShardStore({
    dirs: [{ dir: user, bundled: false }], installDir: user, system: WINDOWS,
    stateFile: path.join(data, 'shards-state.json'), bindingsFile: path.join(data, 'action-bindings.json'),
  });
  store.approve('mine');
  if (bind) {
    store.setBinding('mine', 'phones', PHONES);
    store.setBinding('mine', 'spotify', SPOTIFY);
  }
  const snap = { value: { apps: { 'spotify.exe': 40 }, output: 'speakers', mic: { muted: false } } };
  const actionStates = createActionStates({ audio: audio || { name: 'fake', snapshot: async () => snap.value }, every: 20 });
  const s = await start({ store, triggers, targets, actionStates });
  try {
    await fn({ ...s, store, snap, actionStates });
  } finally {
    closeClients();
    actionStates.close();
    s.pairing.stop();
    await new Promise((r) => s.server.close(r));
    store.close();
    [user, data].forEach((d) => fs.rmSync(d, { recursive: true, force: true }));
  }
}

const press = (action) => ({ type: 'press', shard: 'mine', action });

test('a trigger runs the PC\'s target with its binding, at most every 300 ms, and never while paused', () => {
  const ran = [];
  const triggers = {
    'mic-mute': async (b) => { ran.push(b); return { ok: true, muted: true }; },
    'audio-output': async (b) => { ran.push(b); return { ok: true }; },
  };
  return withServer(async (s) => {
    const c = await authed(s);
    c.send(press('mic'));
    c.send(press('mic'));
    c.send(press('phones'));
    await waitFor(() => ran.length === 2);
    await sleep(50);
    assert.deepEqual(ran, [MIC, PHONES], 'the second tap within 300 ms did nothing');
    await sleep(300);
    c.send(press('mic'));
    await waitFor(() => ran.length === 3);
    s.server.setPaused(true);
    await sleep(320);
    c.send(press('mic'));
    await sleep(60);
    assert.equal(ran.length, 3, 'paused');
    assert.equal(s.keyboard.events.length, 0, 'no key pressed');
  }, { triggers });
});

test('a trigger that fails tells the tablet why, with the output\'s name', () => {
  const triggers = { 'audio-output': async () => ({ ok: false, reason: 'no-device' }), 'mic-mute': async () => { throw new Error('boom'); } };
  return withServer(async (s) => {
    const c = await authed(s);
    c.send(press('phones'));
    assert.deepEqual(await c.next(), { type: 'error', code: 'builtin-failed', builtin: 'audio-output', reason: 'no-device', name: 'Headphones' });
    c.send(press('mic'));
    assert.deepEqual(await c.next(), { type: 'error', code: 'builtin-failed', builtin: 'mic-mute', reason: 'failed' });
  }, { triggers });
});

test('a trigger without a target on this system fails', () => withServer(async (s) => {
  const c = await authed(s);
  c.send(press('mic'));
  assert.deepEqual(await c.next(), { type: 'error', code: 'builtin-failed', builtin: 'mic-mute', reason: 'unavailable' });
}));

test('a program\'s volume gets the level and the binding; a program that isn\'t playing is named', () => {
  const got = [];
  let answer = { ok: true };
  const targets = { 'app-volume': async (level, b) => { got.push([level, b]); return answer; } };
  return withServer(async (s) => {
    const c = await authed(s);
    c.send({ type: 'set', shard: 'mine', action: 'spotify', value: 5 });
    await waitFor(() => got.length === 1);
    assert.deepEqual(got[0], [50, SPOTIFY]);
    answer = { ok: false, reason: 'not-playing' };
    c.send({ type: 'set', shard: 'mine', action: 'spotify', value: 7 });
    assert.deepEqual(await c.next(), { type: 'error', code: 'set-failed', reason: 'not-playing', name: 'Spotify' });
  }, { targets });
});

test('the open shard gets its actions\' states without asking for a permission, and follows rebinding', () => withServer(async (s) => {
  const c = await authed(s);
  c.send({ type: 'open', shard: 'mine' });
  c.send({ type: 'watch', shard: 'mine' });
  assert.deepEqual(await c.next(), {
    type: 'state', shard: 'mine',
    values: { actions: { mic: { on: false }, phones: { on: false }, spotify: { value: 4 } } },
  });
  s.snap.value = { ...s.snap.value, output: PHONES.device.id, mic: { muted: true } };
  const next = await c.next();
  assert.deepEqual(next.values.actions, { mic: { on: true }, phones: { on: true }, spotify: { value: 4 } });
  // The user binds the microphone's action to a key: it has no state any more
  s.store.setBinding('mine', 'mic', { keys: 'f14' });
  await waitFor(() => c.inbox.some((m) => m.type === 'state' && !('mic' in m.values.actions)));
}));

test('a shard whose actions have no state watches nothing', () => withServer(async (s) => {
  s.store.setBinding('mine', 'mic', { keys: 'f14' });
  const c = await authed(s);
  c.send({ type: 'open', shard: 'mine' });
  c.send({ type: 'watch', shard: 'mine' });
  await sleep(80);
  assert.equal(s.actionStates.ready(), false, 'never read');
  assert.equal(c.inbox.filter((m) => m.type === 'state').length, 0);
}, { bind: false }));

/* ---------- panel-format.js ---------- */

const PANEL = {
  format: 2, grid: { cols: 4, rows: 1 },
  actions: [
    { id: 'mic', default: MIC },
    { id: 'sp', kind: 'value', default: SPOTIFY },
    { id: 'hp', label: 'Phones', default: PHONES },
    { id: 'vol', kind: 'value', default: { builtin: 'volume' } },
  ],
  pages: [{ id: 'p', name: 'P', buttons: [
    { id: 'a', type: 'press', action: 'mic', col: 0, row: 0, state: { action: true } },
    { id: 'b', type: 'slider', action: 'sp', col: 1, row: 0 },
    { id: 'c', type: 'toggle', actions: ['hp', 'mic'], col: 2, row: 0, state: { action: true } },
    { id: 'd', type: 'slider', action: 'vol', col: 3, row: 0 },
  ] }],
};

test('a panel keeps the PC\'s targets and "state": { "action": true }; its manifest leaves out what is this PC\'s', () => {
  const r = validatePanel(JSON.parse(JSON.stringify(PANEL)));
  assert.deepEqual(r.warnings, []);
  assert.deepEqual(r.panel.actions.map((a) => a.default), [MIC, SPOTIFY, PHONES, { builtin: 'volume' }]);
  assert.deepEqual(r.panel.pages[0].buttons.map((b) => b.state), [{ action: true }, undefined, { action: true }, undefined]);
  assert.deepEqual(connectorsOf(r.panel), [], 'following an action asks for no connector');
  const { manifest } = buildShard({ panel: r.panel, meta: { name: 'Audio' } });
  assert.deepEqual(manifest.actions.map((a) => [a.id, a.default]), [['mic', MIC], ['sp', undefined], ['hp', undefined], ['vol', { builtin: 'volume' }]]);
  assert.equal(manifest.minAppVersion, '0.8.2');
  assert.deepEqual(manifest.permissions, { state: ['volume'] }, 'only the master volume is live data');
  assert.equal(pickedHere(SPOTIFY) && pickedHere(PHONES) && !pickedHere(MIC), true);
});

test('a panel drops a target of the wrong kind and a "state" that isn\'t one', () => {
  const raw = JSON.parse(JSON.stringify(PANEL));
  raw.actions[0].default = SPOTIFY; // a button can't set a program's volume
  raw.actions[1].default = MIC; // nor a slider mute the microphone
  raw.pages[0].buttons[0].state = { action: 'yes' };
  const r = validatePanel(raw);
  assert.equal(r.panel.actions[0].default, undefined);
  assert.equal(r.panel.actions[1].default, undefined);
  assert.equal(r.panel.pages[0].buttons[0].state, undefined);
  assert.equal(r.warnings.length, 3);
  const plain = validatePanel({ ...JSON.parse(JSON.stringify(PANEL)), actions: [{ id: 'vol', kind: 'value', default: { builtin: 'volume' } }], pages: [{ id: 'p', name: 'P', buttons: [{ id: 'd', type: 'slider', action: 'vol', col: 0, row: 0 }] }] });
  assert.equal(buildShard({ panel: plain.panel, meta: { name: 'V' } }).manifest.minAppVersion, '0.7.2', 'the master volume alone still needs 0.7.2');
});
