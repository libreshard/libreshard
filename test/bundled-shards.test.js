// The shards bundled with the app: all load, their keys parse, their manifests are complete, the
// shared base files are up to date and their translations are in sync.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { ShardStore } = require('../shard-store');
const { validateManifest } = require('../manifest');
const { parse } = require('../keys');
const { stale } = require('../tools/build-shard-base');

const root = path.join(__dirname, '..');
const shardsDir = path.join(root, 'shards');
const EXPECTED = ['desarrollo', 'discord-basico', 'escritorio', 'multimedia', 'teclado-numerico', 'touchpad', 'videollamadas'];

function store() {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'libreshard-bundled-'));
  const s = new ShardStore({ dirs: [{ dir: shardsDir, bundled: true }], stateFile: path.join(data, 'state.json') });
  return { s, cleanup: () => fs.rmSync(data, { recursive: true, force: true }) };
}

// window.SHARD_STRINGS from a shard's strings.js
function strings(id) {
  const file = path.join(shardsDir, id, 'strings.js');
  const sandbox = { window: {} };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), sandbox);
  return sandbox.window.SHARD_STRINGS;
}

test('every bundled shard loads, none is rejected, and every key parses', () => {
  const { s, cleanup } = store();
  try {
    assert.deepEqual(s.rejected, [], 'rejected: ' + JSON.stringify(s.rejected));
    assert.deepEqual(s.all().map((e) => e.id).sort(), EXPECTED);
    for (const e of s.all()) {
      assert.ok(e.manifest.keys.length + e.manifest.actions.length > 0 || e.manifest.pointer, `${e.id} declares keys, actions or the mouse`);
      for (const k of e.manifest.keys) assert.doesNotThrow(() => parse(k), `${e.id}: ${k}`);
      assert.equal(e.pendingKeys.length, 0, `${e.id} is approved as bundled`);
      assert.equal(e.pendingActions.length, 0, `${e.id}: its actions are approved as bundled`);
      assert.equal(e.pendingPointer, false, `${e.id}: the mouse is approved as bundled`);
    }
  } finally { cleanup(); }
});

// The default keys of every action on every system and desktop the shards were checked on
test('bundled actions have a default on Windows and Linux, unless the system has no such shortcut', () => {
  const { resolveDefault } = require('../actions');
  const systems = [{ os: 'windows', desktop: null }, { os: 'linux', desktop: 'gnome' }, { os: 'linux', desktop: 'xfce' }];
  // Actions the system has no shortcut for, on purpose (see each shard.js)
  const none = {
    windows: ['escritorio/lock', 'videollamadas/meet-leave'],
    gnome: ['escritorio/desk', 'videollamadas/meet-leave'],
    xfce: ['escritorio/task', 'videollamadas/meet-leave'],
  };
  for (const id of EXPECTED) {
    const { manifest } = validateManifest(JSON.parse(fs.readFileSync(path.join(shardsDir, id, 'manifest.json'), 'utf8')));
    for (const a of manifest.actions) {
      for (const sys of systems) {
        const combo = resolveDefault(a, sys);
        const expected = !none[sys.desktop || sys.os].includes(`${id}/${a.id}`);
        assert.equal(!!combo, expected, `${id}/${a.id} on ${sys.desktop || sys.os}: ${JSON.stringify(combo)}`);
        if (combo) assert.doesNotThrow(() => parse(combo.keys), `${id}/${a.id}: ${combo.keys}`);
      }
    }
  }
});

