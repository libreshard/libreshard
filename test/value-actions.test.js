// Value actions (0.7.2): a number from the tablet sets one of the PC's own targets, such as the
// master volume. The action's checks, the store's bindings, the server's "set", the Linux volume
// tools, and the editor's slider and live text in panel-format.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { validateActions, valueFits, toPercent, fitsKind, resolveActions, publicActions, cleanBinding } = require('../actions');
const { ShardStore } = require('../shard-store');
const { createLinuxVolume } = require('../live/volume-linux');
const { validatePanel, buildShard, liveKinds, actionLabels } = require('../panel-format');
const { makeShardDir, start, closeClients, authed, waitFor, fakeFocus } = require('./helpers');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const WINDOWS = { os: 'windows', desktop: null };

/* ---------- actions.js ---------- */

test('a value action gets its range (0–100 by 1 when left out) and only a builtin target as default', () => {
  const { errors, actions } = validateActions([
    { id: 'vol', label: 'Volume', kind: 'value', default: { builtin: 'volume' } },
    { id: 'pan', label: 'Pan', kind: 'value', min: -1, max: 1, step: 0.1 },
  ]);
  assert.deepEqual(errors, []);
  assert.deepEqual(actions.map((a) => [a.id, a.min, a.max, a.step, a.default]), [
    ['vol', 0, 100, 1, { builtin: 'volume' }],
    ['pan', -1, 1, 0.1, undefined],
  ]);
  for (const bad of [
    { min: 10, max: 10 }, { min: 'a' }, { step: 0 }, { step: 200 }, { max: 1e7 }, { max: Infinity },
    { default: 'f13' }, { default: { builtin: 'brightness' } }, { default: { builtin: 'volume', extra: 1 } },
  ]) {
    const r = validateActions([{ id: 'x', label: 'X', kind: 'value', ...bad }]);
    assert.equal(r.actions.length, 0, JSON.stringify(bad));
    assert.equal(r.errors.length, 1, JSON.stringify(bad));
  }
});

test('a value fits when it is in range and on a step; it maps onto 0–100', () => {
  const a = { min: -1, max: 1, step: 0.1 };
  for (const v of [-1, -0.3, 0, 0.7, 1]) assert.equal(valueFits(a, v), true, String(v));
  for (const v of [-1.1, 1.01, 0.05, NaN, Infinity, '0.5', null]) assert.equal(valueFits(a, v), false, String(v));
  assert.equal(valueFits({ min: 0, max: 10, step: 3 }, 10), true, 'the maximum always fits');
  assert.equal(toPercent(a, -1), 0);
  assert.equal(toPercent(a, 0), 50);
  assert.equal(toPercent(a, 1), 100);
  assert.equal(toPercent({ min: 0, max: 100, step: 1 }, 37), 37);
});

test('a builtin binding only serves value actions, and value actions take nothing else', () => {
  assert.equal(fitsKind('value', { builtin: 'volume' }), true);
  assert.equal(fitsKind('value', { keys: 'f13' }), false);
  assert.equal(fitsKind('keys', { builtin: 'volume' }), false);
  assert.equal(fitsKind(undefined, { keys: 'f13' }), true);
  assert.deepEqual(cleanBinding({ builtin: 'volume' }), { builtin: 'volume' });
  assert.equal(cleanBinding({ builtin: 'fans' }), null);

  const { actions } = validateActions([{ id: 'vol', label: 'Volume', kind: 'value', default: { builtin: 'volume' } }]);
  const resolve = (own) => resolveActions(actions, { system: WINDOWS, bindings: new Map(own ? [['vol', own]] : []), approveAll: true });
  assert.deepEqual(publicActions(resolve()), { vol: { builtin: 'volume' } });
  const [kept] = resolve({ keys: 'f13' });
  assert.equal(kept.binding, null, 'keys saved for it (it used to be another kind) do nothing');
  assert.deepEqual([kept.min, kept.max, kept.step], [0, 100, 1]);
});

/* ---------- Store and server ---------- */

const VALUE_ACTIONS = [
  { id: 'vol', label: 'Volume', kind: 'value', default: { builtin: 'volume' } },
  { id: 'half', label: 'Half', kind: 'value', min: 0, max: 50, step: 10, default: { builtin: 'volume' } },
  { id: 'free', label: 'Free', kind: 'value' },
  { id: 'mute', label: 'Mute', default: 'f13' },
];

