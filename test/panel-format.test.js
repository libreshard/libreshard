// Panels made with the editor: panel.json validation (format 2, and format 1 read as format 2), the
// actions, keys and images a panel uses, and the shard folder generated from it (which must install
// like any other shard).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { validatePanel, upgradePanel, keysOf, actionLabels, imagesOf, imageFile, buildShard, panelId, nextVersion, isOwnPanel, copyName, copyOfPanel, LIMITS } = require('../panel-format');
const { validateManifest } = require('../manifest');
const installer = require('../installer');
const { PANEL_TEMPLATE } = require('../tools/build-shard-base');

// Most cases are written as format 1 panels (a key on each button), which validatePanel reads as
// format 2: each different key becomes an action a1, a2… in the order the buttons use them
const btn = (o) => ({ col: 0, row: 0, type: 'press', key: 'f13', ...o });
const panelWith = (buttons, extra = {}) => ({ format: 1, grid: { cols: 5, rows: 3 }, pages: [{ id: 'p1', name: 'Main', buttons }], ...extra });
const firstButton = (r) => r.panel.pages[0].buttons[0];

// One of everything the format allows
const FULL = {
  format: 2,
  grid: { cols: 5, rows: 3 },
  pageBar: true,
  style: {
    theme: 'keys',
    background: { kind: 'gradient', colors: ['#0d1b2a', '#133452'] },
    button: { radius: 18, border: 1, borderColor: '#29486a', fill: 'gradient', shadow: false, color: '#1a3150', activeColor: '#22d3ee', imageFit: 'bleed' },
    spacing: 'wide',
    text: { color: '#e6eef7', size: 'l', font: 'mono' },
  },
  actions: [
    { id: 'copy', label: 'Copy to clipboard', default: 'ctrl+c' },
    { id: 'alt', default: 'alt' },
    { id: 'vol', default: 'volup' },
    { id: 'mic-on', default: 'f14' },
    { id: 'mic-off', default: { macro: [{ keys: 'f15' }, { wait: 100 }, { text: 'Muted' }] } },
    { id: 'browser', label: 'Browser', kind: 'open' },
  ],
  pages: [
    {
      id: 'p1', name: 'Main', layout: 'grid',
      buttons: [
        { id: 'copy', col: 0, row: 0, w: 1, h: 1, type: 'press', action: 'copy', tapSound: 'click', label: 'Copy', labelPos: 'bottom', labelSize: 'm', icon: { kind: 'builtin', name: 'copy' }, color: '#1a3150', textColor: '#e6eef7', bgImage: 'images/0123456789ab.png' },
        { id: 'alt', col: 1, row: 0, w: 1, h: 1, type: 'hold', action: 'alt' },
        { id: 'vol', col: 2, row: 0, w: 1, h: 1, type: 'repeat', action: 'vol', repeat: 200, icon: { kind: 'emoji', text: '🔊' } },
        { id: 'mic', col: 3, row: 0, w: 2, h: 2, type: 'toggle', actions: ['mic-on', 'mic-off'], tapSound: 'none', label: 'Mic on', icon: { kind: 'image', file: 'images/0123456789ab.png', imported: 'streamdeck' }, alt: { label: 'Mic off', color: '#7f1d1d' } },
        { id: 'go2', col: 0, row: 1, w: 1, h: 1, type: 'page', page: 'p2', label: 'More' },
        { id: 'clock', col: 1, row: 1, w: 1, h: 1, type: 'clock', hours: 12, seconds: true },
        { id: 'count', col: 2, row: 1, w: 1, h: 1, type: 'counter', step: 5, onLong: 'reset', label: 'Kills' },
        { id: 'title', col: 0, row: 2, w: 3, h: 1, type: 'label', label: 'Streaming\ntools' },
        { id: 'web', col: 3, row: 2, w: 1, h: 1, type: 'none', label: 'Website', note: 'Opening websites is not supported' },
        { id: 'ff', col: 4, row: 2, w: 1, h: 1, type: 'press', action: 'browser', icon: { kind: 'emoji', text: '🦊' } },
      ],
    },
    { id: 'p2', name: 'More', layout: 'grid', buttons: [
      { id: 'back', col: 0, row: 0, w: 1, h: 1, type: 'page', page: 'back' },
      { id: 'tea', col: 1, row: 0, w: 2, h: 1, type: 'timer', duration: 240, label: 'Tea' },
      { id: 'lap', col: 3, row: 0, w: 1, h: 1, type: 'stopwatch' },
    ] },
  ],
};

