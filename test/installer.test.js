const test = require('node:test');
const assert = require('node:assert/strict');
const { validateActions } = require('../actions');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { prepare, extractZip } = require('../installer');
const { makeZip } = require('./zip');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'libreshard-inst-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const manifest = (extra = {}) => JSON.stringify({ id: 'demo', name: 'Demo', version: '1.0.0', permissions: { keys: ['f13', 'ctrl+s'] }, ...extra });
let n = 0;
const writeZip = (entries) => {
  const file = path.join(tmp, `z${++n}.zip`);
  fs.writeFileSync(file, makeZip(entries));
  return file;
};

test('a zip with the shard at its root is prepared for review', async () => {
  const r = await prepare(writeZip([
    { name: 'manifest.json', data: manifest() },
    { name: 'index.html', data: '<button data-key="f13">x</button>' },
    { name: 'img/', data: '' },
    { name: 'img/a.png', data: 'png' },
  ]));
  try {
    assert.ok(r.ok, (r.errors || []).join());
    assert.equal(r.manifest.id, 'demo');
    assert.deepEqual(r.size, { files: 3, bytes: Buffer.byteLength(manifest()) + 33 + 3, jsBytes: 0 });
    assert.equal(r.kind, 'shard');
    assert.deepEqual(r.risk.dangerous, []);
    assert.equal(r.update, null);
  } finally { r.cleanup(); }
});

test('a zip with the shard inside one folder works too, and .libreshard is a zip', async () => {
  const file = writeZip([
    { name: 'my-shard/manifest.json', data: manifest() },
    { name: 'my-shard/index.html', data: 'x' },
    { name: '__MACOSX/junk', data: 'x' },
  ]);
  const libreshard = file.replace(/\.zip$/, '.libreshard');
  fs.renameSync(file, libreshard);
  const r = await prepare(libreshard);
  try {
    assert.ok(r.ok, (r.errors || []).join());
    assert.equal(path.basename(r.root), 'my-shard');
  } finally { r.cleanup(); }
});

test('entries that escape the folder are refused', async () => {
  for (const name of ['../evil.txt', 'a/../../evil.txt', '/abs.txt', 'C:/evil.txt']) {
    await assert.rejects(prepare(writeZip([{ name: 'manifest.json', data: manifest() }, { name, data: 'x' }])), /path|invalid|absolute/i, name);
  }
  assert.ok(!fs.existsSync(path.join(os.tmpdir(), 'evil.txt')));
});

test('symlinks inside a zip are skipped', async () => {
  const dir = await extractZip(writeZip([
    { name: 'manifest.json', data: manifest() },
    { name: 'link', data: '/etc/passwd', symlink: true },
  ]));
  try {
    assert.ok(fs.existsSync(path.join(dir, 'manifest.json')));
    assert.ok(!fs.existsSync(path.join(dir, 'link')));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the size and file count limits are enforced while extracting, and leave nothing behind', async () => {
  // Its own temporary folder: other test files extract zips at the same time
  const own = fs.mkdtempSync(path.join(os.tmpdir(), 'libreshard-limits-'));
  try {
    const big = writeZip([{ name: 'manifest.json', data: manifest() }, { name: 'big.bin', data: 'x'.repeat(5000) }]);
    await assert.rejects(extractZip(big, { maxBytes: 1000, maxFiles: 100 }, { tmp: own }), /larger than/);
    const many = writeZip(Array.from({ length: 12 }, (_, i) => ({ name: `f${i}.txt`, data: 'x' })));
    await assert.rejects(extractZip(many, { maxBytes: 1e6, maxFiles: 10 }, { tmp: own }), /more than 10 files/);
    assert.deepEqual(fs.readdirSync(own), [], 'failed extractions remove their temporary folder');
  } finally {
    fs.rmSync(own, { recursive: true, force: true });
  }
});

test('invalid shards explain why', async () => {
  const cases = [
    [[{ name: 'readme.txt', data: 'x' }], /No manifest\.json/],
    [[{ name: 'manifest.json', data: '{ nope' }, { name: 'index.html', data: 'x' }], /not valid JSON/],
    [[{ name: 'manifest.json', data: manifest({ id: 'Bad Id' }) }, { name: 'index.html', data: 'x' }], /"id"/],
    [[{ name: 'manifest.json', data: manifest() }], /no index\.html/],
  ];
  for (const [entries, error] of cases) {
    const r = await prepare(writeZip(entries));
    assert.ok(!r.ok);
    assert.match(r.errors.join(), error);
  }
  assert.match((await prepare(path.join(tmp, 'z1.zip').replace('.zip', '.txt')).catch((e) => ({ errors: [e.message] }))).errors.join(), /ENOENT|Pick/);
  const notZip = path.join(tmp, 'fake.zip');
  fs.writeFileSync(notZip, 'not a zip');
  await assert.rejects(prepare(notZip), /Not a valid zip/);
});

test('a folder can be prepared directly', async () => {
  const dir = path.join(tmp, 'folder-shard');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'manifest.json'), manifest({ permissions: { keys: ['win+r', ...'abcdefghij'.split(''), 'enter'] } }));
  fs.writeFileSync(path.join(dir, 'index.html'), 'x');
  const r = await prepare(dir);
  assert.ok(r.ok);
  assert.equal(r.root, dir);
  assert.ok(r.risk.warning, 'win+r plus typing plus enter is flagged');
});

