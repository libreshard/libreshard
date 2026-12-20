// The mouse for shards (0.7.2): pointer.js on Windows and X11 with fake native APIs, the manifest's
// permissions.pointer and its approval, and the server's pointer, scroll and click messages.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createPointer } = require('../pointer');
const { validateManifest } = require('../manifest');
const { ShardStore } = require('../shard-store');
const { makeShardDir, start, closeClients, authed, waitFor, fakeFocus } = require('./helpers');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------- pointer.js ---------- */

function fakeWindows() {
  const sent = [];
  return { sent, api: () => ({ send: (input) => { sent.push(input); return true; } }) };
}
function fakeX11() {
  const calls = [];
  return { calls, api: () => ({ move: (dx, dy) => calls.push(['move', dx, dy]), button: (n, down) => calls.push([n, down]) }) };
}

test('on Windows, moves are relative, buttons press and release, and the wheel sends 120 a notch', () => {
  const w = fakeWindows();
  const p = createPointer({ platform: 'win32', windows: w.api });
  assert.deepEqual(p.move(12.4, -3.6), { ok: true });
  assert.deepEqual(w.sent.at(-1), { dx: 12, dy: -4, flags: 0x1 });
  p.button('left', true);
  p.button('left', false);
  p.button('right', true);
  p.button('middle', false);
  assert.deepEqual(w.sent.slice(-4).map((i) => i.flags), [0x2, 0x4, 0x8, 0x40]);
  assert.deepEqual(p.button('back', true), { ok: false, reason: 'failed' });

  w.sent.length = 0;
  p.scroll(0, 1);
  p.scroll(2, 0);
  assert.deepEqual(w.sent, [{ data: -120, flags: 0x800 }, { data: 240, flags: 0x1000 }], 'down is a negative wheel, right a positive one');
  w.sent.length = 0;
  for (let i = 0; i < 4; i++) p.scroll(0, -0.004);
  assert.deepEqual(w.sent, [{ data: 1, flags: 0x800 }], 'fractions build up until they make a unit');
});

test('on X11, moves are relative and the wheel is one press of buttons 4–7 per notch', () => {
  const x = fakeX11();
  const p = createPointer({ platform: 'linux', x11: x.api });
  p.move(-5, 7);
  p.button('right', true);
  p.button('right', false);
  p.button('middle', true);
  assert.deepEqual(x.calls, [['move', -5, 7], [3, true], [3, false], [2, true]]);
  x.calls.length = 0;
  p.scroll(0, 0.5);
  assert.deepEqual(x.calls, [], 'half a notch waits');
  p.scroll(0, 0.5);
  p.scroll(-2, 0);
  p.scroll(0, -1);
  assert.deepEqual(x.calls, [[5, true], [5, false], [6, true], [6, false], [6, true], [6, false], [4, true], [4, false]]);
});

test('without koffi, a display or a supported system, nothing moves and every call says so', () => {
  const broken = createPointer({ platform: 'linux', x11: () => { throw new Error('No X display'); } });
  assert.deepEqual(broken.move(1, 1), { ok: false, reason: 'unavailable' });
  assert.deepEqual(broken.button('left', true), { ok: false, reason: 'unavailable' });
  const mac = createPointer({ platform: 'darwin' });
  assert.equal(mac.supported, false);
  assert.deepEqual(mac.scroll(0, 1), { ok: false, reason: 'unavailable' });
  const failing = createPointer({ platform: 'win32', windows: () => ({ send: () => false }) });
  assert.deepEqual(failing.move(1, 1), { ok: false, reason: 'failed' });
});

test('on Windows, the window under the cursor is LibreShard\'s if this process owns it or it\'s one of its windows', () => {
  let under = { id: 0x10n, pid: 7 };
  const p = createPointer({ platform: 'win32', pid: 7, windows: () => ({ send: () => true, underCursor: () => under }) });
  assert.equal(p.overWindows([]), true, 'a dialog or the tray menu: owned by this process');
  under = { id: 0x20n, pid: 9 };
  assert.equal(p.overWindows([0x10n]), false, 'another app on top, even over a LibreShard window');
  assert.equal(p.overWindows([0x20n]), true);
  under = null;
  assert.equal(p.overWindows([0x20n]), null, "can't read the cursor");
});