test('every action a shard\'s page or script names is declared in its manifest', () => {
  for (const id of EXPECTED) {
    const dir = path.join(shardsDir, id);
    const declared = new Set((JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')).actions || []).map((a) => a.id));
    const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
    const js = fs.existsSync(path.join(dir, 'shard.js')) ? fs.readFileSync(path.join(dir, 'shard.js'), 'utf8') : '';
    const named = [
      ...[...html.matchAll(/data-(?:action(?:-hold|-label)?|long-action|double-action)="([^"]+)"/g)].map((m) => m[1]),
      ...[...js.matchAll(/Shard\.action(?:Down|Up)?\('([^']+)'\)/g)].map((m) => m[1]),
    ];
    for (const a of named) assert.ok(declared.has(a), `${id}: "${a}" isn't declared`);
  }
  // Video calls builds "<program>-<button>" from its setting: every pair must exist, and be used
  const dir = path.join(shardsDir, 'videollamadas');
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  const programs = manifest.settings.find((s) => s.id === 'program').options.map((o) => o.value);
  const buttons = [...fs.readFileSync(path.join(dir, 'index.html'), 'utf8').matchAll(/data-act="([^"]+)"/g)].map((m) => m[1]);
  const built = programs.flatMap((p) => buttons.map((b) => `${p}-${b}`)).sort();
  assert.deepEqual(built, manifest.actions.map((a) => a.id).sort());
});

test('bundled manifests are complete: name, icon, description, author, license and page', () => {
  for (const id of EXPECTED) {
    const raw = JSON.parse(fs.readFileSync(path.join(shardsDir, id, 'manifest.json'), 'utf8'));
    assert.equal(raw.id, id, 'the folder is named after the id');
    for (const field of ['name', 'icon', 'description', 'author', 'version', 'license', 'url']) assert.ok(raw[field], `${id}: ${field}`);
    assert.ok(raw.description.length <= 120, `${id}: the menu shows 120 characters`);
    assert.ok(Array.isArray(raw.tags) && raw.tags.length, `${id}: tags, so the tablet's menu can filter it`);
    assert.deepEqual(validateManifest(raw).manifest.tags, raw.tags, `${id}: every tag is a known one`);
  }
});

test('the shared base files are up to date in every shard and the template', () => {
  assert.deepEqual(stale(), [], 'run npm run shards:base');
  for (const id of EXPECTED) {
    const html = fs.readFileSync(path.join(shardsDir, id, 'index.html'), 'utf8');
    assert.match(html, /href="libreshard\.css"/, `${id} uses the base styles`);
  }
});

test('each shard has English and Spanish texts with the same keys, covering its data-i18n', () => {
  for (const id of EXPECTED) {
    const dict = strings(id);
    assert.ok(dict && dict.en && dict.es, `${id}: en and es`);
    assert.deepEqual(Object.keys(dict.es).sort(), Object.keys(dict.en).sort(), `${id}: same keys`);
    const html = fs.readFileSync(path.join(shardsDir, id, 'index.html'), 'utf8');
    const used = [...html.matchAll(/data-(?:i18n|i18n-aria|armed-i18n|i18n-label)="([^"]+)"/g)].map((m) => m[1]);
    for (const key of used) assert.ok(key in dict.en, `${id}: "${key}" is missing from strings.js`);
  }
});

test('their other languages (translated by AI, see i18n/README.md) are complete and keep every {placeholder}', () => {
  const vars = (s) => (String(s).match(/\{\w+\}/g) || []).sort();
  for (const id of EXPECTED) {
    const dict = strings(id);
    for (const lang of ['fr', 'pt']) {
      assert.ok(dict[lang], `${id}: ${lang}`);
      assert.deepEqual(Object.keys(dict[lang]).sort(), Object.keys(dict.en).sort(), `${id} ${lang}: same keys as English`);
      for (const k of Object.keys(dict.en)) assert.deepEqual(vars(dict[lang][k]), vars(dict.en[k]), `${id} ${lang}: ${k}`);
    }
    const manifest = JSON.parse(fs.readFileSync(path.join(shardsDir, id, 'manifest.json'), 'utf8'));
    const labels = [
      ...(manifest.settings || []).flatMap((s) => [s.label, ...(s.options || []).map((o) => o.label)]),
      ...(manifest.actions || []).flatMap((a) => [a.label, a.group]),
    ].filter((l) => l && typeof l === 'object');
    for (const l of labels) {
      assert.deepEqual(Object.keys(l).sort(), ['en', 'es', 'fr', 'pt'], `${id}: ${l.en}`);
      // Settings cut a label at 60 characters (shard-settings.js)
      for (const text of Object.values(l)) assert.ok(text.length <= 60, `${id}: "${text}" is over 60 characters`);
    }
  }
});

test('the authors\' template is a valid shard', () => {
  const dir = path.join(root, 'docs', 'shard-template');
  const { ok, errors } = validateManifest(JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')), { appVersion: require('../package.json').version });
  assert.ok(ok, errors.join(', '));
  assert.ok(fs.existsSync(path.join(dir, 'index.html')));
});
