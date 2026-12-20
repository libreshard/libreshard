const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ShardStore, cleanRule } = require('../shard-store');
const { validateManifest } = require('../manifest');
const { createBackup, readBackup, checkBackup } = require('../backup');
const { createZip: writeZip } = require('../zip');
const { makeShardDir } = require('./helpers');
const { makeZip } = require('./zip');
const { soundId } = require('../sounds');

// The app's settings as main.js declares them, enough for the checks
const SETTINGS = {
  port: { valid: (v) => Number.isInteger(v) && v >= 1024 && v <= 65535 },
  confirmDevices: { valid: (v) => typeof v === 'boolean' },
  language: { valid: (v) => ['auto', 'es', 'en'].includes(v) },
  panelBounds: { internal: true, valid: () => true },
  soundOutput: { local: true, valid: (v) => typeof v === 'string' },
};

const schema = [{ id: 'mode', type: 'select', label: 'Mode', options: ['a', 'b'] }, { id: 'on', type: 'toggle', label: 'On', default: true }];

// A PC with a bundled shard, an installed one (with a subfolder) and saved state, rules and settings
function pc() {
  const bundled = makeShardDir({ media: { manifest: { id: 'media', name: 'Media', permissions: { keys: ['playpause'] }, settings: schema } } });
  const user = makeShardDir({ mine: { manifest: { id: 'mine', name: 'Mine', version: '1.2.0', permissions: { keys: ['f13'] }, settings: schema }, files: { 'style.css': 'b{}' } } });
  fs.mkdirSync(path.join(user, 'mine', 'img'));
  fs.writeFileSync(path.join(user, 'mine', 'img', 'logo.svg'), '<svg/>');
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'libreshard-backup-'));
  const store = new ShardStore({
    dirs: [{ dir: bundled, bundled: true }, { dir: user, bundled: false }],
    installDir: user,
    stateFile: path.join(data, 'shards-state.json'),
    rulesFile: path.join(data, 'app-rules.json'),
  });
  const cleanup = () => [bundled, user, data].forEach((d) => fs.rmSync(d, { recursive: true, force: true }));
  return { store, user, data, cleanup };
}

test('a backup holds settings, rules, shard states and installed shards, and reads back the same', async () => {
  const a = pc();
  a.store.approve('mine');
  a.store.restoreState('mine', { favorite: true, position: 3, settings: { mode: 'b' } });
  a.store.restoreState('media', { disabled: true, tapSound: 'soft' });
  const rules = { mine: { mode: 'only', apps: [{ exe: 'game.exe' }] } };
  const zip = createBackup({
    appVersion: '0.3.0', config: { port: 7900, confirmDevices: true, language: 'es' }, rules,
    state: a.store.state, shards: a.store.all(), now: new Date('2026-11-12T10:00:00Z'),
  });
  const file = path.join(a.data, 'backup.zip');
  fs.writeFileSync(file, zip);

  const r = await readBackup(file, { settings: SETTINGS });
  try {
    assert.ok(r.ok, r.errors && r.errors.join());
    assert.deepEqual(r.data.config, { port: 7900, confirmDevices: true, language: 'es' });
    assert.deepEqual(r.data.appRules, { mine: { mode: 'only', apps: cleanRule(rules.mine).apps } });
    assert.deepEqual(r.data.shards, { mine: { favorite: true, position: 3, settings: { mode: 'b' } }, media: { disabled: true, tapSound: 'soft' } });
    assert.deepEqual(r.data.installed, ['mine'], 'only the shards the user installed, never bundled ones');
    assert.equal(r.data.appVersion, '0.3.0');
    assert.equal(r.data.createdAt, '2026-11-12T10:00:00.000Z');
    // The installed shard's files, subfolders included
    for (const f of ['manifest.json', 'index.html', 'style.css', 'img/logo.svg']) assert.ok(fs.existsSync(path.join(r.shardDir('mine'), f)), f);
    const raw = fs.readFileSync(path.join(r.dir, 'backup.json'), 'utf8');
    assert.ok(!raw.includes('approved'), 'key approvals are never saved');
  } finally {
    r.cleanup();
    a.cleanup();
  }
  assert.ok(!fs.existsSync(r.dir), 'the extracted copy is removed');
});

test('development links are not copied into a backup', () => {
  const a = pc();
  const dev = makeShardDir({ devshard: { manifest: { id: 'devshard', permissions: { keys: ['f15'] } } } });
  try {
    const { manifest } = validateManifest(JSON.parse(fs.readFileSync(path.join(dev, 'devshard', 'manifest.json'))));
    a.store.link(path.join(dev, 'devshard'), manifest);
    const zip = createBackup({ appVersion: '0.3.0', config: {}, rules: {}, state: a.store.state, shards: a.store.all() });
    assert.ok(!zip.includes(Buffer.from('shards/devshard/')));
    assert.ok(zip.includes(Buffer.from('shards/mine/')));
  } finally {
    fs.rmSync(dev, { recursive: true, force: true });
    a.cleanup();
  }
});

