// Live data (permissions.state) end to end: the manifest, the store's approvals, the hub that reads
// only while watched, the parsers of the system tools, and what the server sends to tablets.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { validateManifest } = require('../manifest');
const { ShardStore } = require('../shard-store');
const { createLiveData, appSource, KINDS } = require('../live');
const { parseWpctl, parsePactl } = require('../live/volume-linux');
const { parsePlayers, parsePlayer } = require('../live/media-linux');
const { cpuUse, createSystem } = require('../live/system');
const { imageType, makeCover, clip } = require('../live/cover');
const { prepare } = require('../installer');
const { makeShardDir, start, closeClients, authed, waitFor } = require('./helpers');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 1)]);

/* ---------- Manifest ---------- */

test('permissions.state keeps the known kinds in a fixed order; unknown ones are dropped, a wrong type refused', () => {
  const r = validateManifest({ id: 'x', permissions: { state: ['app', 'battery', 'volume', 'volume'] } });
  assert.ok(r.ok, r.errors.join());
  assert.deepEqual(r.manifest.state, ['volume', 'app']);
  assert.deepEqual(validateManifest({ id: 'x' }).manifest.state, []);
  assert.match(validateManifest({ id: 'x', permissions: { state: 'volume' } }).errors.join(), /permissions\.state/);
  assert.match(validateManifest({ id: 'x', permissions: { state: [1] } }).errors.join(), /permissions\.state/);
  assert.deepEqual(KINDS, ['volume', 'media', 'system', 'app']);
});

/* ---------- Store ---------- */

function storeSetup() {
  const bundled = makeShardDir({ meter: { manifest: { id: 'meter', permissions: { state: ['system'] } } } });
  const user = makeShardDir({ mine: { manifest: { id: 'mine', permissions: { keys: ['f13'], state: ['volume', 'media'] } } } });
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'libreshard-live-'));
  const make = () => new ShardStore({ dirs: [{ dir: bundled, bundled: true }, { dir: user, bundled: false }], installDir: user, stateFile: path.join(data, 'shards-state.json') });
  const writeManifest = (m) => fs.writeFileSync(path.join(user, 'mine', 'manifest.json'), JSON.stringify(m));
  const cleanup = () => [bundled, user, data].forEach((d) => fs.rmSync(d, { recursive: true, force: true }));
  return { make, writeManifest, cleanup, user };
}

test('live data waits for approval like keys; a kind an update adds waits again while the rest keep working', () => {
  const t = storeSetup();
  try {
    const s = t.make();
    assert.deepEqual(s.get('meter').liveKinds, ['system'], 'bundled shards are approved');
    assert.deepEqual(s.get('mine').liveKinds, []);
    assert.deepEqual(s.get('mine').pendingState, ['volume', 'media']);
    const list = Object.fromEntries(s.publicList().map((e) => [e.id, e]));
    assert.equal(list.mine.pending, true);
    assert.deepEqual(list.mine.state, [], 'the tablet only hears of what it may read');
    assert.deepEqual(list.meter.state, ['system']);

    s.approve('mine');
    assert.deepEqual(t.make().get('mine').liveKinds, ['volume', 'media'], 'approval is saved');

    t.writeManifest({ id: 'mine', permissions: { keys: ['f13'], state: ['volume', 'media', 'app'] } });
    s.load();
    assert.deepEqual(s.get('mine').liveKinds, ['volume', 'media']);
    assert.deepEqual(s.get('mine').pendingState, ['app']);
    assert.equal(s.publicList().find((e) => e.id === 'mine').pending, true);
  } finally { t.cleanup(); }
});

test('installing approves the live data reviewed; the review of an update names the kinds it adds', async () => {
  const t = storeSetup();
  const src = makeShardDir({ mine: { manifest: { id: 'mine', version: '2.0.0', permissions: { state: ['media', 'app'] } } } });
  try {
    const s = t.make();
    const r = await prepare(path.join(src, 'mine'), { existing: s.entries.get('mine') });
    assert.ok(r.ok, (r.errors || []).join());
    assert.deepEqual(r.update.addedState, ['app']);
    s.install(r.root, r.manifest);
    assert.deepEqual(s.get('mine').liveKinds, ['media', 'app']);
    assert.deepEqual(s.get('mine').pendingState, []);
  } finally { t.cleanup(); fs.rmSync(src, { recursive: true, force: true }); }
});

/* ---------- The hub ---------- */

// A source whose value the test sets; counts its readings
function fakeSource(value = null) {
  const src = { value, reads: 0, fail: null, name: 'fake' };
  src.read = async () => { src.reads++; if (src.fail) throw src.fail; return src.value; };
  return src;
}