function setup(manifest = {}) {
  const user = makeShardDir({ mine: { manifest: { id: 'mine', version: '1.0.0', actions: VALUE_ACTIONS, ...manifest } } });
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'libreshard-value-'));
  const store = new ShardStore({
    dirs: [{ dir: user, bundled: false }], installDir: user, system: WINDOWS,
    stateFile: path.join(data, 'shards-state.json'), bindingsFile: path.join(data, 'action-bindings.json'),
  });
  const cleanup = () => { store.close(); [user, data].forEach((d) => fs.rmSync(d, { recursive: true, force: true })); };
  return { store, cleanup };
}

test('the store refuses a binding that the action can\'t use', () => {
  const t = setup();
  try {
    assert.throws(() => t.store.setBinding('mine', 'vol', { keys: 'f13' }), /can't do that/);
    assert.throws(() => t.store.setBinding('mine', 'mute', { builtin: 'volume' }), /can't do that/);
    t.store.setBinding('mine', 'free', { builtin: 'volume' });
    assert.deepEqual(t.store.get('mine').actionMap.get('free').binding, { builtin: 'volume' });
    assert.equal(t.store.get('mine').actionMap.get('vol').pending, true, 'a builtin default is approved like a key');
    t.store.approve('mine');
    assert.equal(t.store.get('mine').actionMap.get('vol').pending, false);
  } finally { t.cleanup(); }
});

// A target that records the levels it gets; `wait` ms per call, and its answer
function fakeTarget({ wait = 0, answer = { ok: true } } = {}) {
  const levels = [];
  return { levels, fn: async (level) => { levels.push(level); if (wait) await sleep(wait); if (answer instanceof Error) throw answer; return answer; } };
}

async function withServer(fn, { manifest, approve = true, targets, serverOpts = {} } = {}) {
  const t = setup(manifest);
  if (approve) t.store.approve('mine');
  const refreshed = [];
  const liveData = { watch: () => () => {}, values: () => ({}), cover: () => null, refresh: (kind) => refreshed.push(kind) };
  const s = await start({ store: t.store, targets, liveData, ...serverOpts });
  try {
    await fn({ ...s, store: t.store, refreshed });
  } finally {
    closeClients();
    s.pairing.stop();
    await new Promise((r) => s.server.close(r));
    t.cleanup();
  }
}

const set = (action, value) => ({ type: 'set', shard: 'mine', action, value });

test('"set" sends the value to its target on the 0–100 scale; a burst ends with the latest, and live data is read again', () => {
  const target = fakeTarget({ wait: 40 });
  return withServer(async (s) => {
    const c = await authed(s);
    c.send(set('vol', 10));
    await waitFor(() => target.levels.length === 1);
    for (const v of [20, 30, 40, 50, 60]) c.send(set('vol', v));
    c.send(set('half', 20));
    await waitFor(() => target.levels.length >= 3 && target.levels.at(-1) === 40);
    await sleep(120);
    assert.equal(target.levels[0], 10);
    assert.ok(target.levels.length <= 4, 'values sent while one was being set were merged: ' + target.levels);
    assert.deepEqual(target.levels.slice(-2), [60, 40], 'the latest volume, then the other action (20 of 0–50)');
    assert.ok(s.refreshed.length >= 2 && s.refreshed.every((k) => k === 'volume'));
    assert.equal(c.inbox.length, 0, 'nothing to tell the tablet');
  }, { targets: { volume: target.fn } });
});

test('a half-range action maps its maximum to 100 %', () => {
  const target = fakeTarget();
  return withServer(async (s) => {
    const c = await authed(s);
    c.send(set('half', 50));
    await waitFor(() => target.levels.length === 1);
    assert.deepEqual(target.levels, [100]);
  }, { targets: { volume: target.fn } });
});

test('a value out of range or off its steps is ignored; an unassigned one says so, once a second', () => {
  const target = fakeTarget();
  return withServer(async (s) => {
    const c = await authed(s);
    for (const v of [-1, 101, 12.5]) c.send(set('vol', v));
    c.send(set('half', 15));
    for (const v of ['loud', '', null, NaN]) c.send(set('vol', v));
    c.send(set('free', 10));
    assert.deepEqual(await c.next(), { type: 'unbound', shard: 'mine', action: 'free', value: true });
    for (const v of [20, 30]) c.send(set('free', v));
    await sleep(80);
    assert.equal(c.inbox.length, 0, 'a slider moving on an unassigned action is told once a second');
    assert.deepEqual(target.levels, []);
    assert.equal(s.keyboard.events.length, 0);
  }, { targets: { volume: target.fn } });
});

test('setting a key action or an unknown one is denied, and nothing is pressed', async () => {
  for (const action of ['mute', 'nope']) {
    const target = fakeTarget();
    await withServer(async (s) => {
      const c = await authed(s);
      c.send(set(action, 10));
      assert.deepEqual(await c.next(), { type: 'denied', shard: 'mine', action });
      c.send(set(action, 20));
      await sleep(80);
      assert.equal(c.inbox.length, 0, 'once a second');
      assert.deepEqual(target.levels, []);
      assert.equal(s.keyboard.events.length, 0);
    }, { targets: { volume: target.fn } });
  }
});

test('a value action waiting for approval is denied', () => {
  const target = fakeTarget();
  return withServer(async (s) => {
    const c = await authed(s);
    c.send(set('vol', 10));
    assert.deepEqual(await c.next(), { type: 'denied', shard: 'mine', action: 'vol' });
    assert.deepEqual(target.levels, []);
  }, { approve: false, targets: { volume: target.fn } });
});

test('a paused PC sets nothing', () => {
  const target = fakeTarget();
  return withServer(async (s) => {
    const c = await authed(s);
    await s.server.setPaused(true);
    await c.next();
    c.send(set('vol', 10));
    await sleep(80);
    assert.deepEqual(target.levels, []);
    await s.server.setPaused(false);
    await c.next();
    c.send(set('vol', 20));
    await waitFor(() => target.levels.length === 1);
  }, { targets: { volume: target.fn } });
});

test('a target that fails or is missing is told to the tablet, at most once a second', async () => {
  const failing = fakeTarget({ answer: { ok: false, reason: 'no-device' } });
  await withServer(async (s) => {
    const c = await authed(s);
    c.send(set('vol', 10));
    assert.deepEqual(await c.next(), { type: 'error', code: 'set-failed', reason: 'no-device' });
    c.send(set('vol', 20));
    await waitFor(() => failing.levels.length === 2);
    await sleep(50);
    assert.equal(c.inbox.length, 0, 'the second failure within a second is not told again');
    assert.deepEqual(s.refreshed, []);
  }, { targets: { volume: failing.fn } });

  const throwing = fakeTarget({ answer: new Error('COM') });
  await withServer(async (s) => {
    const c = await authed(s);
    c.send(set('vol', 10));
    assert.deepEqual(await c.next(), { type: 'error', code: 'set-failed', reason: 'failed' });
  }, { targets: { volume: throwing.fn } });

  await withServer(async (s) => {
    const c = await authed(s);
    c.send(set('vol', 10));
    assert.deepEqual(await c.next(), { type: 'error', code: 'set-failed', reason: 'unavailable' });
  });
});

test('a shard limited to apps sets nothing while another app is in front', () => {
  const target = fakeTarget();
  return withServer(async (s) => {
    const c = await authed(s);
    c.send(set('vol', 10));
    assert.equal((await c.next()).type, 'blocked');
    c.send(set('vol', 20));
    await sleep(80);
    assert.equal(c.inbox.length, 0, 'one notice a second');
    assert.deepEqual(target.levels, []);
  }, { manifest: { apps: ['photoshop'] }, targets: { volume: target.fn }, serverOpts: { focus: fakeFocus({ ok: false, reason: 'wrong-app', active: 'Spotify' }) } });
});

/* ---------- Linux volume ---------- */

test('on Linux the volume is set with the tool that reads it, capped at 100 %', async () => {
  const calls = [];
  const fake = (tools) => async (cmd, args) => {
    calls.push([cmd, ...args]);
    if (!tools.includes(cmd)) throw new Error('not found');
    if (args[0] === 'get-volume') return 'Volume: 0.40\n';
    if (args[0] === 'get-sink-volume') return 'Volume: front-left: 26214 /  40% / -23.87 dB';
    if (args[0] === 'get-sink-mute') return 'Mute: no';
    return '';
  };
  const wp = createLinuxVolume({ run: fake(['wpctl']) });
  assert.deepEqual(await wp.set(55), { ok: true });
  assert.deepEqual(calls.at(-1), ['wpctl', 'set-volume', '-l', '1.0', '@DEFAULT_AUDIO_SINK@', '0.55']);
  await wp.set(140);
  assert.deepEqual(calls.at(-1).at(-1), '1.00');

  const pa = createLinuxVolume({ run: fake(['pactl']) });
  assert.deepEqual(await pa.set(33.4), { ok: true });
  assert.deepEqual(calls.at(-1), ['pactl', 'set-sink-volume', '@DEFAULT_SINK@', '33%']);

  assert.deepEqual(await createLinuxVolume({ run: fake([]) }).set(50), { ok: false, reason: 'unavailable' });
  const broken = createLinuxVolume({ run: async (cmd, args) => { if (args[0] === 'set-volume') throw new Error('no sink'); return 'Volume: 0.40'; } });
  assert.deepEqual(await broken.set(50), { ok: false, reason: 'failed' });
});

/* ---------- Panels ---------- */

const slider = (extra = {}) => ({ id: 'b1', col: 0, row: 0, type: 'slider', action: 'v', label: '{volume}%', ...extra });
const panel = (buttons, actions = [{ id: 'v', kind: 'value', default: { builtin: 'volume' } }, { id: 'k', default: 'f13' }]) => ({
  format: 2, grid: { cols: 4, rows: 2 }, actions, pages: [{ id: 'p1', name: 'Main', buttons }],
});

test('a slider sets a value action; buttons and sliders can\'t run each other\'s actions', () => {
  const ok = validatePanel(panel([slider(), { id: 'b2', col: 1, row: 0, type: 'press', action: 'k' }]));
  assert.deepEqual(ok.warnings, []);
  assert.deepEqual(ok.panel.actions, [{ id: 'v', kind: 'value', default: { builtin: 'volume' } }, { id: 'k', default: 'f13' }]);
  assert.equal(ok.panel.pages[0].buttons[0].type, 'slider');

  const crossed = validatePanel(panel([slider({ action: 'k' }), { id: 'b2', col: 1, row: 0, type: 'press', action: 'v' }]));
  assert.deepEqual(crossed.panel.pages[0].buttons.map((b) => b.type), ['none', 'none']);
  assert.equal(crossed.warnings.length, 2);

  const badDefault = validatePanel(panel([slider()], [{ id: 'v', kind: 'value', default: 'f13' }]));
  assert.equal(badDefault.warnings.length, 1);
  assert.equal(badDefault.panel.actions[0].default, undefined, 'left for the PC to assign');
  assert.equal(validatePanel(panel([slider({ tapSound: 'click' })])).panel.pages[0].buttons[0].tapSound, undefined);
});

test('live text and sliders ask for the data they show, and need LibreShard 0.7.2', () => {
  const live = validatePanel(panel([
    slider(),
    { id: 'b2', col: 1, row: 0, type: 'label', label: 'CPU {cpu}% · RAM {ram}%' },
    { id: 'b3', col: 2, row: 0, type: 'toggle', actions: ['k', 'k'], label: 'Play', alt: { label: '{media.title} — {media.artist}' } },
    { id: 'b4', col: 3, row: 0, type: 'label', label: '{app} {nothing} {media.album}' },
  ])).panel;
  assert.deepEqual(liveKinds(live), ['volume', 'media', 'system', 'app']);
  const { manifest } = buildShard({ panel: live, meta: { name: 'Live' } });
  assert.equal(manifest.minAppVersion, '0.7.2');
  assert.deepEqual(manifest.permissions, { state: ['volume', 'media', 'system', 'app'] });
  assert.deepEqual(manifest.actions.find((a) => a.id === 'v'), { id: 'v', label: 'Slider', kind: 'value', default: { builtin: 'volume' } },
    'a slider whose text is only live data is named after what it is');

  const plain = validatePanel(panel([{ id: 'b2', col: 1, row: 0, type: 'press', action: 'k', label: 'Mute {x}' }])).panel;
  const built = buildShard({ panel: plain, meta: { name: 'Plain' } }).manifest;
  assert.equal(built.minAppVersion, '0.7.0');
  assert.equal(built.permissions, undefined);

  // A slider whose action sets no volume asks for nothing (it has nothing to follow)
  const unset = validatePanel(panel([slider({ label: 'Gain' })], [{ id: 'v', kind: 'value' }])).panel;
  assert.deepEqual(liveKinds(unset), []);
  assert.equal(buildShard({ panel: unset, meta: { name: 'Gain' } }).manifest.minAppVersion, '0.7.2');
  assert.deepEqual(actionLabels(validatePanel(panel([slider({ label: 'Music {volume}%' })])).panel), { v: 'Music' });
});
