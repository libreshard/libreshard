// Named actions end to end: the store's approvals and the user's keys, and what the server presses.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Key } = require('@nut-tree-fork/nut-js');
const { ShardStore } = require('../shard-store');
const { makeShardDir, start, closeClients, authed, waitFor } = require('./helpers');

const WINDOWS = { os: 'windows', desktop: null };
const ACTIONS = [
  { id: 'mute', label: 'Mute', default: { windows: 'f13', linux: 'f1' } },
  { id: 'talk', label: 'Talk', default: 'f14' },
  { id: 'boost', label: 'Boost' },
];

function setup() {
  const bundled = makeShardDir({ disc: { manifest: { id: 'disc', actions: ACTIONS } } });
  const user = makeShardDir({ mine: { manifest: { id: 'mine', version: '1.0.0', actions: ACTIONS, permissions: { keys: ['f20'] } } } });
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'libreshard-actions-'));
  const bindingsFile = path.join(data, 'action-bindings.json');
  const make = (opts = {}) => new ShardStore({
    dirs: [{ dir: bundled, bundled: true }, { dir: user, bundled: false }],
    installDir: user,
    stateFile: path.join(data, 'shards-state.json'),
    bindingsFile,
    system: WINDOWS,
    ...opts,
  });
  const writeManifest = (manifest) => fs.writeFileSync(path.join(user, 'mine', 'manifest.json'), JSON.stringify(manifest));
  const cleanup = () => [bundled, user, data].forEach((d) => fs.rmSync(d, { recursive: true, force: true }));
  return { bundled, user, data, bindingsFile, make, writeManifest, cleanup };
}

/* ---------- Store ---------- */

test('bundled actions are approved; a user shard waits until it is approved, then gets its defaults', () => {
  const t = setup();
  try {
    const s = t.make();
    assert.deepEqual(s.get('disc').pendingActions, []);
    assert.deepEqual(s.get('mine').pendingActions, ['mute', 'talk'], 'an action with no default has nothing to approve');
    const list = Object.fromEntries(s.publicList().map((e) => [e.id, e]));
    assert.equal(list.mine.pending, true);
    assert.deepEqual(list.mine.actions, { mute: null, talk: null, boost: null }, 'pending actions press nothing yet');
    assert.deepEqual(list.disc.actions, { mute: { keys: 'f13' }, talk: { keys: 'f14' }, boost: null });

    s.approve('mine');
    assert.deepEqual(t.make().get('mine').pendingActions, [], 'approval is saved');
    assert.deepEqual(t.make().publicList().find((e) => e.id === 'mine').actions, { mute: { keys: 'f13' }, talk: { keys: 'f14' }, boost: null });
  } finally { t.cleanup(); }
});

test('a new action or a changed default waits for approval again; the rest keep working', () => {
  const t = setup();
  try {
    const s = t.make();
    s.approve('mine');
    t.writeManifest({ id: 'mine', actions: [
      { id: 'mute', label: 'Mute', default: { windows: 'f13' } },
      { id: 'talk', label: 'Talk', default: 'ctrl+alt+delete' },
      { id: 'new', label: 'New', default: 'f15' },
    ] });
    s.load();
    assert.deepEqual(s.get('mine').pendingActions, ['talk', 'new']);
    assert.equal(s.get('mine').actionMap.get('mute').pending, false);
  } finally { t.cleanup(); }
});

test('approving on another desktop approves the defaults of that desktop', () => {
  const t = setup();
  try {
    t.make({ system: WINDOWS }).approve('mine');
    const linux = t.make({ system: { os: 'linux', desktop: 'gnome' } });
    assert.deepEqual(linux.get('mine').pendingActions, ['mute'], 'f1 on Linux was never approved; talk is f14 everywhere');
    linux.approve('mine');
    assert.deepEqual(t.make({ system: { os: 'linux', desktop: 'gnome' } }).get('mine').pendingActions, []);
  } finally { t.cleanup(); }
});