test('a complete panel is valid, keeps everything and validates to itself again', () => {
  const r = validatePanel(FULL, { files: new Set(['images/0123456789ab.png']) });
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.warnings, []);
  assert.deepEqual(r.panel, FULL);
  assert.deepEqual(validatePanel(r.panel).panel, r.panel);
});

test('defaults: missing layout, size and repeat are filled in; unknown fields are dropped', () => {
  const r = validatePanel({
    format: 1, grid: { cols: 2, rows: 2 }, extra: 1,
    pages: [{ id: 'p1', script: 'x', buttons: [{ id: 'r', col: 0, row: 0, type: 'repeat', key: 'VolUp', onclick: 'alert(1)' }] }],
  });
  assert.deepEqual(r.warnings, []);
  assert.deepEqual(r.panel, {
    format: 2, grid: { cols: 2, rows: 2 }, actions: [{ id: 'a1', default: 'volup' }],
    pages: [{ id: 'p1', name: '1', layout: 'grid', buttons: [{ id: 'r', col: 0, row: 0, w: 1, h: 1, type: 'repeat', action: 'a1', repeat: 100 }] }],
  });
});

test('a format 1 panel becomes format 2: one action per different key, in the order buttons use them', () => {
  const v1 = panelWith([
    btn({ id: 'm', key: 'Ctrl + M', label: 'Mute' }),
    btn({ id: 't', col: 1, type: 'toggle', keys: ['f14', 'ctrl+m'], label: 'Cam on', alt: { label: 'Cam off' } }),
    btn({ id: 'h', col: 2, type: 'hold', key: 'shift' }),
    btn({ id: 'p', col: 3, type: 'page', page: 'p1' }),
  ]);
  const copy = JSON.parse(JSON.stringify(v1));
  const up = upgradePanel(v1);
  assert.deepEqual(v1, copy, 'the original is left as it was');
  assert.equal(up.format, 2);
  const r = validatePanel(v1);
  assert.deepEqual(r.warnings, []);
  assert.deepEqual(r.panel.actions, [{ id: 'a1', default: 'ctrl+m' }, { id: 'a2', default: 'f14' }, { id: 'a3', default: 'shift' }]);
  assert.deepEqual(r.panel.pages[0].buttons.map((b) => [b.id, b.action, b.actions, b.key, b.keys]), [
    ['m', 'a1', undefined, undefined, undefined],
    ['t', undefined, ['a2', 'a1'], undefined, undefined],
    ['h', 'a3', undefined, undefined, undefined],
    ['p', undefined, undefined, undefined, undefined],
  ]);
  // The names in the PC's Actions window: the first button's text, else the key
  assert.deepEqual(actionLabels(r.panel), { a1: 'Mute', a2: 'Cam on', a3: 'shift' });
  assert.deepEqual(validatePanel(r.panel).panel, r.panel, 'format 2 validates to itself');
});

test('actions: ids, kinds and defaults are checked; actions no button uses are dropped', () => {
  const panel = (actions, buttons) => ({ format: 2, grid: { cols: 5, rows: 1 }, actions, pages: [{ id: 'p1', buttons }] });
  const press = (action, col = 0) => ({ col, row: 0, type: 'press', action });
  const r = validatePanel(panel([
    { id: 'ok', label: ' Two\nlines ', default: 'Ctrl+S' },
    { id: 'Bad Id', default: 'f1' },
    { id: 'ok', default: 'f2' },
    { id: 'snd', kind: 'sound', default: 'f3' },
    { id: 'what', kind: 'launch' },
    { id: 'nokey', default: 'ctrl+nosuchkey' },
    { id: 'macro', default: { macro: [{ wait: 50 }] } },
    { id: 'unused', default: 'f4' },
  ], [press('ok'), press('snd', 1), press('what', 2), press('nokey', 3), press('macro', 4)]));
  assert.deepEqual(r.panel.actions, [
    { id: 'ok', label: 'Two lines', default: 'ctrl+s' },
    { id: 'snd', kind: 'sound' },
    { id: 'nokey' },
    { id: 'macro' },
  ]);
  assert.deepEqual(r.panel.pages[0].buttons.map((b) => b.type), ['press', 'press', 'none', 'press', 'press']);
  // Bad Id, the repeated ok, a sound with a default, the unknown kind (and its button), the unknown key, the macro with only waits
  assert.equal(r.warnings.length, 7, r.warnings.join('\n'));
  assert.equal(validatePanel({ ...panel([], []), actions: 'x' }).ok, false);
});

