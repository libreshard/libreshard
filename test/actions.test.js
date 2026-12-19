const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  validateActions, currentSystem, resolveDefault, resolveActions, publicActions, conflicts,
  cleanBinding, loadBindings, saveBindings, MAX_ACTIONS,
} = require('../actions');
const { validateManifest } = require('../manifest');

const WINDOWS = { os: 'windows', desktop: null };
const GNOME = { os: 'linux', desktop: 'gnome' };
const XFCE = { os: 'linux', desktop: 'xfce' };
const KDE = { os: 'linux', desktop: 'kde' };

test('a valid list of actions is cleaned: keys normalized, kind "keys" by default', () => {
  const r = validateActions([
    { id: 'mute', label: { en: 'Mute', es: 'Silenciar' }, default: { windows: ' Ctrl + Shift + F13 ', linux: 'ctrl+shift+f1', gnome: null } },
    { id: 'spaceship_power/v_power_toggle', label: 'POWER', group: 'POWER', default: 'u' },
    { id: 'boost', label: 'Afterburner', kind: 'keys' },
  ]);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.actions, [
    { id: 'mute', label: { en: 'Mute', es: 'Silenciar' }, kind: 'keys', default: { windows: 'ctrl+shift+f13', linux: 'ctrl+shift+f1', gnome: null } },
    { id: 'spaceship_power/v_power_toggle', label: 'POWER', kind: 'keys', group: 'POWER', default: 'u' },
    { id: 'boost', label: 'Afterburner', kind: 'keys' },
  ]);
});

test('invalid actions are refused one by one, with a reason', () => {
  const r = validateActions([
    { id: 'Mute', label: 'x' },
    { id: '.hidden', label: 'x' },
    { id: '/abs', label: 'x' },
    { id: 'a'.repeat(81), label: 'x' },
    { id: 'ok', label: 'x' },
    { id: 'ok', label: 'again' },
    { id: 'nolabel' },
    { id: 'kind', label: 'x', kind: 'shell' },
    { id: 'key', label: 'x', default: 'ctrl+banana' },
    { id: 'sys', label: 'x', default: { windows: 'f13', amiga: 'f1' } },
    { id: 'shape', label: 'x', default: ['f13'] },
    { id: 'long', label: 'x', default: 'ctrl+' + 'f13+'.repeat(20) + 'f13' },
    { id: 'group', label: 'x', group: 42 },
    'text',
  ]);
  assert.deepEqual(r.actions.map((a) => a.id), ['ok']);
  assert.equal(r.errors.length, 13);
  assert.ok(r.errors.some((e) => e.includes('"ok" is repeated')));
  assert.ok(r.errors.some((e) => e.includes('unknown system "amiga"')));
  assert.ok(r.errors.some((e) => e.includes('"kind"')));
});

test('a list that is not a list, or too long, is refused as a whole', () => {
  assert.deepEqual(validateActions(undefined), { errors: [], actions: [] });
  assert.equal(validateActions({ mute: 'f13' }).errors.length, 1);
  const many = Array.from({ length: MAX_ACTIONS + 1 }, (_, i) => ({ id: 'a' + i, label: 'x' }));
  assert.equal(validateActions(many).errors.length, 1);
  assert.equal(validateActions(many.slice(1)).actions.length, MAX_ACTIONS, 'the Star Citizen MFD needs over 200');
});

test('the manifest keeps its actions, and a bad one makes the manifest invalid', () => {
  const ok = validateManifest({ id: 'x', actions: [{ id: 'mute', label: 'Mute', default: 'f13' }] });
  assert.ok(ok.ok);
  assert.deepEqual(ok.manifest.actions, [{ id: 'mute', label: 'Mute', kind: 'keys', default: 'f13' }]);
  assert.deepEqual(validateManifest({ id: 'x' }).manifest.actions, []);
  assert.equal(validateManifest({ id: 'x', actions: [{ id: 'mute' }] }).ok, false);
});

test('the system and the Linux desktop come from the platform and XDG_CURRENT_DESKTOP', () => {
  assert.deepEqual(currentSystem({ platform: 'win32', env: { XDG_CURRENT_DESKTOP: 'GNOME' } }), WINDOWS);
  assert.deepEqual(currentSystem({ platform: 'darwin', env: {} }), { os: 'mac', desktop: null });
  const linux = (v) => currentSystem({ platform: 'linux', env: { XDG_CURRENT_DESKTOP: v } }).desktop;
  assert.equal(linux('ubuntu:GNOME'), 'gnome');
  assert.equal(linux('XFCE'), 'xfce');
  assert.equal(linux('KDE'), 'kde');
  assert.equal(linux('X-Cinnamon'), 'cinnamon');
  assert.equal(linux('Budgie:GNOME'), 'budgie', 'the first known desktop wins');
  assert.equal(linux('Hyprland'), null);
  assert.equal(linux(undefined), null);
});

