// Locking the PC and the GPU's use (0.8.2): the "lock" target (actions.js, live/lock.js, the
// server), GPU use from PDH's items and the Linux driver files (live/gpu-*.js), system.gpu in live
// data (live/system.js) and {gpu} in panels.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { validateActions, fitsKind, resolveActions, publicActions } = require('../actions');
const { ShardStore } = require('../shard-store');
const { createLock, createLinuxLock, linuxCommands } = require('../live/lock');
const { adapterUse, pickAdapter } = require('../live/gpu-windows');
const { createLinuxGpu, parseNvidia } = require('../live/gpu-linux');
const { createSystem } = require('../live/system');
const { stateOf } = require('../live/audio');
const { validatePanel, buildShard, liveKinds } = require('../panel-format');
const { makeShardDir, start, closeClients, authed, waitFor } = require('./helpers');

const LOCK = { builtin: 'lock' };
const WINDOWS = { os: 'windows', desktop: null };

/* ---------- The lock ---------- */

test('a button may lock the PC, also as a manifest\'s default; a slider never does', () => {
  const { errors, actions } = validateActions([{ id: 'lock', label: 'Lock', default: LOCK }]);
  assert.deepEqual(errors, []);
  assert.deepEqual(actions[0].default, LOCK);
  assert.equal(validateActions([{ id: 'x', label: 'X', kind: 'value', default: LOCK }]).actions.length, 0);
  assert.equal(fitsKind('keys', LOCK), true);
  assert.equal(fitsKind('value', LOCK), false);
  const resolved = resolveActions([{ id: 'lock', label: 'Lock', kind: 'keys', default: LOCK }], { system: WINDOWS, bindings: new Map(), approveAll: true });
  assert.deepEqual(publicActions(resolved), { lock: LOCK });
  assert.equal(stateOf({ binding: LOCK }, { apps: {}, output: null, mic: null }), undefined, 'no state to follow');
});

test('Linux locks with loginctl, xflock4 first on XFCE, and xdg-screensaver last', async () => {
  assert.deepEqual(linuxCommands({ XDG_CURRENT_DESKTOP: 'ubuntu:GNOME' }).map((c) => c[0]), ['loginctl', 'xdg-screensaver']);
  assert.deepEqual(linuxCommands({ XDG_CURRENT_DESKTOP: 'XFCE' }).map((c) => c[0]), ['xflock4', 'loginctl', 'xdg-screensaver']);
  const ran = [];
  const runner = (answers) => async (cmd, args) => {
    ran.push([cmd, ...args].join(' '));
    const a = answers[cmd];
    if (a === 'ok') return '';
    throw Object.assign(new Error(cmd), a === 'missing' ? { code: 'ENOENT' } : { code: 1 });
  };
  assert.deepEqual(await createLinuxLock({ run: runner({ loginctl: 'ok' }), env: { XDG_CURRENT_DESKTOP: 'GNOME' } }).lock(), { ok: true });
  assert.deepEqual(ran, ['loginctl lock-session']);
  ran.length = 0;
  assert.deepEqual(await createLinuxLock({ run: runner({ xflock4: 'fails', loginctl: 'ok' }), env: { XDG_CURRENT_DESKTOP: 'XFCE' } }).lock(), { ok: true });
  assert.deepEqual(ran, ['xflock4', 'loginctl lock-session']);
  assert.deepEqual(await createLinuxLock({ run: runner({ loginctl: 'missing', 'xdg-screensaver': 'missing' }), env: {} }).lock(), { ok: false, reason: 'unavailable' });
  assert.deepEqual(await createLinuxLock({ run: runner({ loginctl: 'fails', 'xdg-screensaver': 'missing' }), env: {} }).lock(), { ok: false, reason: 'failed' });
  assert.equal(createLock({ platform: 'darwin' }), null);
});

test('pressing a lock action runs the PC\'s lock, and a failure says which target failed', async () => {
  const user = makeShardDir({ mine: { manifest: { id: 'mine', version: '1.0.0', actions: [{ id: 'lock', label: 'Lock', default: LOCK }] } } });
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'libreshard-lock-'));
  const store = new ShardStore({
    dirs: [{ dir: user, bundled: false }], installDir: user, system: WINDOWS,
    stateFile: path.join(data, 'shards-state.json'), bindingsFile: path.join(data, 'action-bindings.json'),
  });
  store.approve('mine');
  let answer = { ok: true };
  let locks = 0;
  const s = await start({ store, triggers: { lock: async () => { locks++; return answer; } } });
  try {
    const c = await authed(s);
    c.send({ type: 'press', shard: 'mine', action: 'lock' });
    await waitFor(() => locks === 1);
    await new Promise((r) => setTimeout(r, 320));
    answer = { ok: false, reason: 'failed' };
    c.send({ type: 'press', shard: 'mine', action: 'lock' });
    assert.deepEqual(await c.next(), { type: 'error', code: 'builtin-failed', builtin: 'lock', reason: 'failed' });
    assert.equal(s.keyboard.events.length, 0, 'no key pressed');
  } finally {
    closeClients();
    s.pairing.stop();
    await new Promise((r) => s.server.close(r));
    store.close();
    [user, data].forEach((d) => fs.rmSync(d, { recursive: true, force: true }));
  }
});

/* ---------- The GPU ---------- */

const CARD = '0x00000000_0x000154eb';
const item = (pid, luid, eng, type, value, status = 0) => ({ name: `pid_${pid}_luid_${luid}_phys_0_eng_${eng}_engtype_${type}`, status, value });