test('reading trusts nothing: unknown, internal or invalid values are dropped', () => {
  const r = checkBackup({
    app: 'LibreShard', format: 1, appVersion: 'x'.repeat(100), createdAt: 'yesterday',
    config: { port: 80, confirmDevices: 'yes', language: 'en', panelBounds: { x: 1 }, devices: [{ token: 'x' }], approved: ['f13'] },
    appRules: { mine: { mode: 'only', apps: ['notepad'] }, '../evil': { mode: 'any' }, bad: { mode: 'sometimes' } },
    shards: { mine: { disabled: 'no', favorite: true, position: -1, settings: { mode: 'b' }, approved: ['ctrl+alt+del'], tapSound: 'x'.repeat(40) }, 'Bad Id': {} },
    installed: ['mine', '../../etc', 42, 'mine'],
  }, SETTINGS);
  assert.ok(r.ok);
  assert.deepEqual(r.data.config, { language: 'en' });
  assert.deepEqual(r.data.appRules, { mine: { mode: 'only', apps: [{ match: 'notepad' }] } });
  assert.deepEqual(r.data.shards, { mine: { favorite: true, settings: { mode: 'b' } } });
  assert.deepEqual(r.data.installed, ['mine']);
  assert.equal(r.data.appVersion.length, 40);
  assert.equal(r.data.createdAt, null);
});

test('the keys picked for actions are read back checked one by one, in the same format version', () => {
  const r = checkBackup({
    app: 'LibreShard', format: 1,
    actionBindings: {
      disc: { mute: { keys: 'Ctrl+F13' }, talk: { none: true }, bad: { keys: 'ctrl+banana' }, 'Bad Id': { keys: 'f1' }, run: { keys: 'win+r' } },
      '../evil': { mute: { keys: 'f13' } },
      empty: { x: 'f13' },
      list: ['f13'],
    },
  }, SETTINGS);
  assert.ok(r.ok);
  assert.deepEqual(r.data.actionBindings, { disc: { mute: { keys: 'ctrl+f13' }, talk: { none: true }, run: { keys: 'win+r' } } });
  assert.deepEqual(checkBackup({ app: 'LibreShard', format: 1 }, SETTINGS).data.actionBindings, {}, 'a 0.6 backup has none');
});

test('files that are not LibreShard backups, or come from a newer version, are refused', async () => {
  assert.deepEqual(checkBackup({ hello: 1 }, SETTINGS).errors, ['This is not a LibreShard backup']);
  assert.match(checkBackup({ app: 'LibreShard', format: 2 }, SETTINGS).errors[0], /newer/);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'libreshard-backup-'));
  try {
    const noJson = path.join(dir, 'a.zip');
    fs.writeFileSync(noJson, writeZip([{ name: 'readme.txt', data: Buffer.from('hi') }]));
    assert.deepEqual((await readBackup(noJson, { settings: SETTINGS })).errors, ['This is not a LibreShard backup']);

    // A hostile zip never gets past the installer's extraction
    const evil = path.join(dir, 'b.zip');
    fs.writeFileSync(evil, makeZip([{ name: 'backup.json', data: '{}' }, { name: '../escape.txt', data: 'x' }]));
    await assert.rejects(readBackup(evil, { settings: SETTINGS }), /Unsafe path|invalid relative path/);

    // A shard listed as installed but missing from the zip is left out
    const missing = path.join(dir, 'c.zip');
    fs.writeFileSync(missing, writeZip([{ name: 'backup.json', data: Buffer.from(JSON.stringify({ app: 'LibreShard', format: 1, installed: ['ghost'] })) }]));
    const r = await readBackup(missing, { settings: SETTINGS });
    assert.deepEqual(r.data.installed, []);
    r.cleanup();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a backup keeps where each installed shard came from and the original panel.json of copies', async () => {
  const a = pc();
  const originals = path.join(a.data, 'panel-originals');
  const store = new ShardStore({ dirs: a.store.dirs, installDir: a.user, stateFile: a.store.stateFile, originalsDir: originals });
  store.restoreOrigin('mine', { source: { kind: 'editor' }, copiedFrom: { id: 'office', version: '1.2.0' } }, Buffer.from('{"format":1}\n'));
  store.state.media = { ...store.state.media, source: { kind: 'gallery', id: 'media' } }; // never for bundled shards
  const zip = createBackup({ appVersion: '0.5.1', config: {}, rules: {}, state: store.state, shards: store.all(), originalFile: (id) => store.originalFile(id) });
  const file = path.join(a.data, 'backup.zip');
  fs.writeFileSync(file, zip);
  const r = await readBackup(file, { settings: SETTINGS });
  try {
    assert.ok(r.ok, r.errors && r.errors.join());
    assert.deepEqual(r.data.origins, { mine: { source: { kind: 'editor' }, copiedFrom: { id: 'office', version: '1.2.0' } } });
    assert.deepEqual(r.originalOf('mine'), Buffer.from('{"format":1}\n'));
    assert.equal(r.originalOf('media'), null);
    assert.equal(r.originalOf('../mine'), null);
    assert.deepEqual(r.data.shards, {}, 'where a shard came from is not part of its state (the import summary counts states)');
    const raw = JSON.parse(fs.readFileSync(path.join(r.dir, 'backup.json'), 'utf8'));
    assert.equal(raw.origins.media, undefined);
  } finally {
    r.cleanup();
    a.cleanup();
  }
});