test('on X11, it goes down from the root to the window under the pointer and checks each one', () => {
  // root 1 → frame 2 → app window 3 (a LibreShard window is 30, under frame 20, behind)
  const tree = { 1: 2n, 2: 3n, 3: 0n, 20: 30n };
  const pids = { 3: 99 };
  let trapped = 0;
  const p = createPointer({
    platform: 'linux', pid: 42,
    x11: () => ({ root: () => 1n, childAt: (w) => tree[w], pidOf: (w) => pids[w] || 0, trapped: (fn) => { trapped++; return fn(); } }),
  });
  assert.equal(p.overWindows([30n]), false, 'another app on top');
  assert.equal(trapped, 1, 'X errors are trapped while it looks');
  tree[1] = 20n;
  assert.equal(p.overWindows([30]), true, 'LibreShard on top, through its frame');
  tree[1] = 2n;
  pids[3] = 42;
  assert.equal(p.overWindows([]), true, 'a window with our _NET_WM_PID (a GTK dialog or menu)');
  tree[1] = 0n;
  assert.equal(p.overWindows([30n]), false, 'over the bare root');
  const failing = createPointer({ platform: 'linux', x11: () => ({ root: () => 1n, trapped: () => { throw new Error('X'); } }) });
  assert.equal(failing.overWindows([1n]), null);
  assert.equal(createPointer({ platform: 'darwin' }).overWindows([1n]), null, 'another system: unknown');
});

/* ---------- Manifest and approval ---------- */

test('permissions.pointer is true or false; anything else is an error', () => {
  assert.equal(validateManifest({ id: 'a', name: 'A', permissions: { pointer: true } }).manifest.pointer, true);
  assert.equal(validateManifest({ id: 'a', name: 'A', permissions: { keys: ['f13'] } }).manifest.pointer, false);
  const bad = validateManifest({ id: 'a', name: 'A', permissions: { pointer: 'yes' } });
  assert.equal(bad.ok, false);
  assert.match(bad.errors.join(), /pointer/);
});

function storeSetup(manifest = { id: 'pad', version: '1.0.0', permissions: { pointer: true } }) {
  const user = makeShardDir({ pad: { manifest }, plain: { manifest: { id: 'plain', permissions: { keys: ['f13'] } } } });
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'libreshard-pointer-'));
  const make = () => new ShardStore({ dirs: [{ dir: user, bundled: false }], installDir: user, stateFile: path.join(data, 'shards-state.json') });
  const write = (m) => fs.writeFileSync(path.join(user, 'pad', 'manifest.json'), JSON.stringify(m));
  const cleanup = () => [user, data].forEach((d) => fs.rmSync(d, { recursive: true, force: true }));
  return { make, write, cleanup };
}

test('the mouse waits for approval, is saved with it, and an update that asks for it waits again', () => {
  const t = storeSetup({ id: 'pad', version: '1.0.0', permissions: { keys: ['f13'] } });
  try {
    const s = t.make();
    s.approve('pad');
    assert.equal(s.get('pad').pointer, false);
    t.write({ id: 'pad', version: '1.1.0', permissions: { keys: ['f13'], pointer: true } });
    s.load();
    assert.deepEqual([s.get('pad').pointer, s.get('pad').pendingPointer], [false, true]);
    const listed = s.publicList().find((e) => e.id === 'pad');
    assert.deepEqual([listed.pointer, listed.pending], [false, true]);
    s.approve('pad');
    const again = t.make().get('pad');
    assert.deepEqual([again.pointer, again.pendingPointer], [true, false], 'saved in shards-state.json');
    assert.deepEqual([again.pointer, t.make().get('plain').pendingPointer], [true, false], 'a shard that doesn\'t ask has nothing pending');
  } finally { t.cleanup(); }
});

