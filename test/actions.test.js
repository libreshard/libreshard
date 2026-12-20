const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  validateActions, currentSystem, resolveDefault, resolveActions, publicActions, conflicts,
  cleanBinding, cleanMacro, cleanOpen, isOpen, loadBindings, saveBindings, bindingKey, bindingKeys, bindingTypes, MAX_ACTIONS, MACRO,
} = require('../actions');
const { validateManifest } = require('../manifest');

const WINDOWS = { os: 'windows', desktop: null };
const GNOME = { os: 'linux', desktop: 'gnome' };
const XFCE = { os: 'linux', desktop: 'xfce' };
const KDE = { os: 'linux', desktop: 'kde' };

test('a valid list of actions is cleaned: keys normalized, kind "keys" by default, defaults as bindings', () => {
  const r = validateActions([
    { id: 'mute', label: { en: 'Mute', es: 'Silenciar' }, default: { windows: ' Ctrl + Shift + F13 ', linux: 'ctrl+shift+f1', gnome: null } },
    { id: 'spaceship_power/v_power_toggle', label: 'POWER', group: 'POWER', default: 'u' },
    { id: 'boost', label: 'Afterburner', kind: 'keys' },
    { id: 'hello', label: 'Hello', default: { macro: [{ keys: 'Ctrl+A' }, { wait: 100 }, { text: 'Hola' }] } },
    { id: 'sign', label: 'Sign', default: { windows: { macro: [{ text: 'Regards' }] }, linux: { keys: 'f2' } } },
  ]);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.actions, [
    { id: 'mute', label: { en: 'Mute', es: 'Silenciar' }, kind: 'keys', default: { bySystem: { windows: { keys: 'ctrl+shift+f13' }, linux: { keys: 'ctrl+shift+f1' }, gnome: null } } },
    { id: 'spaceship_power/v_power_toggle', label: 'POWER', kind: 'keys', group: 'POWER', default: { keys: 'u' } },
    { id: 'boost', label: 'Afterburner', kind: 'keys' },
    { id: 'hello', label: 'Hello', kind: 'keys', default: { macro: [{ keys: 'ctrl+a' }, { wait: 100 }, { text: 'Hola' }] } },
    { id: 'sign', label: 'Sign', kind: 'keys', default: { bySystem: { windows: { macro: [{ text: 'Regards' }] }, linux: { keys: 'f2' } } } },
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
  assert.deepEqual(ok.manifest.actions, [{ id: 'mute', label: 'Mute', kind: 'keys', default: { keys: 'f13' } }]);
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

test('the default: the desktop wins over linux, null means none, nothing means unassigned', () => {
  const [a, b, c] = validateActions([
    { id: 'a', label: 'A', default: { windows: 'win+shift+s', linux: 'print', xfce: 'shift+print', kde: null } },
    { id: 'b', label: 'B', default: 'f13' },
    { id: 'c', label: 'C' },
  ]).actions;
  assert.deepEqual(resolveDefault(a, WINDOWS), { keys: 'win+shift+s' });
  assert.deepEqual(resolveDefault(a, GNOME), { keys: 'print' });
  assert.deepEqual(resolveDefault(a, XFCE), { keys: 'shift+print' });
  assert.equal(resolveDefault(a, KDE), null);
  assert.equal(resolveDefault(a, { os: 'mac', desktop: null }), null);
  assert.deepEqual(resolveDefault(b, GNOME), { keys: 'f13' });
  assert.equal(resolveDefault(c, WINDOWS), null);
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
  assert.deepEqual([by.e.binding, by.e.pending, by.e.custom, by.e.default], [null, false, true, { keys: 'f16' }]);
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
  assert.deepEqual(cleanBinding({ macro: [{ keys: 'Ctrl+A' }, { text: 'hi' }] }), { macro: [{ keys: 'ctrl+a' }, { text: 'hi' }] });
  for (const bad of [null, 'f13', { keys: 'ctrl+banana' }, { keys: '' }, { none: 'yes' }, [], { keys: 'f1', macro: [] }, { none: true, keys: 'f1' }, { macro: [{ wait: 50 }] }]) {
    assert.equal(cleanBinding(bad), null, JSON.stringify(bad));
  }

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

test('macros: keys, waits and one-line text, within the limits', () => {
  const steps = (n, st) => Array.from({ length: n }, () => st);
  assert.deepEqual(cleanMacro([{ keys: 'Ctrl+C' }, { wait: 10 }, { text: 'ñ 😀' }]).steps, [{ keys: 'ctrl+c' }, { wait: 10 }, { text: 'ñ 😀' }]);
  assert.ok(cleanMacro(steps(MACRO.steps, { keys: 'a' })).steps);
  const refused = {
    'too many steps': steps(MACRO.steps + 1, { keys: 'a' }),
    'no steps': [],
    'not a list': { keys: 'a' },
    'only waits': [{ wait: 100 }],
    'a short wait': [{ keys: 'a' }, { wait: MACRO.waitMin - 1 }],
    'a long wait': [{ keys: 'a' }, { wait: MACRO.waitMax + 1 }],
    'a fractional wait': [{ keys: 'a' }, { wait: 10.5 }],
    'waits over the total': [{ keys: 'a' }, ...steps(3, { wait: 4000 })],
    'too much text': [{ text: 'x'.repeat(MACRO.text) }, { text: 'y' }],
    'a line break': [{ text: 'a\nb' }],
    'a tab': [{ text: 'a\tb' }],
    'empty text': [{ text: '' }],
    'two fields': [{ keys: 'a', wait: 10 }],
    'an unknown step': [{ click: 'left' }],
    'an unknown key': [{ keys: 'ctrl+banana' }],
  };
  for (const [why, list] of Object.entries(refused)) assert.ok(cleanMacro(list).error, why);
  assert.ok(cleanMacro([{ text: '😀'.repeat(MACRO.text) }]).steps, 'characters, not UTF-16 units, are counted');
});

test('a macro default is approved by its steps: a changed step makes it pending again', () => {
  const v1 = validateActions([{ id: 'm', label: 'M', default: { macro: [{ keys: 'ctrl+a' }, { text: 'Hi' }] } }]).actions;
  const v2 = validateActions([{ id: 'm', label: 'M', default: { macro: [{ keys: 'ctrl+a' }, { text: 'Bye' }] } }]).actions;
  const approved = { m: bindingKey(resolveDefault(v1[0], WINDOWS)) };
  assert.equal(resolveActions(v1, { system: WINDOWS, approved })[0].pending, false);
  assert.equal(resolveActions(v2, { system: WINDOWS, approved })[0].pending, true);
  assert.equal(bindingKey({ keys: 'f13' }), 'f13', 'keys approved before macros existed still match');
  // The tablet only learns that it's a macro, never its steps
  assert.deepEqual(publicActions(resolveActions(v1, { system: WINDOWS, approved })), { m: { macro: true } });
  assert.deepEqual(bindingKeys({ macro: [{ keys: 'win+r' }, { text: 'cmd' }, { keys: 'enter' }] }), ['win+r', 'enter']);
  assert.equal(bindingTypes({ macro: [{ text: 'cmd' }] }), true);
  assert.equal(bindingTypes({ keys: 'f1' }), false);
  // Macros never count as a key conflict
  const r = resolveActions(validateActions([
    { id: 'a', label: 'A', default: { macro: [{ keys: 'f13' }] } },
    { id: 'b', label: 'B', default: 'f13' },
  ]).actions, { system: WINDOWS, approveAll: true });
  assert.deepEqual(conflicts(r), []);
});

test('"open": an absolute path or a web address, with a name; anything else is refused', () => {
  assert.deepEqual(cleanOpen({ kind: 'app', target: 'C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\OBS Studio.lnk', name: 'OBS Studio' }),
    { kind: 'app', target: 'C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\OBS Studio.lnk', name: 'OBS Studio' });
  assert.deepEqual(cleanOpen({ kind: 'folder', target: '/home/me/Música' }), { kind: 'folder', target: '/home/me/Música', name: 'Música' }, 'the name falls back to the last part');
  assert.deepEqual(cleanOpen({ kind: 'url', target: 'https://example.com/a?b=1', name: '  ' }), { kind: 'url', target: 'https://example.com/a?b=1', name: 'example.com' });
  assert.equal(cleanOpen({ kind: 'url', target: 'https://a.example', name: 'x'.repeat(300) }).name.length, 100);
  for (const bad of [
    { kind: 'url', target: 'file:///C:/Windows/System32/cmd.exe' },
    { kind: 'url', target: 'javascript:alert(1)' },
    { kind: 'url', target: 'https://user:pass@example.com' },
    { kind: 'file', target: 'notes.txt' },
    { kind: 'file', target: '..\\notes.txt' },
    { kind: 'file', target: 'C:\\a\nb' },
    { kind: 'file', target: '/' + 'a'.repeat(1024) },
    { kind: 'command', target: '/bin/sh' },
    { kind: 'app' },
    null, 'https://example.com',
  ]) assert.equal(cleanOpen(bad), null, JSON.stringify(bad));
});

test('"open" bindings are saved like the rest, keep only open, and the tablet sees only the name', () => {
  const open = { kind: 'url', target: 'https://example.com', name: 'Example' };
  assert.deepEqual(cleanBinding({ open }), { open });
  assert.equal(cleanBinding({ open, keys: 'f1' }), null, 'an open binding is only that');
  assert.equal(isOpen({ open }), true);
  assert.equal(isOpen({ keys: 'f1' }), false);
  assert.deepEqual(bindingKeys({ open }), [], 'it presses no key');
  assert.equal(bindingKey({ open }), 'open:' + JSON.stringify(open));
  const actions = resolveActions([{ id: 'web', label: 'Web', kind: 'open' }], { system: WINDOWS, bindings: new Map([['web', { open }]]) });
  assert.deepEqual(publicActions(actions), { web: { open: 'Example' } });
});

test('an "open" action has no default: what it opens is only picked on the PC', () => {
  const r = validateActions([{ id: 'web', label: 'Web', kind: 'open', default: { open: { kind: 'url', target: 'https://example.com' } } }]);
  assert.equal(r.actions.length, 0);
  assert.match(r.errors[0], /open/);
  assert.equal(validateActions([{ id: 'web', label: 'Web', kind: 'open' }]).actions[0].kind, 'open');
});

test('"sound": a library sound by its hash; a sound action has no default, and the tablet only learns it is a sound', () => {
  const id = '0123456789abcdef';
  assert.deepEqual(cleanBinding({ sound: id }), { sound: id });
  for (const bad of [{ sound: '../x.wav' }, { sound: 'C:\\sounds\\horn.mp3' }, { sound: id.toUpperCase() }, { sound: id, keys: 'f1' }, { sound: 42 }]) {
    assert.equal(cleanBinding(bad), null, JSON.stringify(bad));
  }
  assert.equal(bindingKey({ sound: id }), 'sound:' + id);
  assert.deepEqual(bindingKeys({ sound: id }), []);
  const actions = resolveActions([{ id: 'horn', label: 'Horn', kind: 'sound' }], { system: WINDOWS, bindings: new Map([['horn', { sound: id }]]) });
  assert.deepEqual(publicActions(actions), { horn: { sound: true } });
  const r = validateActions([{ id: 'horn', label: 'Horn', kind: 'sound', default: { sound: id } }]);
  assert.equal(r.actions.length, 0);
  assert.match(r.errors[0], /sound/);
});
