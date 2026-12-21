// Shards that use connectors (0.8): actions bound to a connector's action (actions.js), approving
// the connectors a shard reads (manifest.js, shard-store.js), the server running them and sending
// their state (server.js) and the hub between the server and the connectors (connectors/hub.js)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const {
  validateActions, cleanConnector, connectorFits, fitsKind, mapRange, bindingKey, resolveActions, publicActions, valueFits,
} = require('../actions');
const { validateManifest } = require('../manifest');
const { ShardStore } = require('../shard-store');
const { validateConnector } = require('../connectors/manifest');
const { createConnectorHub } = require('../connectors/hub');
const { makeShardDir, start, closeClients, authed, waitFor } = require('./helpers');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const WINDOWS = { os: 'windows', desktop: null };

const { manifest: OBS } = validateConnector({
  id: 'obs', type: 'connector', name: 'OBS', version: '1.0.0',
  state: [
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
const obsAction = (id) => OBS.actions.find((a) => a.id === id);

/* ---------- actions.js ---------- */

test('a shard\'s default can be a connector\'s action; params are left to the PC', () => {
  const { errors, actions } = validateActions([
    { id: 'rec', label: 'Record', default: { connector: 'obs', action: 'record.toggle' } },
    { id: 'game', label: 'Game', default: { connector: 'obs', action: 'scene', value: 'Game' } },
    { id: 'scene', label: 'Scene', kind: 'value', options: true, default: { connector: 'obs', action: 'scene' } },
    { id: 'vol', label: 'Volume', kind: 'value', default: { connector: 'obs', action: 'volume' } },
  ]);
  assert.deepEqual(errors, []);
  assert.deepEqual(actions.map((a) => a.default), [
    { connector: 'obs', action: 'record.toggle' },
    { connector: 'obs', action: 'scene', value: 'Game' },
    { connector: 'obs', action: 'scene' },
    { connector: 'obs', action: 'volume' },
  ]);
  assert.equal(actions[2].options, true);
  assert.equal(actions[2].min, undefined, 'an action with options has no range');
  for (const bad of [
    { default: { connector: 'obs', action: 'volume', params: { input: 'Mic' } } },
    { default: { connector: 'OBS!', action: 'x' } },
    { default: { connector: 'obs', action: 'x', extra: 1 } },
    { default: { connector: 'obs', action: 'x', value: 'a\nb' } },
    { kind: 'value', default: { connector: 'obs', action: 'scene', value: 'Game' } },
    { kind: 'value', options: true, default: { builtin: 'volume' } },
    { kind: 'value', options: true, min: 0 },
    { options: true },
    { kind: 'value', options: 'scenes' },
  ]) {
    const r = validateActions([{ id: 'x', label: 'X', ...bad }]);
    assert.equal(r.actions.length, 0, JSON.stringify(bad));
    assert.equal(r.errors.length, 1, JSON.stringify(bad));
  }
});

test('connector bindings: cleaned, kept apart by what they do, and fitted to the connector\'s action', () => {
  assert.deepEqual(cleanConnector({ connector: 'obs', action: 'volume', params: { input: 'Mic' }, value: 0.5 }), { connector: 'obs', action: 'volume', params: { input: 'Mic' }, value: 0.5 });
  for (const bad of [
    null, [], { connector: 'obs' }, { connector: 'obs', action: 'x', params: [] }, { connector: 'obs', action: 'x', params: { input: '' } },
    { connector: 'obs', action: 'x', params: { a: '1', b: '2', c: '3', d: '4', e: '5', f: '6' } },
    { connector: 'obs', action: 'x', value: 'x'.repeat(201) }, { connector: 'obs', action: 'x', value: Infinity }, { connector: 'obs', action: 'x', value: true },
  ]) assert.equal(cleanConnector(bad), null, JSON.stringify(bad));
  const keys = [
    { connector: 'obs', action: 'scene', value: 'Game' }, { connector: 'obs', action: 'scene', value: 'Chat' },
    { connector: 'obs', action: 'volume', params: { input: 'Mic' } }, { connector: 'obs', action: 'volume', params: { input: 'Desk' } },
  ].map(bindingKey);
  assert.equal(new Set(keys).size, 4);

  const trigger = { kind: 'keys' };
  const slider = { kind: 'value', min: 0, max: 100, step: 1 };
  const picker = { kind: 'value', options: true };
  const fits = (action, b) => connectorFits(action, { connector: 'obs', ...b }, obsAction(b.action));
  assert.equal(fits(trigger, { action: 'record.toggle' }), true);
  assert.equal(fits(trigger, { action: 'record.toggle', value: 1 }), false, 'a trigger takes no value');
  assert.equal(fits(trigger, { action: 'scene', value: 'Game' }), true, 'a button picks a fixed scene');
  assert.equal(fits(trigger, { action: 'scene' }), false, 'without one it would pick nothing');
  assert.equal(fits(trigger, { action: 'volume', value: 0.5, params: { input: 'Mic' } }), true);
  assert.equal(fits(trigger, { action: 'volume', value: 5, params: { input: 'Mic' } }), false, 'out of range');
  assert.equal(fits(slider, { action: 'volume', params: { input: 'Mic' } }), true);
  assert.equal(fits(slider, { action: 'volume' }), false, 'its param is missing');
  assert.equal(fits(slider, { action: 'volume', params: { input: 'Mic', other: 'x' } }), false);
  assert.equal(fits(slider, { action: 'scene' }), false, 'numbers can\'t pick a scene');
  assert.equal(fits(picker, { action: 'scene' }), true);
  assert.equal(fits(picker, { action: 'volume', params: { input: 'Mic' } }), false);
  assert.equal(connectorFits(trigger, { connector: 'obs', action: 'ghost' }, null), false);

  assert.equal(fitsKind('keys', { connector: 'obs', action: 'scene', value: 'Game' }), true);
  assert.equal(fitsKind('value', { connector: 'obs', action: 'scene', value: 'Game' }), false);
  assert.equal(fitsKind('value', { connector: 'obs', action: 'scene' }, true), true);
  assert.equal(fitsKind('value', { builtin: 'volume' }, true), false, 'the volume takes numbers, not texts');
  assert.equal(valueFits(picker, 'Game'), true);
  assert.equal(valueFits(picker, 5), false);
});

test('a slider\'s value goes onto the connector\'s range, on its steps', () => {
  const slider = { min: 0, max: 100, step: 1 };
  const to = obsAction('volume');
  assert.equal(mapRange(slider, to, 0), 0);
  assert.equal(mapRange(slider, to, 30), 0.3);
  assert.equal(mapRange(slider, to, 100), 1);
  assert.equal(mapRange(slider, { min: -10, max: 10, step: 5 }, 60), 0);
  assert.equal(mapRange(slider, { min: -10, max: 10, step: 5 }, 70), 5, 'the nearest step');
  assert.equal(mapRange({ min: 0, max: 10, step: 1 }, to, 3), 0.3);
});

test('an action bound to a connector that isn\'t there does nothing, and the tablet sees it unassigned', () => {
  const { actions } = validateActions([{ id: 'rec', label: 'Record', default: { connector: 'obs', action: 'record.toggle' } }]);
  const resolve = (has) => resolveActions(actions, { system: WINDOWS, approveAll: true, hasConnector: () => has });
  assert.deepEqual(publicActions(resolve(true)), { rec: { connector: 'obs' } });
  assert.equal(resolve(false)[0].unavailable, true);
  assert.deepEqual(publicActions(resolve(false)), { rec: null });
});

/* ---------- manifest.js ---------- */

test('permissions.connectors: a short list of connector ids', () => {
  const base = { id: 'mine', name: 'Mine' };
  assert.deepEqual(validateManifest({ ...base, permissions: { connectors: ['obs', 'obs', 'twitch'] } }).manifest.connectors, ['obs', 'twitch']);
  assert.deepEqual(validateManifest(base).manifest.connectors, []);
  for (const bad of ['obs', ['OBS'], [1], Array.from({ length: 11 }, (_, i) => 'c' + i)]) {
    assert.equal(validateManifest({ ...base, permissions: { connectors: bad } }).ok, false, JSON.stringify(bad));
  }
});

/* ---------- Store ---------- */

const SHARD_ACTIONS = [
  { id: 'rec', label: 'Record', default: { connector: 'obs', action: 'record.toggle' } },
  { id: 'game', label: 'Game', default: { connector: 'obs', action: 'scene', value: 'Game' } },
  { id: 'scene', label: 'Scene', kind: 'value', options: true, default: { connector: 'obs', action: 'scene' } },
  { id: 'mic', label: 'Mic', kind: 'value' },
  { id: 'mute', label: 'Mute', default: 'f13' },
];

function setup({ manifest = {}, has = () => true } = {}) {
  const user = makeShardDir({ mine: { manifest: { id: 'mine', version: '1.0.0', actions: SHARD_ACTIONS, permissions: { connectors: ['obs'] }, ...manifest } } });
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'libreshard-conn-'));
  const store = new ShardStore({
    dirs: [{ dir: user, bundled: false }], installDir: user, system: WINDOWS, hasConnector: (id) => has(id),
    stateFile: path.join(data, 'shards-state.json'), bindingsFile: path.join(data, 'action-bindings.json'),
  });
  const cleanup = () => { store.close(); [user, data].forEach((d) => fs.rmSync(d, { recursive: true, force: true })); };
  return { store, cleanup, user };
}

test('the connectors a shard reads wait for approval, like its keys; an update that adds one waits again', () => {
  const t = setup();
  try {
    const e = () => t.store.get('mine');
    assert.deepEqual([e().connectors, e().pendingConnectors], [[], ['obs']]);
    assert.equal(t.store.publicList()[0].pending, true);
    t.store.approve('mine');
    assert.deepEqual([e().connectors, e().pendingConnectors], [['obs'], []]);
    assert.deepEqual(t.store.publicList()[0].connectors, ['obs']);
    fs.writeFileSync(path.join(t.user, 'mine', 'manifest.json'), JSON.stringify({ id: 'mine', version: '1.0.1', actions: SHARD_ACTIONS, permissions: { connectors: ['obs', 'twitch'] } }));
    t.store.load();
    assert.deepEqual([e().connectors, e().pendingConnectors], [['obs'], ['twitch']]);
  } finally { t.cleanup(); }
});

test('the store takes connector bindings that fit the action\'s kind, and follows connectors coming and going', () => {
  let has = true;
  const t = setup({ has: () => has });
  try {
    t.store.approve('mine');
    t.store.setBinding('mine', 'mic', { connector: 'obs', action: 'volume', params: { input: 'Mic' } });
    t.store.setBinding('mine', 'mute', { connector: 'obs', action: 'scene', value: 'Chat' });
    assert.throws(() => t.store.setBinding('mine', 'mic', { connector: 'obs', action: 'volume', value: 0.5 }), /can't do that/, 'a slider gives the value itself');
    const pub = () => t.store.publicList()[0].actions;
    assert.deepEqual(pub().mute, { connector: 'obs' });
    const heard = [];
    t.store.on('actions', (id, actions) => heard.push([id, actions.rec]));
    has = false;
    t.store.connectorsChanged();
    assert.deepEqual(heard, [['mine', null]]);
    assert.equal(t.store.get('mine').actionMap.get('rec').unavailable, true);
    assert.equal(pub().mute, null);
    t.store.connectorsChanged();
    assert.equal(heard.length, 1, 'nothing changed, nothing said');
  } finally { t.cleanup(); }
});

/* ---------- Server ---------- */

function fakeHub({ answer = { ok: true } } = {}) {
  const watchers = new Set();
  const hub = {
    present: true, answer, calls: [], state: { scene: 'Game', scenes: ['Game', 'Chat'] }, status: 'connected', watchers,
    has: (id) => hub.present && id === 'obs',
    name: (id) => (id === 'obs' ? 'OBS' : id),
    action: (id, a) => (id === 'obs' ? obsAction(a) || null : null),
    invoke: async (id, action, opts) => { hub.calls.push([id, action, opts]); return hub.answer; },
    values: (ids) => ({
      connectors: Object.fromEntries(ids.map((i) => [i, i === 'obs' ? hub.state : {}])),
      connectorStatus: Object.fromEntries(ids.map((i) => [i, i === 'obs' ? hub.status : 'missing'])),
    }),
    watch: (ids, cb) => { const w = { ids, cb }; watchers.add(w); return () => watchers.delete(w); },
    emit: () => { for (const w of watchers) w.cb(); },
  };
  return hub;
}

async function withServer(fn, { approve = true, hub = fakeHub(), liveData = null } = {}) {
  const t = setup({ has: (id) => hub.has(id) });
  if (approve) t.store.approve('mine');
  const s = await start({ store: t.store, connectors: hub, liveData });
  try {
    await fn({ ...s, store: t.store, hub });
  } finally {
    closeClients();
    s.pairing.stop();
    await new Promise((r) => s.server.close(r));
    t.cleanup();
  }
}

const press = (action) => ({ type: 'press', shard: 'mine', action });
const set = (action, value) => ({ type: 'set', shard: 'mine', action, value });

test('a button bound to a connector runs its action once, with its fixed value and params', () => withServer(async (s) => {
  const c = await authed(s);
  c.send(press('rec'));
  c.send({ type: 'down', shard: 'mine', action: 'game' });
  c.send({ type: 'up', shard: 'mine', action: 'game' });
  await waitFor(() => s.hub.calls.length === 2);
  await sleep(30);
  assert.deepEqual(s.hub.calls, [
    ['obs', 'record.toggle', { value: undefined, params: undefined }],
    ['obs', 'scene', { value: 'Game', params: undefined }],
  ]);
  assert.equal(s.keyboard.events.length, 0, 'no key is pressed');
  assert.equal(c.inbox.length, 0);
}));

test('a value action sends its text, or its number onto the connector\'s range', () => withServer(async (s) => {
  s.store.setBinding('mine', 'mic', { connector: 'obs', action: 'volume', params: { input: 'Mic' } });
  const c = await authed(s);
  c.send(set('scene', 'Chat'));
  await waitFor(() => s.hub.calls.length === 1);
  c.send(set('mic', 30));
  await waitFor(() => s.hub.calls.length === 2);
  c.send(set('mic', '25'));
  await waitFor(() => s.hub.calls.length === 3);
  assert.deepEqual(s.hub.calls, [
    ['obs', 'scene', { value: 'Chat', params: undefined }],
    ['obs', 'volume', { value: 0.3, params: { input: 'Mic' } }],
    ['obs', 'volume', { value: 0.25, params: { input: 'Mic' } }],
  ]);
  for (const v of ['a\u0007b', 'x'.repeat(201), 150]) c.send(set(v === 150 ? 'mic' : 'scene', v));
  c.send(press('scene'));
  await sleep(60);
  assert.equal(s.hub.calls.length, 3, 'nothing else went: bad text, out of range, a value action pressed');
}));

test('the tablet hears when a connector is missing or its action failed', async () => {
  const hub = fakeHub({ answer: { ok: false, reason: 'notRunning' } });
  await withServer(async (s) => {
    const c = await authed(s);
    c.send(press('rec'));
    assert.deepEqual(await c.next(), { type: 'error', code: 'connector-failed', name: 'OBS', reason: 'notRunning' });
    hub.present = false;
    c.send(press('rec'));
    assert.deepEqual(await c.next(), { type: 'error', code: 'connector-missing', name: 'OBS' });
    c.send(set('scene', 'Chat'));
    assert.deepEqual(await c.next(), { type: 'error', code: 'connector-missing', name: 'OBS' });
    assert.equal(hub.calls.length, 1);
  }, { hub });
});

test('a shard watching gets the state of the connectors it may read, as it changes', () => withServer(async (s) => {
  const c = await authed(s);
  c.send({ type: 'open', shard: 'mine' });
  c.send({ type: 'watch', shard: 'mine' });
  assert.deepEqual(await c.next(), { type: 'state', shard: 'mine', values: { connectors: { obs: { scene: 'Game', scenes: ['Game', 'Chat'] } }, connectorStatus: { obs: 'connected' } } });
  s.hub.state = { scene: 'Chat', scenes: ['Game', 'Chat'] };
  s.hub.emit();
  s.hub.status = 'disconnected';
  s.hub.emit();
  const m = await c.next();
  assert.deepEqual(m.values, { connectors: { obs: { scene: 'Chat', scenes: ['Game', 'Chat'] } }, connectorStatus: { obs: 'disconnected' } }, 'a burst ends with the latest');
  c.send({ type: 'open', shard: null });
  await waitFor(() => s.hub.watchers.size === 0);
}));

test('a shard whose connectors wait for approval reads nothing', () => withServer(async (s) => {
  const c = await authed(s);
  c.send({ type: 'open', shard: 'mine' });
  c.send({ type: 'watch', shard: 'mine' });
  await sleep(50);
  assert.equal(c.inbox.length, 0);
  assert.equal(s.hub.watchers.size, 0);
  s.store.approve('mine');
  c.send({ type: 'watch', shard: 'mine' });
  let m = await c.next();
  while (m.type !== 'state') m = await c.next(); // shards-changed and the like come first
  assert.deepEqual(m.values.connectorStatus, { obs: 'connected' });
}, { approve: false }));

/* ---------- connectors/hub.js ---------- */

test('the hub: connectors there and on, their actions, their state and status, and who to tell', async () => {
  const entries = [{ id: 'obs', enabled: true, manifest: OBS }, { id: 'off', enabled: false, manifest: { ...OBS, id: 'off', name: 'Off' } }];
  const store = { get: (id) => entries.find((e) => e.id === id) || null };
  const host = new EventEmitter();
  host.state = (id) => (id === 'obs' ? { scene: 'Game' } : {});
  host.status = () => ({ status: 'connected', message: '' });
  host.invoke = async (...args) => ({ ok: true, args });
  const hub = createConnectorHub({ store, host });
  assert.deepEqual([hub.has('obs'), hub.has('off'), hub.has('ghost')], [true, false, false]);
  assert.equal(hub.name('obs'), 'OBS');
  assert.equal(hub.action('obs', 'scene').options, 'scenes');
  assert.equal(hub.action('obs', 'ghost'), null);
  assert.deepEqual(await hub.invoke('off', 'scene', {}), { ok: false, reason: 'missing' });
  assert.deepEqual((await hub.invoke('obs', 'scene', { value: 'Game' })).args, ['obs', 'scene', { value: 'Game' }]);
  assert.deepEqual(hub.values(['obs', 'off', 'ghost']), {
    connectors: { obs: { scene: 'Game' }, off: {}, ghost: {} },
    connectorStatus: { obs: 'connected', off: 'disabled', ghost: 'missing' },
  });
  let heard = 0;
  const stop = hub.watch(['obs'], () => heard++);
  host.emit('state', 'obs', {});
  host.emit('status', 'other', {});
  hub.changed();
  assert.equal(heard, 2, 'its own connector and a change of the list');
  stop();
  host.emit('state', 'obs', {});
  assert.equal(heard, 2);
  hub.close();
  assert.equal(host.listenerCount('state'), 0);
});