test('the default key: the desktop wins over linux, null means none, nothing means unassigned', () => {
  const a = { default: { windows: 'win+shift+s', linux: 'print', xfce: 'shift+print', kde: null } };
  assert.equal(resolveDefault(a, WINDOWS), 'win+shift+s');
  assert.equal(resolveDefault(a, GNOME), 'print');
  assert.equal(resolveDefault(a, XFCE), 'shift+print');
  assert.equal(resolveDefault(a, KDE), null);
  assert.equal(resolveDefault(a, { os: 'mac', desktop: null }), null);
  assert.equal(resolveDefault({ default: 'f13' }, GNOME), 'f13');
  assert.equal(resolveDefault({}, WINDOWS), null);
});

test('an action is pending until its default is approved; what the user picks never is', () => {
  const actions = validateActions([
    { id: 'a', label: 'A', default: 'f13' },
    { id: 'b', label: 'B', default: 'f14' },
    { id: 'c', label: 'C', default: 'f15' },
    { id: 'd', label: 'D' },
    { id: 'e', label: 'E', default: 'f16' },
  ]).actions;
  const bindings = new Map([['c', { keys: 'ctrl+f1' }], ['e', { none: true }]]);
  const r = resolveActions(actions, { system: WINDOWS, bindings, approved: { a: 'f13', b: 'f20' } });
  const by = Object.fromEntries(r.map((x) => [x.id, x]));
  assert.deepEqual([by.a.binding, by.a.pending, by.a.custom], [{ keys: 'f13' }, false, false]);
  assert.deepEqual([by.b.binding, by.b.pending], [{ keys: 'f14' }, true], 'approved with another default');
  assert.deepEqual([by.c.binding, by.c.pending, by.c.custom], [{ keys: 'ctrl+f1' }, false, true]);
  assert.deepEqual([by.d.binding, by.d.pending], [null, false]);
  assert.deepEqual([by.e.binding, by.e.pending, by.e.custom, by.e.default], [null, false, true, 'f16']);
  assert.deepEqual(publicActions(r), { a: { keys: 'f13' }, b: null, c: { keys: 'ctrl+f1' }, d: null, e: null });

  const bundled = resolveActions(actions, { system: WINDOWS, approveAll: true });
  assert.ok(bundled.every((x) => !x.pending));
});

test('conflicts list the actions that press the same keys', () => {
  const r = resolveActions(validateActions([
    { id: 'a', label: 'A', default: 'f13' },
    { id: 'b', label: 'B', default: 'f13' },
    { id: 'c', label: 'C', default: 'f14' },
    { id: 'd', label: 'D' },
  ]).actions, { system: WINDOWS, approveAll: true });
  assert.deepEqual(conflicts(r), [{ keys: 'f13', actions: ['a', 'b'] }]);
});

test('bindings are checked, saved atomically and read back; bad entries are dropped', () => {
  assert.deepEqual(cleanBinding({ keys: 'Ctrl+F13' }), { keys: 'ctrl+f13' });
  assert.deepEqual(cleanBinding({ none: true }), { none: true });
  for (const bad of [null, 'f13', { keys: 'ctrl+banana' }, { keys: '' }, { none: 'yes' }, []]) assert.equal(cleanBinding(bad), null);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'libreshard-bindings-'));
  try {
    const file = path.join(dir, 'sub', 'action-bindings.json');
    assert.equal(loadBindings(file).size, 0, 'no file yet');
    saveBindings(file, new Map([['demo', new Map([['mute', { keys: 'f13' }], ['talk', { none: true }]])], ['empty', new Map()]]));
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { demo: { mute: { keys: 'f13' }, talk: { none: true } } });
    assert.ok(!fs.existsSync(file + '.tmp'));
    fs.writeFileSync(file, JSON.stringify({ demo: { mute: { keys: 'f13' }, 'Bad Id': { keys: 'f1' }, x: { keys: 'nope+nope' } }, other: 'f13' }));
    assert.deepEqual([...loadBindings(file)].map(([k, m]) => [k, Object.fromEntries(m)]), [['demo', { mute: { keys: 'f13' } }]]);
    fs.writeFileSync(file, '{ nope');
    assert.throws(() => loadBindings(file));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
