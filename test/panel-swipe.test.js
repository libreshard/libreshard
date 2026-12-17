// Swiping between the pages of a panel made with the editor (shard-base/panel.js): which finished
// touches count as a swipe. panel.js is browser code, so it runs here in a bare context, as a
// script, the way the tablet loads it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const context = { window: {}, document: { readyState: 'complete' } };
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'shard-base', 'panel.js'), 'utf8'), context);
const { swipeStep } = context.window.LibrePanel;
const WIDTH = 1280; // a landscape tablet: far enough is 192 px

test('a long sideways move goes to the next page leftwards and to the previous one rightwards', () => {
  assert.equal(swipeStep(-300, 20, 600, WIDTH), 1);
  assert.equal(swipeStep(300, -20, 600, WIDTH), -1);
});

test('a quick flick counts even when short', () => {
  assert.equal(swipeStep(-50, 5, 200, WIDTH), 1);
  assert.equal(swipeStep(50, 5, 200, WIDTH), -1);
  assert.equal(swipeStep(-50, 5, 500, WIDTH), 0); // short and slow: not a swipe
});

test('a tap that wanders a little is still a tap', () => {
  assert.equal(swipeStep(-15, 4, 120, WIDTH), 0);
  assert.equal(swipeStep(-39, 0, 100, WIDTH), 0);
  assert.equal(swipeStep(0, 0, 80, WIDTH), 0);
});

test('mostly vertical or diagonal moves are not swipes', () => {
  assert.equal(swipeStep(-200, 300, 400, WIDTH), 0);
  assert.equal(swipeStep(-300, 210, 400, WIDTH), 0);
  assert.equal(swipeStep(-300, 190, 400, WIDTH), 1);
});

test('far enough grows with the width, but never below 60 px', () => {
  assert.equal(swipeStep(-150, 0, 600, WIDTH), 0);
  assert.equal(swipeStep(-200, 0, 600, WIDTH), 1);
  assert.equal(swipeStep(-60, 0, 600, 300), 1); // a narrow phone
  assert.equal(swipeStep(-55, 0, 600, 300), 0);
});
