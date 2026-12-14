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