test('updates show the version and the key changes; bundled and linked ids are refused', async () => {
  const file = writeZip([{ name: 'manifest.json', data: manifest({ version: '2.0.0', permissions: { keys: ['f13', 'f14'] } }) }, { name: 'index.html', data: 'x' }]);
  const existing = { bundled: false, linked: false, manifest: { version: '1.0.0', keys: ['f13', 'ctrl+s'] } };
  const r = await prepare(file, { existing });
  try {
    assert.deepEqual(r.update, { fromVersion: '1.0.0', addedKeys: ['f14'], removedKeys: ['ctrl+s'], addedState: [], addedPointer: false, addedConnectors: [], changedActions: [], removedActions: [] });
  } finally { r.cleanup(); }
  assert.match((await prepare(file, { existing: { ...existing, bundled: true } })).errors.join(), /bundled/);
  assert.match((await prepare(file, { existing: { ...existing, linked: true } })).errors.join(), /linked/);
});

test('the review lists each action with its key on this system, and an update says which actions changed', async () => {
  const actions = [
    { id: 'mute', label: 'Mute', default: { windows: 'ctrl+shift+f13', linux: 'ctrl+shift+f1', xfce: 'ctrl+alt+m' } },
    { id: 'run', label: 'Run', default: 'win+r' },
    { id: 'boost', label: 'Boost' },
    { id: 'hello', label: 'Hello', default: { macro: [{ text: 'echo hi' }, { keys: 'enter' }] } },
  ];
  const file = writeZip([{ name: 'manifest.json', data: manifest({ version: '2.0.0', actions }) }, { name: 'index.html', data: 'x' }]);
  // The installed entry's manifest was validated when it loaded
  const existing = { bundled: false, linked: false, manifest: { version: '1.0.0', keys: [], actions: validateActions([
    { id: 'mute', label: 'Mute', default: { windows: 'ctrl+shift+f13', linux: 'ctrl+shift+f1' } },
    { id: 'gone', label: 'Gone', default: 'f13' },
    { id: 'hello', label: 'Hello', default: { macro: [{ text: 'echo hi' }, { keys: 'enter' }] } },
  ]).actions } };
  const xfce = await prepare(file, { existing, system: { os: 'linux', desktop: 'xfce' } });
  const windows = await prepare(file, { existing, system: { os: 'windows', desktop: null } });
  try {
    assert.deepEqual(xfce.actions.map((a) => [a.id, a.default]), [
      ['mute', { keys: 'ctrl+alt+m' }], ['run', { keys: 'win+r' }], ['boost', null],
      ['hello', { macro: [{ text: 'echo hi' }, { keys: 'enter' }] }],
    ]);
    assert.deepEqual(xfce.update.changedActions, ['mute', 'run', 'boost'], 'on XFCE the key of mute changed');
    assert.deepEqual(windows.update.changedActions, ['run', 'boost']);
    assert.deepEqual(windows.update.removedActions, ['gone']);
    assert.deepEqual(windows.risk.dangerous, ['win+r'], 'the risk counts the actions\' keys');
    assert.ok(windows.risk.normal.includes('enter'), 'a macro\'s keys count too');
    assert.equal(windows.risk.warning, true, 'a system combo plus a macro that types text and presses Enter');
  } finally { xfce.cleanup(); windows.cleanup(); }
});

/* ---------- Connectors ---------- */

const connector = (extra = {}) => JSON.stringify({
  id: 'obs', type: 'connector', name: 'OBS', version: '1.0.0',
  settings: [{ id: 'host', type: 'host', label: 'Host', default: '127.0.0.1' }],
  connect: ['ws://{host}:4455'],
  actions: [{ id: 'record.toggle', label: 'Record' }],
  ...extra,
});

test('a connector is recognized by its type and prepared for its own review', async () => {
  const r = await prepare(writeZip([
    { name: 'obs/manifest.json', data: connector() },
    { name: 'obs/connector.js', data: 'Connector.log(1)' },
  ]));
  try {
    assert.ok(r.ok, (r.errors || []).join());
    assert.equal(r.kind, 'connector');
    assert.equal(r.manifest.connect[0].kind, 'user');
    assert.equal(r.size.jsBytes, 16);
    assert.equal(r.update, null);
    assert.equal(r.actions, undefined, 'no shard actions');
  } finally { r.cleanup(); }
});

test('a connector needs its main file, stays within its limits and lists what an update adds', async () => {
  const errs = async (entries, opts) => {
    const r = await prepare(writeZip(entries), opts);
    r.cleanup();
    return r.ok ? r : (r.errors || []).join(' ');
  };
  assert.match(await errs([{ name: 'manifest.json', data: connector() }]), /no "connector.js"/);
  assert.match(await errs([{ name: 'manifest.json', data: connector({ connect: ['ftp://x:1'] }) }, { name: 'connector.js', data: '' }]), /scheme/);
  assert.match(await errs([{ name: 'manifest.json', data: connector() }, { name: 'connector.js', data: 'x'.repeat(1024 * 1024 + 1) }]), /JavaScript/);
  assert.match(await errs([{ name: 'manifest.json', data: connector() }, { name: 'connector.js', data: '' }], { existingConnector: () => ({ bundled: true }) }), /bundled/);
  const before = require('../connectors/manifest').validateConnector(JSON.parse(connector())).manifest;
  const r = await errs([
    { name: 'manifest.json', data: connector({ version: '1.1.0', connect: ['ws://{host}:4455', 'https://example.com'] }) },
    { name: 'connector.js', data: '' },
  ], { existingConnector: (id) => (id === 'obs' ? { manifest: before } : null) });
  assert.deepEqual(r.update, { fromVersion: '1.0.0', addedConnect: ['https://example.com'], addedActions: [], addedState: [], addedSecrets: [], addedFiles: [] });
});