const fast = { volume: 20, media: 20, system: 20, app: 20 };

test('a kind is read only while watched; the first call comes once every kind has a value', async () => {
  const volume = fakeSource({ level: 40, muted: false });
  const system = fakeSource({ cpu: 5, ram: 50 });
  const live = createLiveData({ sources: { volume, system }, every: fast });
  try {
    await sleep(50);
    assert.equal(volume.reads, 0, 'nobody watches yet');
    const calls = [];
    const stop = live.watch(['volume', 'system'], () => calls.push(live.values(['volume', 'system'])));
    await waitFor(() => calls.length === 1);
    assert.deepEqual(calls[0], { volume: { level: 40, muted: false }, system: { cpu: 5, ram: 50 } });
    await sleep(80);
    assert.equal(calls.length, 1, 'the same values again are not news');
    volume.value = { level: 41, muted: false };
    await waitFor(() => calls.length === 2);
    assert.equal(calls[1].volume.level, 41);
    stop();
    const reads = volume.reads;
    await sleep(80);
    assert.equal(volume.reads, reads, 'no reading after the last watcher left');
    assert.deepEqual(live.values(['volume']), {}, 'and its value is forgotten');
  } finally { live.close(); }
});

test('two watchers share the readings; a kind without a source, or a failing one, reads null', async () => {
  const volume = fakeSource({ level: 10, muted: true });
  const app = fakeSource({ name: 'Game' });
  const warnings = [];
  const log = { warn: (event, d) => warnings.push([event, d.kind]), info() {}, error() {} };
  const live = createLiveData({ sources: { volume, app }, every: fast, log });
  try {
    let a = 0;
    let b = 0;
    const stopA = live.watch(['volume'], () => a++);
    await waitFor(() => a === 1);
    const stopB = live.watch(['volume', 'media'], () => b++);
    await waitFor(() => b === 1);
    assert.deepEqual(live.values(['volume', 'media']), { volume: { level: 10, muted: true }, media: null });
    stopA();
    stopB();

    app.fail = new Error('boom');
    let c = 0;
    const stopC = live.watch(['app'], () => c++);
    await waitFor(() => c === 1);
    assert.deepEqual(live.values(['app']), { app: null });
    await sleep(60);
    assert.deepEqual(warnings, [['live-read-failed', 'app']], 'logged once');
    stopC();
  } finally { live.close(); }
});

test('a slow kind does not hold the first call past firstWaitMs', async () => {
  const media = { name: 'slow', read: () => new Promise(() => {}) };
  const live = createLiveData({ sources: { media, system: fakeSource({ cpu: 1, ram: 2 }) }, every: fast, firstWaitMs: 60 });
  try {
    let n = 0;
    live.watch(['media', 'system'], () => n++);
    await waitFor(() => n === 1, 500);
    assert.deepEqual(live.values(['media', 'system']), { system: { cpu: 1, ram: 2 } });
  } finally { live.close(); }
});

test('the cover is there only while media is watched', async () => {
  const cover = makeCover(PNG);
  const media = fakeSource({ title: 'T', artist: 'A', album: '', status: 'playing', cover: cover.hash });
  media.cover = () => cover;
  const live = createLiveData({ sources: { media }, every: fast });
  try {
    assert.equal(live.cover(), null);
    let n = 0;
    const stop = live.watch(['media'], () => n++);
    await waitFor(() => n === 1);
    assert.equal(live.cover(), cover);
    stop();
    assert.equal(live.cover(), null);
  } finally { live.close(); }
});

/* ---------- Sources and parsers ---------- */

test('the app in front is its name, never its title; the title-only provider gives null', async () => {
  assert.deepEqual(await appSource({ active: async () => ({ exe: 'Game.exe', name: 'Game', title: 'secret.txt - Game' }) }).read(), { name: 'Game' });
  assert.deepEqual(await appSource({ active: async () => ({ exe: 'obs64.exe', name: '', title: 'x' }) }).read(), { name: 'obs64' });
  assert.equal(await appSource({ active: async () => ({ title: 'Only a title' }) }).read(), null);
  assert.equal(await appSource({ active: async () => null }).read(), null);
});

test('wpctl and pactl answers become a level from 0 to 100 and a mute', () => {
  assert.deepEqual(parseWpctl('Volume: 0.40\n'), { level: 40, muted: false });
  assert.deepEqual(parseWpctl('Volume: 1.50 [MUTED]\n'), { level: 100, muted: true }, 'past 100 % reads as 100');
  assert.equal(parseWpctl('nothing'), null);
  assert.deepEqual(parsePactl('Volume: front-left: 26214 /  40% / -23.87 dB,   front-right: 32768 /  50% / -18.06 dB\n        balance 0.10\n', 'Mute: no\n'), { level: 50, muted: false });
  assert.deepEqual(parsePactl('Volume: mono: 98304 / 150% / 10.57 dB\n', 'Mute: yes\n'), { level: 100, muted: true });
  assert.equal(parsePactl('', 'Mute: no'), null);
});