test('a press button can run other actions on a long press and a double tap; other buttons can\'t', () => {
  const r = validatePanel({
    format: 2, grid: { cols: 4, rows: 1 },
    actions: [{ id: 'tap', default: 'f13' }, { id: 'long', default: 'f14' }, { id: 'twice', kind: 'sound' }, { id: 'held', default: 'shift' }],
    pages: [{ id: 'p1', buttons: [
      { id: 'a', col: 0, row: 0, type: 'press', action: 'tap', label: 'Mic', longAction: 'long', doubleAction: 'twice' },
      { id: 'b', col: 1, row: 0, type: 'press', action: 'tap', longAction: 'nope' },
      { id: 'c', col: 2, row: 0, type: 'hold', action: 'held', longAction: 'long', doubleAction: 'twice' },
    ] }],
  });
  const [a, b, c] = r.panel.pages[0].buttons;
  assert.deepEqual([a.longAction, a.doubleAction], ['long', 'twice']);
  assert.equal(b.longAction, undefined);
  assert.deepEqual([c.longAction, c.doubleAction], [undefined, undefined], 'shard-api.js ignores gestures on a held button');
  assert.equal(r.warnings.length, 1, r.warnings.join('\n'));
  assert.deepEqual(r.panel.actions.map((x) => x.id), ['tap', 'long', 'twice', 'held']);
  assert.deepEqual(actionLabels(r.panel), { tap: 'Mic', long: 'Mic (long press)', twice: 'Mic (double tap)', held: 'shift' });
  const es = { long: (l) => `${l} (pulsación larga)`, double: (l) => `${l} (doble toque)`, sound: 'Sonido', key: (k) => k.toUpperCase() };
  assert.deepEqual(actionLabels(r.panel, es), { tap: 'Mic', long: 'Mic (pulsación larga)', twice: 'Mic (doble toque)', held: 'SHIFT' });
  const bare = { ...r.panel, pages: [{ ...r.panel.pages[0], buttons: [{ ...a, label: undefined }] }] };
  assert.deepEqual(actionLabels(bare, es), { tap: 'F13', long: 'F14', twice: 'Sonido', held: 'SHIFT' }, 'without text: the key, or what kind of action it is');
});

test('a button that presses can have its own sound on tap, only a built-in one or none', () => {
  const r = validatePanel(panelWith([
    btn({ id: 'a', tapSound: 'soft' }),
    btn({ id: 'b', col: 1, tapSound: '0123456789abcdef' }),
    btn({ id: 'c', col: 2, type: 'label', label: 'Hi', tapSound: 'tap' }),
    btn({ id: 'd', col: 3, type: 'hold', tapSound: 'none' }),
  ]));
  assert.deepEqual(r.panel.pages[0].buttons.map((b) => b.tapSound), ['soft', undefined, undefined, 'none'], 'never a library sound, never on a label');
});

test('widgets: clock, timer, stopwatch and counter keep their settings, run no action and get defaults', () => {
  const r = validatePanel({
    format: 2, grid: { cols: 4, rows: 2 },
    actions: [{ id: 'x', default: 'f13' }],
    pages: [{ id: 'p1', buttons: [
      { id: 'c1', col: 0, row: 0, type: 'clock', hours: 24, seconds: 'yes', action: 'x' },
      { id: 't1', col: 1, row: 0, type: 'timer', duration: 0 },
      { id: 't2', col: 2, row: 0, type: 'timer', duration: 90, longAction: 'x' },
      { id: 's1', col: 3, row: 0, type: 'stopwatch', step: 3 },
      { id: 'n1', col: 0, row: 1, type: 'counter', step: 5000, onLong: 'zero' },
      { id: 'n2', col: 1, row: 1, type: 'counter', step: 10, onLong: 'reset' },
      { id: 't3', col: 2, row: 1, type: 'timer', duration: 24 * 3600 + 1 },
    ] }],
  });
  assert.ok(r.ok, r.errors.join('\n'));
  assert.deepEqual(r.warnings, []);
  const by = Object.fromEntries(r.panel.pages[0].buttons.map((b) => [b.id, b]));
  assert.deepEqual(by.c1, { id: 'c1', col: 0, row: 0, w: 1, h: 1, type: 'clock' }, '24 hours and no seconds are the defaults; no action');
  assert.equal(by.t1.duration, 300, 'a timer needs at least one second');
  assert.deepEqual(by.t2, { id: 't2', col: 2, row: 0, w: 1, h: 1, type: 'timer', duration: 90 });
  assert.deepEqual(by.s1, { id: 's1', col: 3, row: 0, w: 1, h: 1, type: 'stopwatch' });
  assert.deepEqual([by.n1.step, by.n1.onLong], [1, undefined], 'the step is at most 1000; a long press subtracts unless it resets');
  assert.deepEqual([by.n2.step, by.n2.onLong], [10, 'reset']);
  assert.equal(by.t3.duration, 300, 'at most 24 hours');
  assert.deepEqual(r.panel.actions, [], 'widgets run no action, so the unused one is dropped');
  assert.deepEqual(keysOf(r.panel), []);
});