test('the user picks a key, leaves an action unassigned or restores it; each change is saved and announced', () => {
  const t = setup();
  try {
    const s = t.make();
    const events = [];
    s.on('actions', (id, actions) => events.push([id, actions]));
    s.setBinding('mine', 'mute', { keys: 'Ctrl+F1' });
    s.setBinding('mine', 'boost', { keys: 'f20' });
    s.setBinding('mine', 'talk', { none: true });
    const e = s.get('mine');
    assert.deepEqual([e.actionMap.get('mute').binding, e.actionMap.get('mute').pending], [{ keys: 'ctrl+f1' }, false], 'what the user picks needs no approval');
    assert.equal(e.actionMap.get('talk').binding, null);
    assert.deepEqual(events.at(-1), ['mine', { mute: { keys: 'ctrl+f1' }, talk: null, boost: { keys: 'f20' } }]);
    assert.deepEqual(JSON.parse(fs.readFileSync(t.bindingsFile, 'utf8')), { mine: { mute: { keys: 'ctrl+f1' }, boost: { keys: 'f20' }, talk: { none: true } } });
    assert.deepEqual(t.make().bindingsOf('mine'), { mute: { keys: 'ctrl+f1' }, boost: { keys: 'f20' }, talk: { none: true } });

    s.setBinding('mine', 'mute', null);
    assert.equal(s.get('mine').actionMap.get('mute').pending, true, 'back to the default, which was never approved');
    s.resetBindings('mine');
    assert.deepEqual(s.bindingsOf('mine'), {});
    assert.deepEqual(JSON.parse(fs.readFileSync(t.bindingsFile, 'utf8')), {});
  } finally { t.cleanup(); }
});

test('invalid bindings and unknown actions are refused without touching the file', () => {
  const t = setup();
  try {
    const s = t.make();
    assert.throws(() => s.setBinding('mine', 'nope', { keys: 'f13' }), /Unknown action/);
    assert.throws(() => s.setBinding('mine', 'mute', { keys: 'ctrl+banana' }), /Invalid key/);
    assert.throws(() => s.setBinding('mine', 'mute', 'f13'), /Invalid key/);
    assert.throws(() => s.setBinding('ghost', 'mute', { keys: 'f13' }), /Unknown shard/);
    assert.ok(!fs.existsSync(t.bindingsFile));
  } finally { t.cleanup(); }
});

test('a bindings file with invalid JSON keeps the keys already loaded', () => {
  const t = setup();
  try {
    const s = t.make();
    s.setBinding('disc', 'boost', { keys: 'f16' });
    fs.writeFileSync(t.bindingsFile, '{ nope');
    s.readBindings();
    assert.deepEqual(s.bindingsOf('disc'), { boost: { keys: 'f16' } });
    assert.equal(t.make().get('disc').actionMap.get('boost').binding, null, 'a fresh start with a broken file has no custom keys');
  } finally { t.cleanup(); }
});

test('restoring keys from a backup keeps those of actions the shard has, and replaces the rest', () => {
  const t = setup();
  try {
    const s = t.make();
    s.setBinding('disc', 'boost', { keys: 'f16' });
    const heard = [];
    s.on('actions', (id) => heard.push(id));
    s.restoreBindings('disc', { mute: { keys: 'ctrl+f2' }, gone: { keys: 'f1' }, talk: { keys: 'ctrl+banana' } });
    assert.deepEqual(s.bindingsOf('disc'), { mute: { keys: 'ctrl+f2' } });
    assert.deepEqual(s.allBindings(), { disc: { mute: { keys: 'ctrl+f2' } } });
    assert.deepEqual(heard, ['disc']);
  } finally { t.cleanup(); }
});

/* ---------- Server ---------- */

async function withServer(fn) {
  const t = setup();
  const store = t.make();
  const s = await start({ store });
  try {
    await fn({ ...s, store, t });
  } finally {
    closeClients();
    s.pairing.stop();
    await new Promise((r) => s.server.close(r));
    store.close();
    t.cleanup();
  }
}

const press = (k) => ({ t: 'press', k });
const release = (k) => ({ t: 'release', k });

test('pressing an action presses its key on this system', () => withServer(async (s) => {
  const c = await authed(s);
  c.send({ type: 'press', shard: 'disc', action: 'mute' });
  await waitFor(() => s.keyboard.events.length === 2);
  assert.deepEqual(s.keyboard.events, [press(Key.F13), release(Key.F13)]);
}));

test('the key the user picked on the PC is the one pressed, and tablets are told', () => withServer(async (s) => {
  const c = await authed(s);
  s.store.setBinding('disc', 'mute', { keys: 'ctrl+f1' });
  assert.deepEqual(await c.next(), { type: 'actions', shard: 'disc', actions: { mute: { keys: 'ctrl+f1' }, talk: { keys: 'f14' }, boost: null } });
  c.send({ type: 'press', shard: 'disc', action: 'mute' });
  await waitFor(() => s.keyboard.events.length === 4);
  assert.deepEqual(s.keyboard.events, [press(Key.LeftControl), press(Key.F1), release(Key.F1), release(Key.LeftControl)]);
}));