test('Windows: an adapter\'s use is its busiest engine, adding up the processes', () => {
  const items = [
    item(100, '0x00000000_0x000154EB', 0, '3D', 30), item(200, '0x00000000_0x000154EB', 0, '3D', 25.4),
    item(100, '0x00000000_0x000154EB', 3, 'VideoDecode', 40),
    item(300, '0x00000000_0x00017d1d', 0, '3D', 90), // the integrated GPU
    item(400, '0x00000000_0x000154EB', 1, 'Copy', 99, 0xc0000bc6), // invalid data
  ];
  assert.equal(adapterUse(items, CARD), 55);
  assert.equal(adapterUse([item(1, CARD, 0, '3D', 70), item(2, CARD, 0, '3D', 70)], CARD), 100, 'never past 100');
  assert.equal(adapterUse(items, '0x00000000_0x00000001'), null, 'no engine of that adapter');
  assert.equal(pickAdapter([
    { luid: 'igpu', dedicated: 512e6, software: false },
    { luid: 'card', dedicated: 16e9, software: false },
    { luid: 'basic', dedicated: 32e9, software: true },
  ]), 'card');
  assert.equal(pickAdapter([{ luid: 'basic', dedicated: 0, software: true }]), null);
});

function fakeSysfs(files) {
  return {
    readdir: async () => Object.keys(files).map((f) => f.split('/')[4]).filter((v, i, a) => a.indexOf(v) === i),
    readFile: async (f) => { if (!(f in files)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); return files[f]; },
  };
}

test('Linux: amdgpu\'s busy file, or nvidia-smi, from the GPU with the most memory', async () => {
  assert.deepEqual(parseNvidia('37, 8192\n5, 4096\n[N/A], 2048\n'), [{ index: 0, use: 37, memory: 8192 }, { index: 1, use: 5, memory: 4096 }]);
  const files = {
    '/sys/class/drm/card0/device/gpu_busy_percent': '12\n', '/sys/class/drm/card0/device/mem_info_vram_total': String(512 * 2 ** 20),
    '/sys/class/drm/card1/device/gpu_busy_percent': '64\n', '/sys/class/drm/card1/device/mem_info_vram_total': String(16384 * 2 ** 20),
  };
  const noNvidia = async () => { throw Object.assign(new Error('nvidia-smi'), { code: 'ENOENT' }); };
  const amd = createLinuxGpu({ run: noNvidia, ...fakeSysfs(files) });
  assert.equal(await amd.read(), 64, 'the card, not the integrated GPU');
  files['/sys/class/drm/card1/device/gpu_busy_percent'] = '65\n';
  assert.equal(await amd.read(), 65);
  let calls = 0;
  const nvidia = createLinuxGpu({ run: async () => { calls++; return '41, 24576\n'; }, ...fakeSysfs(files) });
  assert.equal(await nvidia.read(), 41, 'more memory than the AMD card');
  assert.equal(await createLinuxGpu({ run: noNvidia, readdir: async () => ['card0', 'renderD128'], readFile: async () => { throw new Error('no'); } }).read(), null, 'Intel: nothing to read');
  nvidia.reset();
  await nvidia.read();
  assert.equal(calls, 4, 'picked again after a reset: two calls each time');
});

test('system.gpu comes with CPU and RAM when the PC can tell, and a broken GPU source is dropped', async () => {
  let n = 0;
  const cpus = () => { n++; return [{ times: { user: n * 30, sys: 0, idle: n * 70, nice: 0, irq: 0 } }]; };
  const calls = [];
  const gpu = { sample: () => calls.push('sample'), read: () => { calls.push('read'); return 42; }, reset: () => calls.push('reset') };
  const s = createSystem({ cpus, totalmem: () => 1000, freemem: () => 250, sampleMs: 1, gpu });
  assert.deepEqual(await s.read(), { cpu: 30, ram: 75, gpu: 42 });
  s.reset();
  assert.deepEqual(calls, ['sample', 'read', 'reset']);
  const unknown = createSystem({ cpus, totalmem: () => 1000, freemem: () => 250, sampleMs: 1, gpu: { read: () => null } });
  assert.deepEqual(await unknown.read(), { cpu: 30, ram: 75 }, 'left out while unknown');
  let reads = 0;
  const broken = createSystem({ cpus, totalmem: () => 1000, freemem: () => 250, sampleMs: 1, gpu: { read: () => { reads++; throw new Error('PDH'); } } });
  assert.deepEqual(await broken.read(), { cpu: 30, ram: 75 });
  await broken.read();
  assert.equal(reads, 1, 'not asked again');
});

/* ---------- Panels ---------- */

test('a panel with {gpu} reads system data and needs 0.8.2; one with a lock button keeps it as the default', () => {
  const panel = (label, actions = []) => validatePanel({
    format: 2, grid: { cols: 2, rows: 1 }, actions,
    pages: [{ id: 'p', name: 'P', buttons: [{ id: 'a', type: 'label', label, col: 0, row: 0 }, ...actions.map((a, i) => ({ id: 'b' + i, type: 'press', action: a.id, col: 1, row: 0 }))] }],
  });
  const gpu = panel('GPU {gpu}%');
  assert.deepEqual(gpu.warnings, []);
  assert.deepEqual(liveKinds(gpu.panel), ['system']);
  const built = buildShard({ panel: gpu.panel, meta: { name: 'GPU' } }).manifest;
  assert.equal(built.minAppVersion, '0.8.2');
  assert.deepEqual(built.permissions, { state: ['system'] });
  assert.equal(buildShard({ panel: panel('CPU {cpu}%').panel, meta: { name: 'CPU' } }).manifest.minAppVersion, '0.7.2', '{cpu} alone still needs 0.7.2');
  const lock = buildShard({ panel: panel('', [{ id: 'lock', default: LOCK }]).panel, meta: { name: 'Lock' } }).manifest;
  assert.deepEqual(lock.actions[0].default, LOCK);
  assert.equal(lock.minAppVersion, '0.8.2');
});