test('problems with the panel as a whole make it invalid', () => {
  const bad = (raw, re) => {
    const r = validatePanel(raw);
    assert.equal(r.ok, false, JSON.stringify(raw));
    assert.equal(r.panel, null);
    assert.match(r.errors.join(' '), re);
  };
  bad(null, /object/);
  bad([], /object/);
  bad({ ...panelWith([]), format: 3 }, /newer version/);
  bad({ ...panelWith([]), format: '1' }, /format/);
  bad({ ...panelWith([]), grid: { cols: 0, rows: 3 } }, /grid/);
  bad({ ...panelWith([]), grid: { cols: 25, rows: 3 } }, /grid/);
  bad({ ...panelWith([]), grid: { cols: 2.5, rows: 3 } }, /grid/);
  bad({ ...panelWith([]), pages: [] }, /pages/);
  bad({ ...panelWith([]), pages: Array.from({ length: 51 }, (_, i) => ({ id: 'p' + i })) }, /50 pages/);
  bad({ ...panelWith([]), pages: [{ id: 'p1', layout: 'free' }] }, /newer version/);
  bad({ ...panelWith([]), pages: [{ id: 'p1' }, { id: 'p1' }] }, /unique/);
  bad({ ...panelWith([]), pages: [{ id: '../x' }] }, /unique/);
});

test('a button outside the grid, too big or overlapping another is dropped', () => {
  const r = validatePanel(panelWith([
    btn({ id: 'a', col: 0, row: 0, w: 2, h: 2 }),
    btn({ id: 'b', col: 1, row: 1 }), // inside a
    btn({ id: 'c', col: 5, row: 0 }), // the grid has columns 0–4
    btn({ id: 'd', col: 4, row: 0, w: 2 }), // spills out
    btn({ id: 'e', col: -1, row: 0 }),
    btn({ id: 'f', col: 2, row: 2 }),
    'nope',
  ]));
  assert.equal(r.ok, true);
  assert.deepEqual(r.panel.pages[0].buttons.map((b) => b.id), ['a', 'f']);
  assert.equal(r.warnings.length, 5);
});

test('an action that cannot work becomes a button without action, keeping its look', () => {
  const r = validatePanel(panelWith([
    btn({ id: 'k', key: 'ctrl+nosuchkey', label: 'Bad key' }),
    btn({ id: 't', col: 1, type: 'toggle', keys: ['f13'], label: 'One key' }),
    btn({ id: 'p', col: 2, type: 'page', page: 'missing', label: 'Nowhere' }),
    btn({ id: 'u', col: 3, type: 'launch', label: 'Unknown type' }),
  ]));
  assert.deepEqual(r.panel.pages[0].buttons.map((b) => [b.type, b.label, b.action, b.actions, b.page]), [
    ['none', 'Bad key', undefined, undefined, undefined],
    ['none', 'One key', undefined, undefined, undefined],
    ['none', 'Nowhere', undefined, undefined, undefined],
    ['none', 'Unknown type', undefined, undefined, undefined],
  ]);
  assert.equal(r.warnings.length, 4);
});

test('a combo can have several keys in order, up to the 64 characters the server accepts', () => {
  const keyOf = (key) => validatePanel(panelWith([btn({ key })])).panel.actions[0]?.default;
  assert.equal(keyOf('alt+numpad1+numpad6+numpad4'), 'alt+numpad1+numpad6+numpad4');
  assert.equal(keyOf('ctrl+shift+win+b'), 'ctrl+shift+win+b');
  const long = 'ctrl+shift+alt+win+numpad1+numpad2+numpad3+numpad4+numpad5+numpad6';
  assert.ok(long.length > 64);
  assert.equal(firstButton(validatePanel(panelWith([btn({ key: long })]))).type, 'none');
});