test('busctl answers: the MPRIS players, then a player\'s status and metadata', () => {
  const names = JSON.stringify({ type: 'as', data: [[':1.2', 'org.freedesktop.Notifications', 'org.mpris.MediaPlayer2.firefox.instance_1_23', 'org.mpris.MediaPlayer2.playerctld', 'org.mpris.MediaPlayer2.bad name']] });
  assert.deepEqual(parsePlayers(names), ['org.mpris.MediaPlayer2.firefox.instance_1_23']);
  assert.deepEqual(parsePlayers('not json'), []);
  const out = JSON.stringify({ type: 's', data: 'Playing' }) + '\n' + JSON.stringify({ type: 'a{sv}', data: {
    'xesam:title': { type: 's', data: 'Año — uno' },
    'xesam:artist': { type: 'as', data: ['A', 'B'] },
    'xesam:album': { type: 's', data: 'Disco' },
    'mpris:artUrl': { type: 's', data: 'file:///tmp/cover.png' },
  } }) + '\n';
  assert.deepEqual(parsePlayer(out), { status: 'playing', title: 'Año — uno', artist: 'A, B', album: 'Disco', artUrl: 'file:///tmp/cover.png' });
  assert.equal(parsePlayer(JSON.stringify({ type: 's', data: 'Paused' }) + '\n' + JSON.stringify({ type: 'a{sv}', data: {} })).status, 'paused');
  assert.equal(parsePlayer('{}'), null);
});

test('CPU use is the time not idle between two readings; RAM is the share in use', async () => {
  assert.equal(cpuUse({ idle: 100, total: 200 }, { idle: 150, total: 300 }), 50);
  assert.equal(cpuUse({ idle: 1, total: 1 }, { idle: 1, total: 1 }), null);
  let n = 0;
  const cpus = () => { n++; return [{ times: { user: n * 30, sys: 0, idle: n * 70, nice: 0, irq: 0 } }]; };
  const s = createSystem({ cpus, totalmem: () => 1000, freemem: () => 250, sampleMs: 1 });
  assert.deepEqual(await s.read(), { cpu: 30, ram: 75 });
});

test('a cover is an image of a known type, not too big; texts are cut', () => {
  assert.equal(imageType(PNG), 'image/png');
  assert.equal(imageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0])), 'image/jpeg');
  assert.equal(imageType(Buffer.from('<svg onload=alert(1)>')), null);
  assert.equal(makeCover(Buffer.from('not an image at all')), null);
  assert.equal(makeCover(Buffer.alloc(3 * 1024 * 1024)), null);
  assert.match(makeCover(PNG).hash, /^[0-9a-f]{16}$/);
  assert.equal(clip('x'.repeat(500)).length, 200);
});

/* ---------- Server ---------- */

// A hub the test drives: watch() records what's watched; set() changes values and tells watchers
function fakeLive() {
  const values = {};
  const watchers = new Set();
  const live = {
    watched: [],
    coverNow: null,
    watch(kinds, cb) { const w = { kinds, cb }; watchers.add(w); live.watched.push(kinds); return () => watchers.delete(w); },
    values: (kinds) => Object.fromEntries(kinds.filter((k) => k in values).map((k) => [k, values[k]])),
    cover: () => live.coverNow,
    set(kind, v) { values[kind] = v; for (const w of watchers) if (w.kinds.includes(kind)) w.cb(); },
    active: () => watchers.size,
  };
  return live;
}

async function serverSetup() {
  const user = makeShardDir({
    mine: { manifest: { id: 'mine', permissions: { state: ['volume', 'media'] } } },
    plain: { manifest: { id: 'plain', permissions: { keys: ['f13'] } } },
  });
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'libreshard-live-srv-'));
  const store = new ShardStore({ dirs: [{ dir: user, bundled: false }], installDir: user, stateFile: path.join(data, 'shards-state.json') });
  store.approve('mine');
  const live = fakeLive();
  const ctx = await start({ store, liveData: live });
  const cleanup = async () => {
    closeClients();
    await new Promise((r) => ctx.server.close(r));
    store.close();
    [user, data].forEach((d) => fs.rmSync(d, { recursive: true, force: true }));
  };
  return { ...ctx, store, live, user, cleanup };
}