/* ---------- Server ---------- */

// Records every call; `answer` is what each one returns
function fakePointer(answer = { ok: true }) {
  const calls = [];
  return {
    calls,
    pointer: {
      supported: true,
      move: (dx, dy) => { calls.push(['move', dx, dy]); return answer; },
      scroll: (dx, dy) => { calls.push(['scroll', dx, dy]); return answer; },
      button: (b, down) => { calls.push([b, down ? 'down' : 'up']); return answer; },
    },
  };
}

async function withServer(fn, { manifest = { id: 'pad', version: '1.0.0', permissions: { pointer: true, keys: ['f13'] } }, approve = true, ...opts } = {}) {
  const t = storeSetup(manifest);
  const store = t.make();
  if (approve) store.approve('pad');
  const p = opts.pointer === undefined ? fakePointer() : null;
  const s = await start({ store, pointer: p ? p.pointer : opts.pointer, ...opts });
  try {
    await fn({ ...s, store, calls: p ? p.calls : [] });
  } finally {
    closeClients();
    s.pairing.stop();
    await new Promise((r) => s.server.close(r));
    store.close();
    t.cleanup();
  }
}

const move = (dx, dy, shard = 'pad') => ({ type: 'pointer', shard, dx, dy });
const scroll = (dx, dy) => ({ type: 'scroll', shard: 'pad', dx, dy });
const click = (button, phase) => ({ type: 'click', shard: 'pad', button, ...(phase ? { phase } : {}) });

test('moves, scrolls and clicks reach the mouse in order; a click holds the button briefly', () => withServer(async (s) => {
  const c = await authed(s);
  c.send(move(10, -4));
  c.send(scroll(0, 1.5));
  c.send(click('right'));
  await waitFor(() => s.calls.length === 4);
  assert.deepEqual(s.calls, [['move', 10, -4], ['scroll', 0, 1.5], ['right', 'down'], ['right', 'up']]);
  assert.equal(c.inbox.length, 0);
}));

test('moves sent while a click is held are added together, and keep their place in the order', () => withServer(async (s) => {
  const c = await authed(s);
  c.send(click('left'));
  for (let i = 0; i < 5; i++) c.send(move(3, 1));
  c.send(scroll(0, 1));
  c.send(scroll(0, 2));
  await waitFor(() => s.calls.length === 4);
  await sleep(50);
  assert.deepEqual(s.calls, [['left', 'down'], ['left', 'up'], ['move', 15, 5], ['scroll', 0, 3]]);
}));

test('out-of-range, malformed and empty messages are ignored', () => withServer(async (s) => {
  const c = await authed(s);
  for (const m of [move(1001, 0), move(0, -1001), move('5', 1), move(NaN, 1), move(0, 0), scroll(21, 0), scroll(0, Infinity),
    click('back'), click('left', 'hold'), { type: 'pointer', shard: '../x', dx: 1, dy: 1 }]) c.send(m);
  c.send(move(1000, -1000));
  await waitFor(() => s.calls.length === 1);
  await sleep(50);
  assert.deepEqual(s.calls, [['move', 1000, -1000]]);
}));

test('a held button is let go by its up, when the tablet leaves, and when the PC pauses', async () => {
  await withServer(async (s) => {
    const c = await authed(s);
    c.send(click('left', 'down'));
    c.send(click('left', 'down'));
    c.send(move(5, 5));
    c.send(click('left', 'up'));
    c.send(click('left', 'up'));
    await waitFor(() => s.calls.length === 3);
    await sleep(50);
    assert.deepEqual(s.calls, [['left', 'down'], ['move', 5, 5], ['left', 'up']], 'one down, one up');

    s.calls.length = 0;
    c.send(click('right', 'down'));
    await waitFor(() => s.calls.length === 1);
    await s.server.setPaused(true);
    assert.deepEqual(s.calls, [['right', 'down'], ['right', 'up']]);
    c.send(move(1, 1));
    c.send(click('left', 'down'));
    await sleep(80);
    assert.equal(s.calls.length, 2, 'nothing moves or presses while paused');
    await s.server.setPaused(false);

    c.send(click('middle', 'down'));
    await waitFor(() => s.calls.length === 3);
    c.ws.close();
    await waitFor(() => s.calls.length === 4);
    assert.deepEqual(s.calls.at(-1), ['middle', 'up']);
  });
});