test('texts, emoji, colors and repeat values are cleaned', () => {
  const long = 'x'.repeat(100);
  const r = validatePanel(panelWith([
    btn({ id: 'a', label: ' \u0000Hi\u0007\r\nthere ', color: '#ABCDEF', textColor: 'red', labelPos: 'left', labelSize: 'xl' }),
    btn({ id: 'b', col: 1, label: long, icon: { kind: 'emoji', text: '👍🏽🇲🇽🎉x' } }),
    btn({ id: 'c', col: 2, type: 'repeat', repeat: 10 }),
    btn({ id: 'd', col: 3, icon: { kind: 'builtin', name: '<b>' } }),
    btn({ id: 'e', col: 4, icon: { kind: 'emoji', text: '   ' }, alt: { label: 'only for toggles' } }),
  ]));
  const [a, b, c, d, e] = r.panel.pages[0].buttons;
  assert.equal(a.label, 'Hi\nthere');
  assert.equal(a.color, '#abcdef');
  assert.equal(a.textColor, undefined);
  assert.equal(a.labelPos, undefined);
  assert.equal(a.labelSize, undefined);
  assert.equal([...b.label].length, LIMITS.text);
  assert.deepEqual(b.icon, { kind: 'emoji', text: '👍🏽🇲🇽' });
  assert.equal(c.repeat, 100);
  assert.equal(d.icon, undefined);
  assert.equal(e.icon, undefined);
  assert.equal(e.alt, undefined);
});

test('images must be under images/, named like the app names them and present', () => {
  const icon = (file) => btn({ icon: { kind: 'image', file } });
  const files = new Set(['images/0123456789ab.png']);
  const iconOf = (file, opts) => validatePanel(panelWith([icon(file)]), opts).panel.pages[0].buttons[0].icon;
  assert.deepEqual(iconOf('images/0123456789ab.png', { files }), { kind: 'image', file: 'images/0123456789ab.png' });
  assert.equal(iconOf('images/fffffffffff0.png', { files }), undefined, 'missing file');
  assert.deepEqual(iconOf('images/fffffffffff0.png'), { kind: 'image', file: 'images/fffffffffff0.png' }, 'without files only the name is checked');
  for (const bad of ['images/../manifest.json', '../images/a.png', 'images/a.svg', 'images/sub/a.png', '/images/a.png', 'images\\a.png', 'https://x/a.png']) {
    assert.equal(iconOf(bad), undefined, bad);
  }
});

test('an image is named after its bytes, in the shape validatePanel accepts', () => {
  const a = imageFile(Buffer.from('one image'));
  assert.match(a, /^images\/[0-9a-f]{12}\.png$/);
  assert.equal(imageFile(Buffer.from('one image')), a, 'the same bytes, the same name');
  assert.notEqual(imageFile(Buffer.from('another')), a);
  assert.deepEqual(validatePanel(panelWith([btn({ icon: { kind: 'image', file: a } })]), { files: new Set([a]) }).warnings, []);
});

test('a button background image follows the same rules as an image icon', () => {
  const files = new Set(['images/aaaaaaaaaaaa.png', 'images/bbbbbbbbbbbb.png']);
  const r = validatePanel(panelWith([
    btn({ id: 'a', bgImage: 'images/aaaaaaaaaaaa.png' }),
    btn({ id: 'b', col: 1, type: 'toggle', keys: ['f13', 'f14'], alt: { bgImage: 'images/bbbbbbbbbbbb.png' } }),
    btn({ id: 'c', col: 2, bgImage: 'images/cccccccccccc.png' }),
    btn({ id: 'd', col: 3, bgImage: '../manifest.json' }),
  ]), { files });
  const [a, b, c, d] = r.panel.pages[0].buttons;
  assert.equal(a.bgImage, 'images/aaaaaaaaaaaa.png');
  assert.deepEqual(b.alt, { bgImage: 'images/bbbbbbbbbbbb.png' });
  assert.equal(c.bgImage, undefined, 'missing file');
  assert.equal(d.bgImage, undefined, 'outside images/');
  assert.deepEqual(imagesOf(r.panel).sort(), ['images/aaaaaaaaaaaa.png', 'images/bbbbbbbbbbbb.png']);
});

