// The installed connectors (connectors/store.js): bundled and user folders, on/off, settings,
// secrets that only the connector sees, and its own data
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ConnectorStore, DATA_MAX } = require('../connectors/store');

const manifest = (id, extra = {}) => ({
  id, type: 'connector', name: id.toUpperCase(), version: '1.0.0',
  settings: [
    { id: 'host', type: 'host', label: 'Host', default: '127.0.0.1' },
    { id: 'port', type: 'number', label: 'Port', default: 4455, min: 1, max: 65535 },
    { id: 'password', type: 'secret', label: 'Password' },
  ],
  connect: ['ws://{host}:{port}'],
  ...extra,
});

function writeConnector(base, folder, m, files = { 'connector.js': '// hi' }) {
  const root = path.join(base, folder);
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, 'manifest.json'), JSON.stringify(m));
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(root, name), content);
  return root;
}

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'libreshard-connectors-'));
  const paths = { dir: path.join(dir, 'user'), bundledDir: path.join(dir, 'bundled'), stateFile: path.join(dir, 'connectors.json'), dataDir: path.join(dir, 'data') };
  const make = () => { const s = new ConnectorStore({ ...paths, appVersion: '0.8.0' }); s.load(); return s; };
  return { dir, paths, make, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('bundled and user connectors load; broken folders are listed as rejected', () => {
  const t = setup();
  try {
    writeConnector(t.paths.bundledDir, 'obs', manifest('obs'));
    writeConnector(t.paths.dir, 'mine', manifest('mine'));
    writeConnector(t.paths.dir, 'wrong-folder', manifest('other'));
    writeConnector(t.paths.dir, 'nomain', manifest('nomain'), {});
    writeConnector(t.paths.dir, 'obs', manifest('obs'));
    writeConnector(t.paths.dir, 'bad', { id: 'bad' });
    const s = t.make();
    assert.deepEqual(s.all().map((e) => [e.id, e.bundled, e.enabled]), [['obs', true, false], ['mine', false, true]], 'a bundled one starts off');
    const why = Object.fromEntries(s.rejected.map((r) => [r.folder, r.errors.join(' ')]));
    assert.match(why['wrong-folder'], /named like its id/);
    assert.match(why.nomain, /missing/);
    assert.match(why.obs, /bundled/);
    assert.match(why.bad, /"type"/);
  } finally { t.cleanup(); }
});

test('installing copies the folder, keeps settings across updates, and uninstalling removes everything', async () => {
  const t = setup();
  try {
    const src = writeConnector(path.join(t.dir, 'src'), 'mine', manifest('mine'));
    const s = t.make();
    const e = s.install(src, manifest('mine'), { source: { kind: 'url', host: 'example.com', evil: 1 } });
    assert.equal(e.enabled, true);
    assert.deepEqual(e.source, { kind: 'url', host: 'example.com' });
    // From the gallery (0.8.2) it keeps the entry's id, to tell when it has a new version
    assert.deepEqual(s.install(src, manifest('mine'), { source: { kind: 'gallery', id: 'mine', connector: true } }).source, { kind: 'gallery', id: 'mine' });
    assert.deepEqual(s.install(src, manifest('mine'), { source: { kind: 'gallery', id: '../x' } }).source, { kind: 'gallery' });
    assert.ok(fs.existsSync(path.join(t.paths.dir, 'mine', 'connector.js')));
    await s.setSettings('mine', { host: '192.168.1.9', password: 'pw' });
    s.setData('mine', { n: 1 });
    s.setEnabled('mine', false);
    s.install(src, manifest('mine', { version: '1.1.0' }));
    assert.equal(s.get('mine').enabled, true, 'an approved update starts enabled');
    assert.equal(s.settingsOf('mine').values.host, '192.168.1.9');
    assert.equal((await s.forConnector('mine')).password, 'pw');
    s.uninstall('mine');
    assert.equal(s.get('mine'), null);
    assert.equal(fs.existsSync(s.dataFile('mine')), false);
    assert.equal(t.make().state.mine, undefined);
  } finally { t.cleanup(); }
});

test('bundled connectors start off, can be turned on and off, but not uninstalled or replaced', () => {
  const t = setup();
  try {
    writeConnector(t.paths.bundledDir, 'obs', manifest('obs'));
    const s = t.make();
    assert.throws(() => s.uninstall('obs'), /only be disabled/);
    assert.throws(() => s.install(t.paths.bundledDir, manifest('obs')), /bundled/);
    s.setEnabled('obs', true);
    assert.equal(t.make().get('obs').enabled, true, 'saved');
    s.setEnabled('obs', false);
    assert.equal(t.make().get('obs').enabled, false, 'saved');
  } finally { t.cleanup(); }
});

test('secrets are stored encrypted, never shown to the PC window, and only the connector gets them', async () => {
  const t = setup();
  try {
    writeConnector(t.paths.dir, 'mine', manifest('mine'));
    const s = new ConnectorStore({ ...t.paths, appVersion: '0.8.0', secrets: { encrypt: (v) => 'enc:' + [...v].reverse().join(''), decrypt: (v) => [...v.slice(4)].reverse().join('') } });
    s.load();
    assert.deepEqual(s.settingsOf('mine'), { values: { host: '127.0.0.1', port: 4455 }, secrets: { password: false } });
    await s.setSettings('mine', { password: 'hunter2', port: 4456 });
    assert.deepEqual(s.settingsOf('mine'), { values: { host: '127.0.0.1', port: 4456 }, secrets: { password: true } });
    assert.equal(JSON.parse(fs.readFileSync(t.paths.stateFile, 'utf8')).mine.secrets.password, 'enc:2retnuh');
    assert.equal(fs.readFileSync(t.paths.stateFile, 'utf8').includes('hunter2'), false);
    assert.equal((await s.forConnector('mine')).password, 'hunter2');
    await s.setSettings('mine', { port: 4457 });
    assert.equal((await s.forConnector('mine')).password, 'hunter2', 'a missing secret stays');
    await s.setSettings('mine', { password: '' });
    assert.equal((await s.forConnector('mine')).password, '', "'' removes it");
    await assert.rejects(s.setSettings('mine', { password: 'x'.repeat(501) }), /Invalid value/);
    await assert.rejects(s.setSettings('mine', { host: 'not a host!' }), /./);
    await assert.rejects(s.setSettings('mine', { nope: 1 }), /Unknown setting/);
    await s.setSettings('mine', { password: 'a' });
    s.resetSettings('mine');
    assert.deepEqual(s.settingsOf('mine'), { values: { host: '127.0.0.1', port: 4455 }, secrets: { password: false } });
  } finally { t.cleanup(); }
});

test('a secret that can no longer be decrypted is empty, not an error', async () => {
  const t = setup();
  try {
    writeConnector(t.paths.dir, 'mine', manifest('mine'));
    const s = t.make();
    await s.setSettings('mine', { password: 'pw' });
    s.secrets = { encrypt: (v) => v, decrypt: () => { throw new Error('other PC'); } };
    assert.equal((await s.forConnector('mine')).password, '');
  } finally { t.cleanup(); }
});

test("a connector's own data is kept up to 256 KB", () => {
  const t = setup();
  try {
    writeConnector(t.paths.dir, 'mine', manifest('mine'));
    const s = t.make();
    assert.equal(s.data('mine'), null);
    s.setData('mine', { a: [1, 2] });
    assert.deepEqual(t.make().data('mine'), { a: [1, 2] });
    assert.throws(() => s.setData('mine', 'x'.repeat(DATA_MAX)), /256 KB/);
    assert.throws(() => s.data('ghost'), /Unknown connector/);
  } finally { t.cleanup(); }
});
