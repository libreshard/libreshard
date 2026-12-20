// viewer/shard-api.js reads what the viewer passes in the shard's URL. Run in a bare context with
// just the browser objects it touches at load time.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'viewer', 'shard-api.js'), 'utf8');

function load(search) {
  const props = {};
  const root = { dataset: {}, lang: '', style: { setProperty: (k, v) => { props[k] = v; } } };
  const document = { documentElement: root, addEventListener() {}, querySelectorAll: () => [] };
  const window = { addEventListener() {} };
  const context = {
    window, document, location: { search }, navigator: { language: 'en' },
    parent: { postMessage() {} }, URLSearchParams, setTimeout, clearTimeout, console,
  };
  window.window = window;
  vm.createContext(context);
  vm.runInContext(source, context);
  return { Shard: window.Shard, root, props };
}

test('the corner and its size come from the URL, and the root element gets them', () => {
  const { Shard, root, props } = load('?lang=es&os=windows&corner=br&cornerSize=76');
  assert.equal(Shard.corner, 'br');
  assert.equal(Shard.cornerSize, 76);
  assert.equal(root.dataset.lsCorner, 'br');
  assert.equal(props['--ls-corner'], '76px');
});

test('without a viewer, or with values it never sends, it is the top-left corner at 64 px', () => {
  for (const search of ['', '?corner=middle&cornerSize=9999', '?corner=TR&cornerSize=12', '?cornerSize=abc']) {
    const { Shard, root, props } = load(search);
    assert.equal(Shard.corner, 'tl', search);
    assert.equal(Shard.cornerSize, 64, search);
    assert.equal(root.dataset.lsCorner, 'tl', search);
    assert.deepEqual(props, {}, search);
  }
});

test('the default size leaves the stylesheet alone', () => {
  const { Shard, props } = load('?corner=tr&cornerSize=64');
  assert.equal(Shard.corner, 'tr');
  assert.deepEqual(props, {});
});

// Loads shard-api.js with document listeners that can be fired, and a parent that records messages
function loadLive(extra = {}) {
  const posted = [];
  const handlers = {};
  const root = { dataset: {}, lang: '', style: { setProperty() {} } };
  const document = {
    documentElement: root, querySelectorAll: () => [],
    addEventListener: (type, fn) => { (handlers[type] = handlers[type] || []).push(fn); },
  };
  const windowListeners = {};
  const parent = { postMessage: (m) => posted.push(m) };
  // The context is the page's window, as in a browser: handlers reach Shard as a global
  const context = { document, location: { search: '' }, navigator: { language: 'en' }, parent, URLSearchParams, setTimeout, clearTimeout, setInterval, clearInterval, console };
  Object.assign(context, extra);
  context.window = context;
  context.addEventListener = (type, fn) => { windowListeners[type] = fn; };
  vm.createContext(context);
  vm.runInContext(source, context);
  const fire = (type, e) => (handlers[type] || []).forEach((fn) => fn(e));
  return { Shard: context.Shard, posted, fire, windowListeners, parent };
}