test('a shard without the mouse approved, or that never asked, is denied once a second', async () => {
  await withServer(async (s) => {
    const c = await authed(s);
    c.send(move(5, 5));
    assert.deepEqual(await c.next(), { type: 'denied', shard: 'pad', pointer: true });
    c.send(move(5, 5));
    c.send(click('left'));
    await sleep(80);
    assert.equal(c.inbox.length, 0);
    c.send(move(1, 1, 'plain'));
    assert.deepEqual(await c.next(), { type: 'denied', shard: 'plain', pointer: true });
    assert.deepEqual(s.calls, []);
  }, { approve: false });
});

test('a click over LibreShard is blocked; moving and scrolling over it is not, nor clicking elsewhere while it is in front', async () => {
  let over = true;
  await withServer(async (s) => {
    const c = await authed(s);
    c.send(click('left'));
    assert.deepEqual(await c.next(), { type: 'blocked', shard: 'pad', keys: '', apps: [], active: '', reason: 'self', pointer: true });
    c.send(click('left', 'down'));
    c.send(move(3, 3));
    c.send(scroll(0, 1));
    await waitFor(() => s.calls.length === 2);
    assert.deepEqual(s.calls, [['move', 3, 3], ['scroll', 0, 1]]);
    over = false;
    s.focus.app = { exe: 'libreshard.exe', name: 'LibreShard' };
    c.send(click('left'));
    await waitFor(() => s.calls.length === 4);
  }, { isOverSelf: () => over, isSelf: (app) => !!app && app.exe === 'libreshard.exe' });
});

test('a shard limited to apps moves nothing while another app is in front, and says so once a second', () => withServer(async (s) => {
  const c = await authed(s);
  c.send(move(5, 5));
  assert.equal((await c.next()).type, 'blocked');
  c.send(move(5, 5));
  c.send(click('left'));
  await sleep(80);
  assert.equal(c.inbox.length, 0);
  assert.deepEqual(s.calls, []);
}, { manifest: { id: 'pad', apps: ['photoshop'], permissions: { pointer: true } }, focus: fakeFocus({ ok: false, reason: 'wrong-app', active: 'Spotify' }) }));

test('a PC that can\'t move the mouse says so to the tablet', async () => {
  await withServer(async (s) => {
    const c = await authed(s);
    c.send(move(5, 5));
    assert.deepEqual(await c.next(), { type: 'error', code: 'pointer-failed', reason: 'unavailable' });
  }, { pointer: { supported: false } });
  const p = fakePointer({ ok: false, reason: 'failed' });
  await withServer(async (s) => {
    const c = await authed(s);
    c.send(move(5, 5));
    assert.deepEqual(await c.next(), { type: 'error', code: 'pointer-failed', reason: 'failed' });
  }, { pointer: p.pointer });
});

test('the mouse has its own rate: a busy finger doesn\'t use up the keys\' allowance', () => withServer(async (s) => {
  const c = await authed(s);
  // More than the keys' 50 a second, fewer than the 100 messages a connection may have waiting
  for (let i = 0; i < 80; i++) c.send(move(1, 0));
  c.send({ type: 'press', shard: 'pad', keys: 'f13' });
  await waitFor(() => s.keyboard.events.length === 2);
  await waitFor(() => s.calls.reduce((n, x) => n + x[1], 0) === 80);
}));