test('origins read from a backup are checked like the state file', () => {
  const r = checkBackup({
    app: 'LibreShard', format: 1,
    origins: {
      a: { source: { kind: 'file' } },
      b: { source: { kind: 'url', host: 'bad host' }, copiedFrom: { id: 'x', version: '1.0.0' } },
      c: { source: { kind: 'editor', extra: 1 }, copiedFrom: { id: 'Bad', version: '1' } },
      'Bad Id': { source: { kind: 'file' } },
      d: 'file',
      e: { source: { kind: 'nope' } },
    },
  }, SETTINGS);
  assert.deepEqual(r.data.origins, {
    a: { source: { kind: 'file' } },
    b: { copiedFrom: { id: 'x', version: '1.0.0' } },
    c: { source: { kind: 'editor' } },
  });
  assert.deepEqual(checkBackup({ app: 'LibreShard', format: 1 }, SETTINGS).data.origins, {}, 'a backup from 0.5.0 has none');
});

test('restoring a shard state drops settings its manifest does not accept, and never approves keys', () => {
  const a = pc();
  try {
    assert.equal(a.store.get('mine').allowed.size, 0, 'installed by hand, not approved yet');
    a.store.restoreState('mine', { favorite: true, settings: { mode: 'z', on: false, ghost: 1 } });
    assert.deepEqual(a.store.get('mine').settings, { mode: 'a', on: false });
    assert.equal(a.store.isFavorite('mine'), true);
    assert.equal(a.store.get('mine').allowed.size, 0);
    a.store.restoreState('mine', { tapSound: 'horn' });
    assert.equal(a.store.tapSoundOf('mine'), null, 'a sound on tap that is neither built in nor a library id');
    a.store.restoreState('mine', { tapSound: '0123456789abcdef' });
    assert.equal(a.store.tapSoundOf('mine'), '0123456789abcdef');
    a.store.restoreState('mine', {});
    assert.equal(a.store.isFavorite('mine'), false);
    assert.equal(a.store.tapSoundOf('mine'), null);
  } finally {
    a.cleanup();
  }
});

// A file that starts like a WAV
const wavBytes = (fill) => Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVE'), Buffer.alloc(60, fill)]);

test('sounds go in when asked, by hash, and come back only if each file is still the one named', async () => {
  const a = pc();
  try {
    const files = [wavBytes(1), wavBytes(2)].map((buf, i) => {
      const id = soundId(buf);
      const file = path.join(a.data, `${id}.wav`);
      fs.writeFileSync(file, buf);
      return { id, name: 'Sound ' + i, ext: 'wav', bytes: buf.length, duration: 1.5, volume: 0.4, file };
    });
    const zip = createBackup({ appVersion: '0.7.0', config: {}, state: a.store.state, shards: a.store.all(), sounds: files });
    const file = path.join(a.data, 'with-sounds.zip');
    fs.writeFileSync(file, zip);
    const r = await readBackup(file, { settings: SETTINGS });
    try {
      assert.deepEqual(r.data.sounds.map((s) => [s.id, s.name, s.volume]), files.map((s) => [s.id, s.name, 0.4]));
      assert.ok(r.soundOf(files[0].id).equals(wavBytes(1)));
      // Another file under a sound's name is refused
      fs.writeFileSync(path.join(r.dir, 'sounds', `${files[1].id}.wav`), wavBytes(9));
      assert.equal(r.soundOf(files[1].id), null);
      assert.equal(r.soundOf('../../etc/passwd'), null);
    } finally { r.cleanup(); }

    const none = path.join(a.data, 'no-sounds.zip');
    fs.writeFileSync(none, createBackup({ appVersion: '0.7.0', config: {}, state: a.store.state, shards: a.store.all() }));
    const r2 = await readBackup(none, { settings: SETTINGS });
    try { assert.deepEqual(r2.data.sounds, []); } finally { r2.cleanup(); }
  } finally { a.cleanup(); }
});

test('a sound listed without its file is left out, and the sound output stays on its own PC', () => {
  const r = checkBackup({
    app: 'LibreShard', format: 1, config: { soundOutput: 'device-id', language: 'es' },
    sounds: [{ id: '0123456789abcdef', name: 'Horn', ext: 'wav', bytes: 64, duration: 1, volume: 2 }, { id: 'nope', ext: 'exe' }],
  }, SETTINGS);
  assert.deepEqual(r.data.config, { language: 'es' });
  assert.deepEqual(r.data.sounds, [{ id: '0123456789abcdef', name: 'Horn', ext: 'wav', bytes: 64, duration: 1, volume: 1 }], 'checked like the library index');
});