test('button ids that are missing, invalid or repeated get a new unique one', () => {
  const r = validatePanel({
    format: 1, grid: { cols: 4, rows: 1 },
    pages: [
      { id: 'p1', buttons: [btn({ id: 'b2' }), btn({ col: 1 }), btn({ col: 2, id: 'b2' })] },
      { id: 'p2', buttons: [btn({ id: '<x>' })] },
    ],
  });
  const ids = r.panel.pages.flatMap((p) => p.buttons.map((b) => b.id));
  assert.equal(ids[0], 'b2');
  assert.equal(new Set(ids).size, 4);
  assert.ok(ids.every((id) => /^b\d+$/.test(id)));
});

test('style values are checked one by one: bad ones are dropped, good ones stay', () => {
  const r = validatePanel(panelWith([], {
    style: {
      theme: 'streamdeck',
      background: { kind: 'image', file: 'images/../x.png' },
      button: { radius: 99, border: 2, borderColor: 'blue', fill: 'flat', shadow: 'yes', imageFit: 'bleed' },
      spacing: 'huge',
      text: { color: '#ffffff', size: 'xxl', font: 'comic' },
      css: 'body { display: none }',
    },
  }));
  assert.deepEqual(r.panel.style, { button: { border: 2, fill: 'flat', imageFit: 'bleed' }, text: { color: '#ffffff' } });
  assert.equal(r.warnings.length, 8);

  const bg = (background, files) => validatePanel(panelWith([], { style: { background } }), { files }).panel.style?.background;
  assert.deepEqual(bg({ kind: 'color', color: '#000000' }), { kind: 'color', color: '#000000' });
  assert.deepEqual(bg({ kind: 'image', file: 'images/abc.png', dim: 40 }, new Set(['images/abc.png'])), { kind: 'image', file: 'images/abc.png', dim: 40 });
  assert.deepEqual(bg({ kind: 'image', file: 'images/abc.png', dim: 90 }), { kind: 'image', file: 'images/abc.png' });
  assert.equal(bg({ kind: 'gradient', colors: ['#000000'] }), undefined);
  const tabs = validatePanel(panelWith([], { style: { tabs: { radius: 25, fill: 'gradient', activeColor: '#FF0000', textColor: 'red', activeTextColor: '#ffffff' } } }));
  assert.deepEqual(tabs.panel.style.tabs, { activeColor: '#ff0000', activeTextColor: '#ffffff' });
  assert.equal(tabs.warnings.length, 3);
  assert.equal(bg({ kind: 'image', file: 'images/abc.png' }, new Set()), undefined);
});

test(`a panel can have at most ${LIMITS.actions} actions (the manifest limit)`, () => {
  const keyFor = (i) => ['', 'ctrl+', 'shift+', 'alt+', 'ctrl+shift+', 'ctrl+alt+', 'shift+alt+', 'ctrl+shift+alt+'][Math.floor(i / 24) % 8] +
    (Math.floor(i / 192) ? 'win+' : '') + 'f' + ((i % 24) + 1);
  const page = (from, n) => Array.from({ length: n }, (_, i) => btn({ col: i % 24, row: Math.floor(i / 24), key: keyFor(from + i) }));
  const ok = validatePanel({ format: 1, grid: { cols: 24, rows: 24 }, pages: [{ id: 'p1', buttons: page(0, 300) }] });
  assert.equal(ok.ok, true);
  assert.equal(keysOf(ok.panel).length, 300);
  const tooMany = validatePanel({ format: 1, grid: { cols: 24, rows: 24 }, pages: [{ id: 'p1', buttons: page(0, 300) }, { id: 'p2', buttons: page(300, 1) }] });
  assert.equal(tooMany.ok, false);
  assert.match(tooMany.errors[0], /301 actions/);
});

test('keysOf lists each key once, normalized; imagesOf finds every image', () => {
  const { panel } = validatePanel(FULL);
  assert.deepEqual(keysOf(panel), ['ctrl+c', 'alt', 'volup', 'f14', 'f15'], 'macro steps too');
  assert.deepEqual(keysOf(validatePanel(panelWith([btn({ key: 'Ctrl + C' }), btn({ col: 1, key: 'ctrl+c' })])).panel), ['ctrl+c']);
  const withBg = validatePanel({ ...FULL, style: { background: { kind: 'image', file: 'images/bg.png' } } }).panel;
  assert.deepEqual(imagesOf(withBg), ['images/0123456789ab.png', 'images/bg.png']);
});