// A fake element: closest(selector) matches when it has one of the attributes the selector names
function button(attrs) {
  const dataset = {};
  for (const [k, v] of Object.entries(attrs)) dataset[k.replace(/^data-/, '').replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = v;
  const el = {
    dataset, contains: () => true, setPointerCapture() {},
    hasAttribute: (a) => a in attrs,
    closest: (sel) => (sel.split(',').some((part) => (part.match(/\[([a-z-]+)\]/g) || []).every((m) => m.slice(1, -1) in attrs) && !/:not/.test(part)) ? el : null),
  };
  return el;
}

test('Shard.action and its variants send the action name, never keys', () => {
  const { Shard, posted } = loadLive();
  Shard.action('mute');
  Shard.actionDown('talk');
  Shard.actionUp('talk');
  assert.deepEqual(posted.map(({ t, action, keys }) => ({ t, action, keys })), [
    { t: 'press', action: 'mute', keys: undefined },
    { t: 'down', action: 'talk', keys: undefined },
    { t: 'up', action: 'talk', keys: undefined },
  ]);
});

test('Shard.vibrate asks the viewer for a tap\'s, a long press\'s or an alarm\'s pulse, nothing else', () => {
  const { Shard, posted } = loadLive();
  Shard.vibrate();
  Shard.vibrate('long');
  Shard.vibrate('alarm');
  Shard.vibrate([9999, 1, 9999]);
  assert.deepEqual(posted.map(({ t, kind }) => ({ t, kind })), [
    { t: 'vibrate', kind: 'tap' }, { t: 'vibrate', kind: 'long' }, { t: 'vibrate', kind: 'alarm' }, { t: 'vibrate', kind: 'tap' },
  ]);
});

test('[data-action] presses on click, [data-action-hold] holds while the finger is down', () => {
  const { posted, fire } = loadLive();
  fire('click', { target: button({ 'data-action': 'mute' }), detail: 1 });
  fire('click', { target: button({ 'data-action': 'mute', 'data-key': 'f13' }), detail: 1 });
  const hold = button({ 'data-action-hold': 'talk' });
  fire('pointerdown', { target: hold, pointerId: 1, isPrimary: true });
  fire('pointerup', { target: hold, pointerId: 1, isPrimary: true });
  assert.deepEqual(posted.map(({ t, action }) => [t, action]), [['press', 'mute'], ['press', 'mute'], ['down', 'talk'], ['up', 'talk']]);
});

test('Shard.actions() asks the viewer, and onActions hears the PC\'s changes', async () => {
  const { Shard, posted, windowListeners, parent } = loadLive();
  const heard = [];
  Shard.onActions((v) => heard.push(v));
  const pending = Shard.actions();
  const ask = posted.at(-1);
  assert.equal(ask.t, 'actions');
  windowListeners.message({ source: parent, data: { __libreshard: true, t: 'actions', id: ask.id, values: { mute: { keys: 'f13' } } } });
  assert.deepEqual(await pending, { mute: { keys: 'f13' } });
  windowListeners.message({ source: parent, data: { __libreshard: true, t: 'actions', values: { mute: null } } });
  windowListeners.message({ source: {}, data: { __libreshard: true, t: 'actions', values: { evil: true } } });
  assert.deepEqual(heard, [{ mute: null }], 'only messages from the viewer count');
});

test('Shard.state() asks the viewer; onState asks it to watch and hears each change', async () => {
  const { Shard, posted, windowListeners, parent } = loadLive();
  const heard = [];
  Shard.onState((v) => heard.push(v));
  assert.deepEqual(posted.at(-1), { __shard: true, t: 'watch' });
  const pending = Shard.state();
  const ask = posted.at(-1);
  assert.equal(ask.t, 'state');
  const values = { volume: { level: 40, muted: false } };
  windowListeners.message({ source: parent, data: { __libreshard: true, t: 'state', id: ask.id, values } });
  assert.deepEqual(await pending, values);
  windowListeners.message({ source: parent, data: { __libreshard: true, t: 'state', values: { volume: { level: 41, muted: false } } } });
  windowListeners.message({ source: {}, data: { __libreshard: true, t: 'state', values: { volume: { level: 0 } } } });
  assert.deepEqual(heard, [{ volume: { level: 41, muted: false } }], 'only messages from the viewer count');
});

/* ---------- Gestures ---------- */

// Timers that only run when the test moves the clock
function fakeClock() {
  let now = 0;
  let seq = 0;
  const timers = new Map();
  return {
    now: () => now,
    setTimeout: (fn, ms) => { timers.set(++seq, { fn, at: now + ms }); return seq; },
    clearTimeout: (id) => timers.delete(id),
    advance(ms) {
      const end = now + ms;
      for (;;) {
        const next = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        timers.delete(next[0]);
        now = next[1].at;
        next[1].fn();
      }
      now = end;
    },
  };
}

function gestures() {
  const clock = fakeClock();
  const warnings = [];
  const fakeConsole = { ...console, warn: (...a) => warnings.push(a[0]) };
  const live = loadLive({ setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, console: fakeConsole });
  const presses = () => live.posted.filter((m) => m.t === 'press').map(({ action, keys, long }) => (action ? 'a:' + action : 'k:' + keys) + (long ? ' long' : ''));
  // A whole tap with the primary pointer: down, up after `ms`, then the click
  const down = (el, extra = {}) => live.fire('pointerdown', { target: el, pointerId: 1, isPrimary: true, clientX: 0, clientY: 0, ...extra });
  const up = (el, extra = {}) => live.fire('pointerup', { target: el, pointerId: 1, isPrimary: true, clientX: 0, clientY: 0, ...extra });
  const click = (el) => live.fire('click', { target: el, detail: 1 });
  const tapOn = (el, ms = 50) => { down(el); clock.advance(ms); up(el); click(el); };
  return { ...live, clock, warnings, presses, down, up, click, tapOn };
}

test('a long press fires once the finger has stayed 500 ms, and its tap is not pressed too', () => {
  const g = gestures();
  const el = button({ 'data-key': 'f1', 'data-long-key': 'f2' });
  g.down(el);
  g.clock.advance(499);
  assert.deepEqual(g.presses(), []);
  g.clock.advance(1);
  assert.deepEqual(g.presses(), ['k:f2 long'], 'while the finger is still down');
  g.up(el);
  g.click(el);
  assert.deepEqual(g.presses(), ['k:f2 long']);
  g.tapOn(el);
  assert.deepEqual(g.presses(), ['k:f2 long', 'k:f1'], 'a short tap presses its key at once');
});

test('a finger that moves is not a long press; one that lifted elsewhere never swallows the next tap', () => {
  const g = gestures();
  const el = button({ 'data-action': 'tap', 'data-long-action': 'long' });
  g.down(el);
  g.fire('pointermove', { target: el, pointerId: 1, clientX: 30, clientY: 0 });
  g.clock.advance(800);
  g.up(el);
  g.click(el);
  assert.deepEqual(g.presses(), ['a:tap']);
  // Long press, then the finger slides off and lifts: no click comes
  g.down(el);
  g.clock.advance(600);
  g.up(el);
  g.tapOn(el);
  assert.deepEqual(g.presses(), ['a:tap', 'a:long long', 'a:tap']);
});

test('a double tap: the single one waits 250 ms; two within it are the double', () => {
  const g = gestures();
  const el = button({ 'data-action': 'one', 'data-double-action': 'two' });
  g.tapOn(el);
  assert.deepEqual(g.presses(), [], 'waiting for a second tap');
  g.clock.advance(250);
  assert.deepEqual(g.presses(), ['a:one']);
  g.tapOn(el);
  g.clock.advance(100);
  g.tapOn(el);
  g.clock.advance(1000);
  assert.deepEqual(g.presses(), ['a:one', 'a:two'], 'the double replaces both taps');
  // A button with only a double tap does nothing on one
  const only = button({ 'data-double-key': 'f3' });
  g.tapOn(only);
  g.clock.advance(1000);
  assert.deepEqual(g.presses(), ['a:one', 'a:two']);
  g.tapOn(only);
  g.tapOn(only);
  assert.deepEqual(g.presses(), ['a:one', 'a:two', 'k:f3']);
  // Buttons without gestures don't wait
  g.tapOn(button({ 'data-key': 'f4' }));
  assert.deepEqual(g.presses().at(-1), 'k:f4');
});

test('gestures are ignored on buttons that hold or repeat, with one warning each', () => {
  const g = gestures();
  const hold = button({ 'data-hold': 'shift', 'data-long-key': 'f2' });
  g.down(hold);
  g.clock.advance(600);
  g.up(hold);
  g.down(hold);
  g.up(hold);
  assert.deepEqual(g.presses(), []);
  assert.deepEqual(g.posted.map((m) => m.t), ['down', 'up', 'down', 'up'], 'it still holds');
  assert.equal(g.warnings.length, 1);
  const rep = button({ 'data-key': 'volup', 'data-repeat': '', 'data-double-key': 'f2' });
  g.down(rep);
  g.up(rep);
  g.click(rep);
  g.clock.advance(500);
  assert.deepEqual(g.presses(), ['k:volup']);
  assert.equal(g.warnings.length, 2);
});

test('a second finger gets the gestures too, and the browser menu never opens on a long-press button', () => {
  const g = gestures();
  const el = button({ 'data-key': 'f1', 'data-long-key': 'f2' });
  g.fire('pointerdown', { target: el, pointerId: 7, isPrimary: false, clientX: 0, clientY: 0 });
  g.clock.advance(500);
  g.fire('pointerup', { target: el, pointerId: 7, isPrimary: false, clientX: 0, clientY: 0 });
  assert.deepEqual(g.presses(), ['k:f2 long']);
  let prevented = 0;
  const menu = (target) => g.fire('contextmenu', { target, preventDefault: () => prevented++ });
  menu(el);
  menu(button({ 'data-key': 'f1' }));
  assert.equal(prevented, 1);
});

test('a button\'s own sound on tap goes with its press, its hold and its gestures', () => {
  const g = gestures();
  g.click(button({ 'data-action': 'mute', 'data-tap-sound': 'soft' }));
  const hold = button({ 'data-action-hold': 'talk', 'data-tap-sound': 'none' });
  g.down(hold);
  g.up(hold);
  const twice = button({ 'data-action': 'one', 'data-double-action': 'two', 'data-tap-sound': 'click' });
  g.tapOn(twice);
  g.tapOn(twice);
  const long = button({ 'data-key': 'f1', 'data-long-key': 'f2' });
  g.down(long);
  g.clock.advance(500);
  g.up(long);
  g.click(long);
  g.Shard.action('x', { tapSound: 'tap', other: 1 });
  const pick = ({ t, action, keys, tapSound, long: l, double, repeat }) => ({ t, what: action || keys, tapSound, long: l, double, repeat });
  assert.deepEqual(g.posted.map(pick), [
    { t: 'press', what: 'mute', tapSound: 'soft', long: undefined, double: undefined, repeat: undefined },
    { t: 'down', what: 'talk', tapSound: 'none', long: undefined, double: undefined, repeat: undefined },
    { t: 'up', what: 'talk', tapSound: undefined, long: undefined, double: undefined, repeat: undefined },
    { t: 'press', what: 'two', tapSound: 'click', long: undefined, double: true, repeat: undefined },
    { t: 'press', what: 'f2', tapSound: undefined, long: true, double: undefined, repeat: undefined },
    { t: 'press', what: 'x', tapSound: 'tap', long: undefined, double: undefined, repeat: undefined },
  ]);
});

test('a repeating button\'s first press makes the sound; the ones that follow carry repeat', () => {
  let interval = null;
  const live = loadLive({ setInterval: (fn) => { interval = fn; return 1; }, clearInterval() {}, setTimeout: (fn) => { fn(); return 1; } });
  const el = button({ 'data-action': 'vol', 'data-repeat': '100', 'data-tap-sound': 'tap' });
  live.fire('pointerdown', { target: el, pointerId: 1, isPrimary: true });
  interval();
  interval();
  assert.deepEqual(live.posted.map(({ action, tapSound, repeat }) => [action, tapSound, repeat]), [
    ['vol', 'tap', undefined], ['vol', 'tap', true], ['vol', 'tap', true],
  ]);
});

/* ---------- Value actions ---------- */

test('Shard.set sends a value at most every 50 ms per action, always ending with the last one', () => {
  const clock = fakeClock();
  clock.advance(1000);
  const { Shard, posted } = loadLive({ setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, Date: { now: clock.now } });
  const sets = () => posted.filter((m) => m.t === 'set').map(({ action, value }) => [action, value]);
  Shard.set('vol', 10);
  Shard.set('vol', 11);
  Shard.set('vol', '12');
  Shard.set('pan', 0.5);
  Shard.set('vol', NaN);
  Shard.set('vol', 'loud');
  assert.deepEqual(sets(), [['vol', 10], ['pan', 0.5]], 'the first goes at once; each action on its own');
  clock.advance(20);
  Shard.set('vol', 13);
  clock.advance(29);
  assert.equal(sets().length, 2);
  clock.advance(1);
  assert.deepEqual(sets().at(-1), ['vol', 13], 'the latest, 50 ms after the first');
  clock.advance(200);
  assert.equal(sets().length, 3, 'nothing more');
});

test('moving an <input data-action-value> sets its action', () => {
  const { posted, fire } = loadLive();
  const range = button({ 'data-action-value': 'vol' });
  range.value = '42';
  fire('input', { target: range });
  fire('input', { target: button({ 'data-action': 'mute' }) });
  assert.deepEqual(posted.filter((m) => m.t === 'set').map(({ action, value }) => [action, value]), [['vol', 42]]);
});

/* ---------- The mouse ---------- */

test('Shard.pointer adds moves up and sends whole pixels at most every 16 ms; a click sends what waited first', () => {
  const clock = fakeClock();
  clock.advance(1000);
  const { Shard, posted } = loadLive({ setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, Date: { now: clock.now } });
  const sent = () => posted.filter((m) => ['pointer', 'scroll', 'click'].includes(m.t)).map(({ t, dx, dy, button, phase }) => [t, dx ?? button, dy ?? phase]);
  Shard.pointer.move(2.5, 1);
  assert.deepEqual(sent(), [['pointer', 2, 1]], 'the first goes at once; half a pixel waits');
  Shard.pointer.move(3, -1);
  Shard.pointer.move(4, 0);
  clock.advance(15);
  assert.equal(sent().length, 1);
  clock.advance(1);
  assert.deepEqual(sent().at(-1), ['pointer', 7, -1], 'the rest, with the half pixel that waited');
  Shard.pointer.move(5000, 0);
  Shard.pointer.scroll(0, 0.25);
  Shard.pointer.click();
  const last = sent().slice(-3);
  assert.deepEqual(last.at(-1), ['click', 'left', undefined], 'the click goes last');
  assert.deepEqual(last.slice(0, 2).sort(), [['pointer', 1000, 0], ['scroll', 0, 0.25]], 'what waited goes first, at most 1000 px a message');
  clock.advance(100);
  assert.equal(sent().filter((m) => m[0] === 'pointer').reduce((n, m) => n + m[1], 0), 2 + 7 + 5000.5 - 0.5, 'the rest of a big move follows');
  Shard.pointer.down('right');
  Shard.pointer.up('right');
  Shard.pointer.move('x', 1);
  assert.deepEqual(sent().slice(-2), [['click', 'right', 'down'], ['click', 'right', 'up']]);
});

test('dragging a finger in a [data-scroll] zone scrolls like a page: up scrolls down; a negative value turns it', () => {
  const clock = fakeClock();
  clock.advance(1000);
  const { posted, fire } = loadLive({ setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, Date: { now: clock.now } });
  const zone = button({ 'data-scroll': '20' });
  fire('pointerdown', { target: zone, pointerId: 1, clientX: 100, clientY: 100 });
  fire('pointermove', { target: zone, pointerId: 1, clientX: 100, clientY: 60 });
  fire('pointerup', { target: zone, pointerId: 1 });
  fire('pointermove', { target: zone, pointerId: 1, clientX: 100, clientY: 0 });
  const reversed = button({ 'data-scroll': '-20' });
  fire('pointerdown', { target: reversed, pointerId: 2, clientX: 0, clientY: 0 });
  fire('pointermove', { target: reversed, pointerId: 2, clientX: 0, clientY: -40 });
  clock.advance(16);
  assert.deepEqual(posted.filter((m) => m.t === 'scroll').map(({ dx, dy }) => [dx, dy]), [[0, 2], [0, -2]]);
});
