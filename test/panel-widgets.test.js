// Widgets of panels made with the editor (shard-base/panel.js): how a timer or stopwatch writes its
// time, and which saved states are taken back when the tablet reloads the panel (Shard.load() gives
// back whatever the shard saved, so it's checked like any input). panel.js is browser code, so it
// runs here in a bare context, as a script, the way the tablet loads it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const context = { window: {}, document: { readyState: 'complete' } };
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'shard-base', 'panel.js'), 'utf8'), context);
const { clockTime, cleanWidget, fillLive } = context.window.LibrePanel;
const plain = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v))); // objects from the other context

test('times: minutes and seconds, hours once there are some, tenths for the stopwatch under an hour', () => {
  assert.equal(clockTime(0, false), '0:00');
  assert.equal(clockTime(75000, false), '1:15');
  assert.equal(clockTime(75380, true), '1:15.3');
  assert.equal(clockTime(59 * 60000 + 59999, true), '59:59.9');
  assert.equal(clockTime(3723000, true), '1:02:03', 'no tenths past an hour');
  assert.equal(clockTime(24 * 3600000, false), '24:00:00');
});

test('saved counters: a whole number within ±999999', () => {
  const b = { id: 'n', type: 'counter', step: 1 };
  assert.deepEqual(plain(cleanWidget(b, { n: 42 })), { n: 42 });
  assert.deepEqual(plain(cleanWidget(b, { n: -7.6 })), { n: -8 });
  for (const bad of [{ n: 1e7 }, { n: '3' }, { n: NaN }, {}, null, 'x', [1]]) assert.equal(cleanWidget(b, bad), undefined, JSON.stringify(bad));
});

test('saved stopwatches: time so far, and when it started if it is running (never in the future)', () => {
  const b = { id: 's', type: 'stopwatch' };
  const now = Date.now();
  assert.deepEqual(plain(cleanWidget(b, { ms: 1500 })), { ms: 1500 });
  assert.deepEqual(plain(cleanWidget(b, { ms: 0, since: now - 5000 })), { ms: 0, since: now - 5000 });
  assert.deepEqual(plain(cleanWidget(b, { ms: 10, since: now + 60000 })), { ms: 10 }, 'a start in the future is dropped');
  assert.equal(cleanWidget(b, { ms: -1 }), undefined);
  assert.equal(cleanWidget(b, { since: now }), undefined);
});

test('saved timers: time left, when it ends, or finished; nothing longer than its duration', () => {
  const b = { id: 't', type: 'timer', duration: 60 };
  const now = Date.now();
  assert.deepEqual(plain(cleanWidget(b, { left: 30000 })), { left: 30000 });
  assert.deepEqual(plain(cleanWidget(b, { end: now + 30000 })), { end: now + 30000 });
  assert.deepEqual(plain(cleanWidget(b, { end: now - 1000 })), { end: now - 1000 }, 'one that ran out while away ends at once');
  assert.deepEqual(plain(cleanWidget(b, { done: true, left: 99 })), { left: 0, done: true });
  assert.equal(cleanWidget(b, { left: 61000 }), undefined, 'the duration was shortened in the editor: it starts over');
  assert.equal(cleanWidget(b, { end: now + 61000 }), undefined);
  assert.equal(cleanWidget(b, { left: 'soon' }), undefined);
});

test('clocks and other buttons have no saved state', () => {
  assert.equal(cleanWidget({ id: 'c', type: 'clock' }, { n: 1 }), undefined);
  assert.equal(cleanWidget({ id: 'p', type: 'press' }, { n: 1 }), undefined);
});

test('live text: each token gets its value, rounded; unknown data is a dash and other braces stay', () => {
  const d = { volume: { level: 40.4, muted: false }, system: { cpu: 7.6, ram: 51 }, media: { title: 'Song', artist: '' }, app: { name: 'Firefox' } };
  assert.equal(fillLive('{volume}% · {cpu}% · {ram}%', d), '40% · 8% · 51%');
  assert.equal(fillLive('{media.title} — {media.artist}', d), 'Song — —');
  assert.equal(fillLive('{app} {media.album} {x}', d), 'Firefox {media.album} {x}');
  assert.equal(fillLive('{volume} {app}', { volume: null }), '— —');
  assert.equal(fillLive('{volume}', undefined), '—');
});
