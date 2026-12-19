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
function loadLive() {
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