test('a tablet gets live data only for the shard it has open, only what was approved, at most 4 times a second', async () => {
  const t = await serverSetup();
  try {
    const c = await authed(t);
    c.send({ type: 'watch', shard: 'mine' });
    await sleep(50);
    assert.equal(t.live.active(), 0, 'not open on this tablet');
    c.send({ type: 'open', shard: 'plain' });
    c.send({ type: 'watch', shard: 'plain' });
    await sleep(50);
    assert.equal(t.live.active(), 0, 'a shard without live data watches nothing');

    c.send({ type: 'open', shard: 'mine' });
    c.send({ type: 'watch', shard: 'mine' });
    await waitFor(() => t.live.active() === 1);
    assert.deepEqual(t.live.watched.at(-1), ['volume', 'media']);
    t.live.set('volume', { level: 30, muted: false });
    assert.deepEqual(await c.next(), { type: 'state', shard: 'mine', values: { volume: { level: 30, muted: false } } });

    // A burst: only the latest values go, a quarter of a second later
    const sent = Date.now();
    for (let i = 31; i <= 40; i++) t.live.set('volume', { level: i, muted: false });
    const m = await c.next();
    assert.equal(m.values.volume.level, 40);
    assert.ok(Date.now() - sent >= 200, 'held until the quarter second was up');
    await sleep(300);
    assert.equal(c.inbox.length, 0, 'one message for the whole burst');

    // A pause doesn't stop it; going back to the menu does
    await t.server.setPaused(true);
    t.live.set('volume', { level: 1, muted: true });
    const after = await c.next();
    assert.ok(after.type === 'paused' || after.type === 'state');
    c.send({ type: 'open', shard: null });
    await waitFor(() => t.live.active() === 0);
  } finally { await t.cleanup(); }
});

test('watching stops when the tablet leaves, and follows what an update leaves approved', async () => {
  const t = await serverSetup();
  try {
    const c = await authed(t);
    c.send({ type: 'open', shard: 'mine' });
    c.send({ type: 'watch', shard: 'mine' });
    await waitFor(() => t.live.active() === 1);
    // The shard now asks for something new: the approved kinds go on, the new one waits
    fs.writeFileSync(path.join(t.user, 'mine', 'manifest.json'), JSON.stringify({ id: 'mine', permissions: { state: ['volume', 'media', 'app'] } }));
    t.store.load();
    await sleep(50);
    assert.deepEqual(t.live.watched.at(-1), ['volume', 'media']);
    // Then it drops media: the watch follows
    fs.writeFileSync(path.join(t.user, 'mine', 'manifest.json'), JSON.stringify({ id: 'mine', permissions: { state: ['volume'] } }));
    t.store.load();
    await waitFor(() => t.live.watched.at(-1).join() === 'volume');
    assert.equal(t.live.active(), 1);
    // Disabled: nothing more, and the tablet hears it has nothing to show
    t.store.setEnabled('mine', false);
    await waitFor(() => t.live.active() === 0);
    await waitFor(() => c.inbox.some((m) => m.type === 'state' && Object.keys(m.values).length === 0));

    t.store.setEnabled('mine', true);
    const d = await authed(t);
    d.send({ type: 'open', shard: 'mine' });
    d.send({ type: 'watch', shard: 'mine' });
    await waitFor(() => t.live.active() === 1);
    d.ws.close();
    await waitFor(() => t.live.active() === 0);
  } finally { await t.cleanup(); }
});

test('the cover is served only to a device watching media, with its hash, as an image that runs nothing', async () => {
  const t = await serverSetup();
  try {
    const cover = makeCover(PNG);
    t.live.coverNow = cover;
    const c = await authed(t);
    const url = (session, v = cover.hash) => `${t.base}/live/${session}/mine/cover?v=${v}`;
    assert.equal((await fetch(url(c.session))).status, 404, 'not watching yet');
    c.send({ type: 'open', shard: 'mine' });
    c.send({ type: 'watch', shard: 'mine' });
    await waitFor(() => t.live.active() === 1);
    const r = await fetch(url(c.session));
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'image/png');
    assert.equal(r.headers.get('content-security-policy'), "default-src 'none'");
    assert.deepEqual(Buffer.from(await r.arrayBuffer()), PNG);
    assert.equal((await fetch(url(c.session, '0000000000000000'))).status, 404, 'an old hash');
    assert.equal((await fetch(url('f'.repeat(32)))).status, 404, 'an unknown session');
    assert.equal((await fetch(`${t.base}/live/${c.session}/plain/cover?v=${cover.hash}`)).status, 404, 'another shard');
  } finally { await t.cleanup(); }
});