test('panel ids: ASCII slug of the name, never over 64 characters, valid as a manifest id', () => {
  assert.equal(panelId('Diseño de Sonido', 'ab12'), 'panel-diseno-de-sonido-ab12');
  assert.equal(panelId('  !!!  ', 'ab12'), 'panel-panel-ab12');
  assert.equal(panelId('', 'ab12'), 'panel-panel-ab12');
  assert.equal(panelId('日本語', 'ab12'), 'panel-panel-ab12');
  const long = panelId('a very long name '.repeat(10), 'ab12');
  assert.ok(long.length <= 64, long);
  assert.match(long, /^panel-a-very-long-name-[a-z-]*[a-z]-ab12$/);
  assert.match(panelId('x'), /^panel-x-[0-9a-f]{4}$/);
  for (const id of [long, panelId('Diseño'), panelId('')]) assert.equal(validateManifest({ id }).ok, true, id);
});

test('nextVersion raises the patch number, or starts at 1.0.0', () => {
  assert.equal(nextVersion('1.0.4'), '1.0.5');
  assert.equal(nextVersion('2.3.9'), '2.3.10');
  assert.equal(nextVersion('1.0'), '1.0.0');
  assert.equal(nextVersion(undefined), '1.0.0');
});

test('buildShard writes a valid manifest and a layout.js that cannot break out of its script', () => {
  const hostile = panelWith([btn({ label: '</script><script>alert(1)</script>\u2028x', key: 'ctrl+c' })]);
  const { panel } = validatePanel(hostile);
  const { manifest, files } = buildShard({ panel, meta: { name: 'Mi panel </script>', icon: '🎛️', apps: ['obs64.exe'] } });
  assert.match(manifest.id, /^panel-mi-panel-script-[0-9a-f]{4}$/);
  assert.equal(manifest.version, '1.0.0');
  assert.equal(manifest.minAppVersion, '0.7.0');
  assert.equal(manifest.permissions, undefined, 'a panel presses its actions, never keys of its own');
  assert.deepEqual(manifest.actions, [{ id: 'a1', label: '</script><script>alert(1)</script> x', default: 'ctrl+c' }], 'one line');
  const checked = validateManifest(JSON.parse(files['manifest.json']), { appVersion: '0.7.0' });
  assert.deepEqual(checked.errors, []);
  assert.deepEqual(checked.manifest.apps, ['obs64.exe']);
  assert.equal(manifest.tags, undefined, 'no tags chosen: no field');
  assert.deepEqual(buildShard({ panel, meta: { name: 'Tagged', tags: ['streaming', 'audio'] } }).manifest.tags, ['streaming', 'audio']);
  assert.deepEqual(JSON.parse(files['panel.json']), panel);

  assert.ok(!/<\/script/i.test(files['layout.js']));
  assert.ok(!files['layout.js'].includes('\u2028'));
  const sandbox = { window: {} };
  vm.runInNewContext(files['layout.js'], sandbox);
  assert.deepEqual(JSON.parse(JSON.stringify(sandbox.window.LS_PANEL)), panel);
  assert.equal(sandbox.window.LS_PANEL_NAME, 'Mi panel </script>');
});

test('the manifest lists every action with a name, its kind and its default', () => {
  const names = { key: (combo) => combo.toUpperCase() };
  const { manifest } = buildShard({ panel: validatePanel(FULL).panel, meta: { name: 'Stream' }, names });
  assert.deepEqual(manifest.actions, [
    { id: 'copy', label: 'Copy to clipboard', default: 'ctrl+c' },
    { id: 'alt', label: 'ALT', default: 'alt' },
    { id: 'vol', label: 'VOLUP', default: 'volup' },
    { id: 'mic-on', label: 'Mic on', default: 'f14' },
    { id: 'mic-off', label: 'Mic off', default: { macro: [{ keys: 'f15' }, { wait: 100 }, { text: 'Muted' }] } },
    { id: 'browser', label: 'Browser', kind: 'open' },
  ]);
  const checked = validateManifest(manifest, { appVersion: '0.7.0' });
  assert.deepEqual(checked.errors, []);
  assert.equal(checked.manifest.actions.length, 6);
});

