// Named actions end to end: the store's approvals and the user's keys, and what the server presses.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Key } = require('@nut-tree-fork/nut-js');
const { ShardStore } = require('../shard-store');
const { makeShardDir, start, closeClients, authed, connect, waitFor } = require('./helpers');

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

test('pruneBindings forgets what was picked for actions the shard no longer has, and nothing else', () => {
  const t = setup();
  try {
    const s = t.make();
    s.setBinding('mine', 'mute', { keys: 'f21' });
    s.setBinding('mine', 'boost', { keys: 'f20' });
    s.setBinding('disc', 'talk', { keys: 'f22' });
    t.writeManifest({ id: 'mine', version: '1.0.1', actions: ACTIONS.filter((a) => a.id !== 'boost') });
    s.load();
    assert.deepEqual(s.bindingsOf('mine'), { mute: { keys: 'f21' }, boost: { keys: 'f20' } }, 'loading alone keeps them');
    s.pruneBindings('mine');
    assert.deepEqual(s.bindingsOf('mine'), { mute: { keys: 'f21' } });
    assert.deepEqual(JSON.parse(fs.readFileSync(t.bindingsFile, 'utf8')), { mine: { mute: { keys: 'f21' } }, disc: { talk: { keys: 'f22' } } });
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

async function withServer(fn, storeOpts = () => ({}), serverOpts = {}) {
  const t = setup();
  const store = t.make(storeOpts(t));
  const s = await start({ store, ...serverOpts });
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

/* ---------- Macros ---------- */

const typed = (text) => ({ t: 'type', text });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Gives "boost" a macro and waits for the tablet's notice
async function withMacro(s, c, macro) {
  s.store.setBinding('disc', 'boost', { macro });
  return c.next();
}

test('a macro presses its keys, waits and types its text, in order; the tablet only learns it is a macro', () => withServer(async (s) => {
  const c = await authed(s);
  const notice = await withMacro(s, c, [{ keys: 'ctrl+a' }, { wait: 120 }, { text: 'Hola ñ' }, { keys: 'enter' }]);
  assert.deepEqual(notice.actions.boost, { macro: true });
  const t0 = Date.now();
  c.send({ type: 'press', shard: 'disc', action: 'boost' });
  await waitFor(() => s.keyboard.events.length === 7);
  assert.ok(Date.now() - t0 >= 120, 'the wait is kept');
  assert.deepEqual(s.keyboard.events, [
    press(Key.LeftControl), press(Key.A), release(Key.A), release(Key.LeftControl),
    typed('Hola ñ'), press(Key.Enter), release(Key.Enter),
  ]);
}));

test('one macro at a time per connection: another gets "busy", while plain keys and ups still go through', () => withServer(async (s) => {
  const c = await authed(s);
  await withMacro(s, c, [{ keys: 'f9' }, { wait: 400 }, { keys: 'f10' }]);
  c.send({ type: 'press', shard: 'disc', action: 'boost' });
  await waitFor(() => s.keyboard.events.length === 2);
  c.send({ type: 'down', shard: 'disc', action: 'boost' });
  assert.deepEqual(await c.next(), { type: 'error', code: 'busy' });
  // The queue isn't held for the macro's length: a held key comes up during its wait
  c.send({ type: 'down', shard: 'disc', action: 'talk' });
  c.send({ type: 'up', shard: 'disc', action: 'talk' });
  await waitFor(() => s.keyboard.events.length === 4);
  assert.deepEqual(s.keyboard.events.slice(2), [press(Key.F14), release(Key.F14)]);
  await waitFor(() => s.keyboard.events.length === 6);
  assert.deepEqual(s.keyboard.events.slice(4), [press(Key.F10), release(Key.F10)]);
  // Once it ends, the next one runs
  c.send({ type: 'press', shard: 'disc', action: 'boost' });
  await waitFor(() => s.keyboard.events.length === 8);
}));

test('a macro on "down" runs once, and its "up" does nothing', () => withServer(async (s) => {
  const c = await authed(s);
  await withMacro(s, c, [{ text: 'x' }]);
  c.send({ type: 'down', shard: 'disc', action: 'boost' });
  c.send({ type: 'up', shard: 'disc', action: 'boost' });
  await waitFor(() => s.keyboard.events.length === 1);
  await sleep(80);
  assert.deepEqual(s.keyboard.events, [typed('x')]);
}));

// A text typer that records what it was given, and answers with `result`
function fakeTextInput(result = { ok: true }) {
  const calls = [];
  return { calls, supported: true, type: async (text, { stopped }) => { calls.push({ text, stopped: !!stopped() }); return result; } };
}

test('a macro types its text with the text typer, and goes on after it', () => {
  const textInput = fakeTextInput();
  return withServer(async (s) => {
    const c = await authed(s);
    await withMacro(s, c, [{ text: 'Hola ñ €' }, { keys: 'enter' }]);
    c.send({ type: 'press', shard: 'disc', action: 'boost' });
    await waitFor(() => s.keyboard.events.length === 2);
    assert.deepEqual(textInput.calls, [{ text: 'Hola ñ €', stopped: false }]);
    assert.deepEqual(s.keyboard.events, [press(Key.Enter), release(Key.Enter)]);
  }, undefined, { textInput });
});

test('text the PC can\'t type stops the macro, and the tablet is told why', () => {
  const textInput = fakeTextInput({ ok: false, reason: 'unavailable' });
  return withServer(async (s) => {
    const c = await authed(s);
    await withMacro(s, c, [{ text: 'Hola' }, { keys: 'enter' }]);
    c.send({ type: 'press', shard: 'disc', action: 'boost' });
    assert.deepEqual(await c.next(), { type: 'error', code: 'text-failed', reason: 'unavailable' });
    await sleep(80);
    assert.deepEqual(s.keyboard.events, [], 'nothing after it is pressed');
    // The macro is over, so it can run again
    c.send({ type: 'press', shard: 'disc', action: 'boost' });
    assert.deepEqual(await c.next(), { type: 'error', code: 'text-failed', reason: 'unavailable' });
  }, undefined, { textInput });
});

test('where the text typer isn\'t supported, the keyboard types the text', () => {
  const textInput = { ...fakeTextInput(), supported: false };
  return withServer(async (s) => {
    const c = await authed(s);
    await withMacro(s, c, [{ text: 'x' }]);
    c.send({ type: 'press', shard: 'disc', action: 'boost' });
    await waitFor(() => s.keyboard.events.length === 1);
    assert.deepEqual(s.keyboard.events, [typed('x')]);
    assert.deepEqual(textInput.calls, []);
  }, undefined, { textInput });
});

test('pausing the PC stops a macro during a wait: nothing after it is pressed', () => withServer(async (s) => {
  const c = await authed(s);
  await withMacro(s, c, [{ keys: 'f9' }, { wait: 2000 }, { keys: 'f10' }]);
  c.send({ type: 'press', shard: 'disc', action: 'boost' });
  await waitFor(() => s.keyboard.events.length === 2);
  const t0 = Date.now();
  await s.server.setPaused(true);
  await s.server.setPaused(false);
  await sleep(150);
  assert.equal(s.keyboard.events.length, 2);
  // It stopped at once, so another one can start right away
  c.send({ type: 'press', shard: 'disc', action: 'boost' });
  await waitFor(() => s.keyboard.events.length === 4);
  assert.ok(Date.now() - t0 < 1000, 'the wait was cut short');
}));

const withRules = (t) => ({ rulesFile: path.join(t.data, 'app-rules.json') });

test('a macro stops when the app in front stops matching the shard, and says why', () => withServer(async (s) => {
  const c = await authed(s);
  s.store.setRule('disc', { mode: 'only', apps: [{ match: 'game' }] });
  await withMacro(s, c, [{ keys: 'f9' }, { wait: 150 }, { keys: 'f10' }]);
  c.send({ type: 'press', shard: 'disc', action: 'boost' });
  await waitFor(() => s.keyboard.events.length === 2);
  s.focus.result = { ok: false, reason: 'wrong-app', active: 'Browser' };
  let msg;
  do msg = await c.next(); while (msg.type !== 'blocked');
  assert.deepEqual([msg.reason, msg.active], ['wrong-app', 'Browser']);
  await sleep(50);
  assert.equal(s.keyboard.events.length, 2, 'the step after the wait never ran');
}, withRules));

test('a macro is checked before it starts: LibreShard in front blocks it, a missing key refuses it', async () => {
  const t = setup();
  const store = t.make();
  const s = await start({ store, isSelf: (app) => !!app && app.exe === 'libreshard.exe', unavailableKeys: (combo) => (combo === 'f13' ? ['f13'] : []) });
  try {
    const c = await authed(s);
    const ss = { ...s, store };
    await withMacro(ss, c, [{ keys: 'f9' }]);
    s.focus.app = { exe: 'libreshard.exe', name: 'LibreShard' };
    c.send({ type: 'press', shard: 'disc', action: 'boost' });
    assert.equal((await c.next()).reason, 'self');
    s.focus.app = null;
    await withMacro(ss, c, [{ keys: 'f9' }, { keys: 'f13' }]);
    c.send({ type: 'press', shard: 'disc', action: 'boost' });
    assert.deepEqual(await c.next(), { type: 'error', code: 'key-unavailable', keys: 'f13' });
    assert.equal(s.keyboard.events.length, 0);
  } finally {
    closeClients();
    s.pairing.stop();
    await new Promise((r) => s.server.close(r));
    store.close();
    t.cleanup();
  }
});

test('a macro stops when its tablet leaves, and quitting waits for its current step', () => withServer(async (s) => {
  const c = await authed(s);
  await withMacro(s, c, [{ keys: 'f9' }, { wait: 300 }, { keys: 'f10' }]);
  c.send({ type: 'press', shard: 'disc', action: 'boost' });
  await waitFor(() => s.keyboard.events.length === 2);
  c.ws.close();
  await sleep(450);
  assert.equal(s.keyboard.events.length, 2);

  const c2 = await authed(s);
  c2.send({ type: 'press', shard: 'disc', action: 'boost' });
  await waitFor(() => s.keyboard.events.length === 4);
  await s.server.releaseAll();
  assert.equal(s.keyboard.events.length, 4, 'nothing after quitting began');
}));

/* ---------- Open ---------- */

// An opener that records what it was asked to open and answers as told
function fakeOpener(answer = { ok: true }) {
  const calls = [];
  const opener = async (open) => { calls.push(open); return answer; };
  return { calls, opener };
}
const NOTES = { kind: 'file', target: 'C:\\Users\\me\\notes.txt', name: 'notes.txt' };

test('an "open" action opens what the PC picked, once per press; the tablet only learns its name', () => {
  const o = fakeOpener();
  return withServer(async (s) => {
    const c = await authed(s);
    s.store.setBinding('disc', 'boost', { open: NOTES });
    assert.deepEqual((await c.next()).actions.boost, { open: 'notes.txt' });
    c.send({ type: 'down', shard: 'disc', action: 'boost' });
    c.send({ type: 'up', shard: 'disc', action: 'boost' });
    await waitFor(() => o.calls.length === 1);
    await sleep(80);
    assert.deepEqual(o.calls, [NOTES]);
    assert.equal(s.keyboard.events.length, 0, 'no key is pressed');
  }, undefined, { opener: o.opener });
});

test('an "open" action runs at most once a second per action', () => {
  const o = fakeOpener();
  return withServer(async (s) => {
    const c = await authed(s);
    s.store.setBinding('disc', 'boost', { open: NOTES });
    await c.next();
    for (let i = 0; i < 5; i++) c.send({ type: 'press', shard: 'disc', action: 'boost' });
    await waitFor(() => o.calls.length === 1);
    await sleep(150);
    assert.equal(o.calls.length, 1);
    await sleep(1000);
    c.send({ type: 'press', shard: 'disc', action: 'boost' });
    await waitFor(() => o.calls.length === 2);
  }, undefined, { opener: o.opener });
});

test('what could not be opened is told to the tablet, with the name and why', () => {
  const o = fakeOpener({ ok: false, reason: 'missing' });
  return withServer(async (s) => {
    const c = await authed(s);
    s.store.setBinding('disc', 'boost', { open: NOTES });
    await c.next();
    c.send({ type: 'press', shard: 'disc', action: 'boost' });
    assert.deepEqual(await c.next(), { type: 'error', code: 'open-failed', name: 'notes.txt', reason: 'missing' });
  }, undefined, { opener: o.opener });
});

test('pausing the PC stops "open"; LibreShard in front does not, since no key goes to the window', () => {
  const o = fakeOpener();
  return withServer(async (s) => {
    const c = await authed(s);
    s.store.setBinding('disc', 'boost', { open: NOTES });
    await c.next();
    await s.server.setPaused(true);
    c.send({ type: 'press', shard: 'disc', action: 'boost' });
    await sleep(80);
    assert.equal(o.calls.length, 0);
    await s.server.setPaused(false);
    s.focus.app = { exe: 'libreshard.exe', name: 'LibreShard' };
    c.send({ type: 'press', shard: 'disc', action: 'boost' });
    await waitFor(() => o.calls.length === 1);
  }, undefined, { opener: o.opener, isSelf: (app) => !!app && app.exe === 'libreshard.exe' });
});

test('a shard limited to apps can\'t open anything while another app is in front', () => {
  const t = setup();
  t.writeManifest({ id: 'mine', apps: ['photoshop'], actions: ACTIONS });
  const o = fakeOpener();
  return (async () => {
    const store = t.make();
    store.approve('mine');
    const { fakeFocus } = require('./helpers');
    const s = await start({ store, opener: o.opener, focus: fakeFocus({ ok: false, reason: 'wrong-app', active: 'Spotify' }) });
    try {
      const c = await authed(s);
      store.setBinding('mine', 'boost', { open: NOTES });
      await c.next();
      c.send({ type: 'press', shard: 'mine', action: 'boost' });
      assert.equal((await c.next()).type, 'blocked');
      assert.equal(o.calls.length, 0);
    } finally {
      closeClients();
      s.pairing.stop();
      await new Promise((r) => s.server.close(r));
      store.close();
      t.cleanup();
    }
  })();
});

/* ---------- Web request ---------- */

// A webRequest that records what it was asked to send and answers as told
function fakeWeb(answer = { ok: true, status: 200 }) {
  const calls = [];
  const webRequest = async (http) => { calls.push(http); return answer; };
  return { calls, webRequest };
}
const HOOK = { method: 'POST', url: 'http://ha.local:8123/api/webhook/lights?token=abc', headers: [], body: '{"on":true}', name: 'Lights' };

test('a "web request" action sends what the PC typed, once per press; the tablet only learns its name', () => {
  const w = fakeWeb();
  return withServer(async (s) => {
    const c = await authed(s);
    s.store.setBinding('disc', 'boost', { http: HOOK });
    assert.deepEqual((await c.next()).actions.boost, { http: 'Lights' });
    c.send({ type: 'down', shard: 'disc', action: 'boost' });
    c.send({ type: 'up', shard: 'disc', action: 'boost' });
    await waitFor(() => w.calls.length === 1);
    await sleep(80);
    assert.deepEqual(w.calls, [HOOK]);
    assert.equal(s.keyboard.events.length, 0, 'no key is pressed');
    for (let i = 0; i < 5; i++) c.send({ type: 'press', shard: 'disc', action: 'boost' });
    await sleep(150);
    assert.equal(w.calls.length, 1, 'at most once a second per action');
  }, undefined, { webRequest: w.webRequest });
});

test('a web request that failed is told to the tablet, with the name, why and the status', async () => {
  for (const [answer, expected] of [
    [{ ok: false, reason: 'status', status: 503 }, { type: 'error', code: 'http-failed', name: 'Lights', reason: 'status', status: 503 }],
    [{ ok: false, reason: 'timeout' }, { type: 'error', code: 'http-failed', name: 'Lights', reason: 'timeout' }],
  ]) {
    const w = fakeWeb(answer);
    await withServer(async (s) => {
      const c = await authed(s);
      s.store.setBinding('disc', 'boost', { http: HOOK });
      await c.next();
      c.send({ type: 'press', shard: 'disc', action: 'boost' });
      assert.deepEqual(await c.next(), expected);
    }, undefined, { webRequest: w.webRequest });
  }
});

test('pausing the PC stops web requests', () => {
  const w = fakeWeb();
  return withServer(async (s) => {
    const c = await authed(s);
    s.store.setBinding('disc', 'boost', { http: HOOK });
    await c.next();
    await s.server.setPaused(true);
    c.send({ type: 'press', shard: 'disc', action: 'boost' });
    await sleep(80);
    assert.equal(w.calls.length, 0);
    await s.server.setPaused(false);
    c.send({ type: 'press', shard: 'disc', action: 'boost' });
    await waitFor(() => w.calls.length === 1);
  }, undefined, { webRequest: w.webRequest });
});

test('a shard limited to apps can\'t send a web request while another app is in front', async () => {
  const t = setup();
  t.writeManifest({ id: 'mine', apps: ['photoshop'], actions: ACTIONS });
  const w = fakeWeb();
  const store = t.make();
  store.approve('mine');
  const { fakeFocus } = require('./helpers');
  const s = await start({ store, webRequest: w.webRequest, focus: fakeFocus({ ok: false, reason: 'wrong-app', active: 'Spotify' }) });
  try {
    const c = await authed(s);
    store.setBinding('mine', 'boost', { http: HOOK });
    await c.next();
    c.send({ type: 'press', shard: 'mine', action: 'boost' });
    assert.equal((await c.next()).type, 'blocked');
    assert.equal(w.calls.length, 0);
  } finally {
    closeClients();
    s.pairing.stop();
    await new Promise((r) => s.server.close(r));
    store.close();
    t.cleanup();
  }
});

/* ---------- Sound ---------- */

// A player that records what it was asked to play and stop
function fakePlayer(answer = { ok: true }) {
  const played = [];
  let stops = 0;
  return { played, stops: () => stops, player: { play: async (id) => { played.push(id); return answer; }, stopAll: () => { stops++; } } };
}
const HORN = '0123456789abcdef';

test('a "sound" action plays its sound on every tap; the tablet only learns it is a sound', () => {
  const p = fakePlayer();
  return withServer(async (s) => {
    const c = await authed(s);
    s.store.setBinding('disc', 'boost', { sound: HORN });
    assert.deepEqual((await c.next()).actions.boost, { sound: true });
    c.send({ type: 'down', shard: 'disc', action: 'boost' });
    c.send({ type: 'up', shard: 'disc', action: 'boost' });
    c.send({ type: 'press', shard: 'disc', action: 'boost' });
    await waitFor(() => p.played.length === 2);
    await sleep(50);
    assert.deepEqual(p.played, [HORN, HORN], 'tapping again plays it again; its up does nothing');
    assert.equal(s.keyboard.events.length, 0);
  }, undefined, { player: p.player });
});

test('pausing the PC silences every sound and plays no more; a missing sound is told to the tablet', () => {
  const p = fakePlayer({ ok: false, reason: 'missing' });
  return withServer(async (s) => {
    const c = await authed(s);
    s.store.setBinding('disc', 'boost', { sound: HORN });
    await c.next();
    c.send({ type: 'press', shard: 'disc', action: 'boost' });
    assert.deepEqual(await c.next(), { type: 'error', code: 'sound-failed', reason: 'missing' });
    await s.server.setPaused(true);
    assert.equal(p.stops(), 1);
    c.send({ type: 'press', shard: 'disc', action: 'boost' });
    await sleep(80);
    assert.equal(p.played.length, 1);
    await s.server.setPaused(false);
    assert.equal(p.stops(), 1, 'resuming stops nothing');
  }, undefined, { player: p.player });
});

test('a shard limited to apps can\'t play a sound while another app is in front', () => {
  const t = setup();
  t.writeManifest({ id: 'mine', apps: ['photoshop'], actions: ACTIONS });
  const p = fakePlayer();
  return (async () => {
    const store = t.make();
    store.approve('mine');
    const { fakeFocus } = require('./helpers');
    const s = await start({ store, player: p.player, focus: fakeFocus({ ok: false, reason: 'wrong-app', active: 'Spotify' }) });
    try {
      const c = await authed(s);
      store.setBinding('mine', 'boost', { sound: HORN });
      await c.next();
      c.send({ type: 'press', shard: 'mine', action: 'boost' });
      assert.equal((await c.next()).type, 'blocked');
      assert.equal(p.played.length, 0);
    } finally {
      closeClients();
      s.pairing.stop();
      await new Promise((r) => s.server.close(r));
      store.close();
      t.cleanup();
    }
  })();
});

/* ---------- Sound on tap ---------- */

// A player that records each sound on tap: [sound, volume, variant]
function tapPlayer() {
  const taps = [];
  return { taps, player: { play: async () => ({ ok: true }), tap: async (sound, o) => { taps.push([sound, o.volume, o.variant]); return { ok: true }; }, stopAll() {} } };
}
const onPc = (sound = 'click') => () => ({ where: 'pc', sound, volume: 0.4 });

test('on the PC, an accepted press sounds: the button\'s own sound wins, then the shard\'s, then the general one', () => {
  const p = tapPlayer();
  return withServer(async (s) => {
    const c = await authed(s);
    const pressMute = (extra = {}) => c.send({ type: 'press', shard: 'disc', action: 'mute', ...extra });
    pressMute();
    pressMute({ tapSound: 'soft' });
    pressMute({ tapSound: 'none' });
    pressMute({ tapSound: 'horn', gesture: 'long' });
    await waitFor(() => p.taps.length === 3);
    s.store.setTapSound('disc', 'tap');
    await c.next(); // shards-changed
    pressMute({ gesture: 'double' });
    await waitFor(() => p.taps.length === 4);
    s.store.setTapSound('disc', 'none');
    await c.next();
    pressMute();
    pressMute({ tapSound: 'soft' });
    await waitFor(() => p.taps.length === 5);
    await sleep(80);
    assert.deepEqual(p.taps, [
      ['click', 0.4, undefined], ['soft', 0.4, undefined],
      ['click', 0.4, 'long'], // an unknown name counts as none given
      ['tap', 0.4, 'double'],
      ['soft', 0.4, undefined], // the shard says none, the button its own
    ]);
  }, undefined, { player: p.player, tapSound: onPc() });
});

test('on the PC, a hold sounds when it goes down; a repeat, an up, a block, an unbound action and a pause make none', () => {
  const p = tapPlayer();
  let self = false;
  return withServer(async (s) => {
    const c = await authed(s);
    c.send({ type: 'down', shard: 'disc', action: 'talk' });
    c.send({ type: 'up', shard: 'disc', action: 'talk' });
    c.send({ type: 'press', shard: 'disc', action: 'mute', repeat: true });
    c.send({ type: 'press', shard: 'disc', action: 'boost' });
    assert.equal((await c.next()).type, 'unbound');
    self = true;
    c.send({ type: 'press', shard: 'disc', action: 'mute' });
    assert.equal((await c.next()).type, 'blocked');
    self = false;
    await s.server.setPaused(true);
    c.send({ type: 'press', shard: 'disc', action: 'mute' });
    await sleep(80);
    assert.deepEqual(p.taps, [['click', 0.4, undefined]]);
  }, undefined, { player: p.player, tapSound: onPc(), isSelf: () => self });
});

test('a macro, an "open" and a "sound" action sound too once accepted; on the tablet or nowhere, the PC plays none', () => {
  const p = tapPlayer();
  let where = 'pc';
  return withServer(async (s) => {
    const c = await authed(s);
    s.store.setBinding('disc', 'boost', { macro: [{ keys: 'f9' }] });
    await c.next();
    c.send({ type: 'press', shard: 'disc', action: 'boost' });
    await waitFor(() => s.keyboard.events.length === 2);
    s.store.setBinding('disc', 'boost', { sound: HORN });
    await c.next();
    c.send({ type: 'press', shard: 'disc', action: 'boost' });
    await waitFor(() => p.taps.length === 2);
    where = 'tablet';
    c.send({ type: 'press', shard: 'disc', action: 'mute' });
    where = 'none';
    c.send({ type: 'press', shard: 'disc', action: 'mute' });
    await waitFor(() => s.keyboard.events.length === 6);
    await sleep(50);
    assert.deepEqual(p.taps.map((x) => x[0]), ['click', 'click']);
  }, undefined, { player: p.player, tapSound: () => ({ where, sound: 'click', volume: 0.4 }) });
});

test('tablets get the sound on tap when they sign in and when it changes; a library sound is "tap" for them', () => {
  let cfg = { where: 'tablet', sound: 'soft', volume: 0.7 };
  return withServer(async (s) => {
    const c = connect(s.port);
    await c.opened;
    c.send({ type: 'auth', token: s.token });
    assert.deepEqual((await c.next()).tapSound, { where: 'tablet', sound: 'soft', volume: 0.7 });
    cfg = { where: 'tablet', sound: '0123456789abcdef', volume: 0.2 };
    s.server.tapSoundChanged();
    assert.deepEqual(await c.next(), { type: 'tap-sound', where: 'tablet', sound: 'tap', volume: 0.2 });
    // The shard's own choice reaches them in the list, unless it's a library sound
    s.store.setTapSound('disc', 'click');
    const list = () => s.store.publicList().find((x) => x.id === 'disc').tapSound;
    assert.equal(list(), 'click');
    s.store.setTapSound('disc', '0123456789abcdef');
    assert.equal(list(), undefined);
    s.store.setTapSound('disc', null);
    assert.equal(s.store.tapSoundOf('disc'), null);
    assert.throws(() => s.store.setTapSound('disc', 'horn'), /Invalid/);
  }, undefined, { tapSound: () => cfg });
});