test('an unassigned action answers "unbound"; a pending or unknown one is denied; nothing is pressed', () => withServer(async (s) => {
  const c = await authed(s);
  c.send({ type: 'press', shard: 'disc', action: 'boost' });
  assert.deepEqual(await c.next(), { type: 'unbound', shard: 'disc', action: 'boost' });
  c.send({ type: 'press', shard: 'mine', action: 'mute' });
  assert.deepEqual(await c.next(), { type: 'denied', shard: 'mine', action: 'mute' });
  c.send({ type: 'down', shard: 'disc', action: 'nope' });
  assert.deepEqual(await c.next(), { type: 'denied', shard: 'disc', action: 'nope' });
  assert.equal(s.keyboard.events.length, 0);
}));

test('malformed action names are ignored', () => withServer(async (s) => {
  const c = await authed(s);
  for (const action of ['', 'Mute', '../mute', 'a'.repeat(81), 42, null]) c.send({ type: 'press', shard: 'disc', action });
  c.send({ type: 'press', shard: 'disc', action: 'boost' });
  assert.deepEqual(await c.next(), { type: 'unbound', shard: 'disc', action: 'boost' }, 'the first reply is to the last message');
  assert.equal(s.keyboard.events.length, 0);
}));

test('a held action is released with the keys it pressed, even after the user picked others', () => withServer(async (s) => {
  const c = await authed(s);
  c.send({ type: 'down', shard: 'disc', action: 'talk' });
  await waitFor(() => s.keyboard.events.length === 1);
  s.store.setBinding('disc', 'talk', { keys: 'f20' });
  await c.next(); // the 'actions' notice
  c.send({ type: 'up', shard: 'disc', action: 'talk' });
  await waitFor(() => s.keyboard.events.length === 2);
  assert.deepEqual(s.keyboard.events, [press(Key.F14), release(Key.F14)]);
  c.send({ type: 'up', shard: 'disc', action: 'talk' });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(s.keyboard.events.length, 2, 'an action not held has nothing to release');
}));

test('pausing releases a held action, and its later up does nothing more', () => withServer(async (s) => {
  const c = await authed(s);
  c.send({ type: 'down', shard: 'disc', action: 'talk' });
  await waitFor(() => s.keyboard.events.length === 1);
  await s.server.setPaused(true);
  assert.deepEqual(s.keyboard.events, [press(Key.F14), release(Key.F14)]);
  c.send({ type: 'down', shard: 'disc', action: 'talk' });
  c.send({ type: 'up', shard: 'disc', action: 'talk' });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(s.keyboard.events.length, 2);
}));

test('held actions are released when the tablet leaves', () => withServer(async (s) => {
  const c = await authed(s);
  s.store.setBinding('disc', 'boost', { keys: 'f9' });
  await c.next(); // the 'actions' notice
  c.send({ type: 'down', shard: 'disc', action: 'mute' });
  c.send({ type: 'down', shard: 'disc', action: 'talk' });
  c.send({ type: 'down', shard: 'disc', action: 'boost' });
  await waitFor(() => s.keyboard.events.length === 3);
  c.ws.close();
  await waitFor(() => s.keyboard.events.length === 6);
  assert.deepEqual(s.keyboard.events.slice(3).map((e) => e.t), ['release', 'release', 'release']);
}));

test('a shard limited to apps is blocked for actions too, with the action\'s keys in the notice', () => {
  const t = setup();
  t.writeManifest({ id: 'mine', apps: ['photoshop'], actions: ACTIONS });
  return (async () => {
    const store = t.make();
    store.approve('mine');
    const { fakeFocus } = require('./helpers');
    const s = await start({ store, focus: fakeFocus({ ok: false, reason: 'wrong-app', active: 'Spotify' }) });
    try {
      const c = await authed(s);
      c.send({ type: 'press', shard: 'mine', action: 'mute' });
      const m = await c.next();
      assert.equal(m.type, 'blocked');
      assert.equal(m.keys, 'f13');
      assert.equal(s.keyboard.events.length, 0);
    } finally {
      closeClients();
      s.pairing.stop();
      await new Promise((r) => s.server.close(r));
      store.close();
      t.cleanup();
    }
  })();
});