test('saving an existing panel keeps its id and manifest details and raises the version', () => {
  const { panel } = validatePanel(FULL);
  const meta = { id: 'panel-obs-1a2b', name: 'OBS', author: 'Ana', version: '1.0.7', description: 'Scenes', apps: ['obs64.exe'], license: 'MIT', url: 'https://ana.example/obs' };
  const { manifest } = buildShard({ panel, meta });
  assert.equal(manifest.id, 'panel-obs-1a2b');
  assert.equal(manifest.version, '1.0.8');
  assert.equal(manifest.author, 'Ana');
  assert.equal(manifest.description, 'Scenes');
  assert.deepEqual(manifest.apps, ['obs64.exe']);
  assert.equal(manifest.license, 'MIT');
  assert.equal(manifest.url, 'https://ana.example/obs');
});

test('panels from the gallery, a web address or a file are someone else\'s; the editor\'s and older ones are the user\'s', () => {
  assert.equal(isOwnPanel(null), true, 'installed before 0.5.1');
  assert.equal(isOwnPanel({ kind: 'editor' }), true);
  for (const kind of ['gallery', 'url', 'file']) assert.equal(isOwnPanel({ kind }), false, kind);
});

test('a copy is named "<name> (copy)" within the 60-character limit, and the suffix is never cut', () => {
  assert.equal(copyName('Office'), 'Office (copy)');
  assert.equal(copyName('  Oficina ', (n) => `${n} (copia)`), 'Oficina (copia)');
  const long = copyName('x'.repeat(60), (n) => `${n} (copia)`);
  assert.equal([...long].length, LIMITS.text);
  assert.ok(long.endsWith('x (copia)'));
  const emoji = copyName('🎛️'.repeat(40));
  assert.ok([...emoji].length <= LIMITS.text && emoji.endsWith(' (copy)'), 'counted in code points, like the name itself');
  assert.equal(copyName('a'.repeat(52) + ' bcdefgh'), 'a'.repeat(52) + ' (copy)', 'a cut that ends in a space leaves no double space');
  assert.equal(copyName(''), 'Panel (copy)');
});

test('opening someone else\'s panel: the copy keeps author, license, link and apps, and has no id or version yet', () => {
  const meta = { name: 'OBS', icon: '🎬', author: 'Ana', version: '2.0.1', description: 'Scenes', apps: ['obs64.exe'], license: 'MIT', url: 'https://ana.example/obs' };
  const c = copyOfPanel({ id: 'obs-scenes', meta, format: (n) => `${n} (copia)` });
  assert.deepEqual(c.copiedFrom, { id: 'obs-scenes', version: '2.0.1' });
  assert.deepEqual(c.meta, { name: 'OBS (copia)', icon: '🎬', author: 'Ana', description: 'Scenes', apps: ['obs64.exe'], license: 'MIT', url: 'https://ana.example/obs' });
  assert.equal(meta.name, 'OBS', 'the original details are not changed');
  const { manifest } = buildShard({ panel: validatePanel(FULL).panel, meta: c.meta });
  assert.match(manifest.id, /^panel-obs-copia-[0-9a-f]{4}$/);
  assert.equal(manifest.version, '1.0.0');
  assert.deepEqual([manifest.license, manifest.url, manifest.author], ['MIT', 'https://ana.example/obs', 'Ana']);
  assert.deepEqual(copyOfPanel({ id: 'x', meta: { name: 'X' } }).copiedFrom, { id: 'x', version: null }, 'a manifest without a version');
});

test('a generated panel folder with the template passes the install review', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'libreshard-panel-test-'));
  try {
    const template = {};
    for (const name of fs.readdirSync(PANEL_TEMPLATE)) template[name] = fs.readFileSync(path.join(PANEL_TEMPLATE, name), 'utf8');
    assert.deepEqual(Object.keys(template).sort(), ['index.html', 'libreshard.css', 'libreshard.js', 'panel.js', 'themes.js']);
    const { panel } = validatePanel(FULL);
    const { manifest, files } = buildShard({ panel, meta: { name: 'Stream' }, template });
    for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), content);
    const r = installer.describe(dir, { appVersion: '0.7.0' });
    assert.deepEqual(r.errors, undefined);
    assert.equal(r.manifest.id, manifest.id);
    assert.deepEqual(r.manifest.actions.map((a) => a.id), ['copy', 'alt', 'vol', 'mic-on', 'mic-off', 'browser']);
    assert.equal(installer.describe(dir, { appVersion: '0.6.0' }).ok, false, 'older apps refuse format 2 panels');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
