// Panels that use connectors (0.8): actions that go to a connector's action, buttons that follow what
// a connector publishes, texts that show it, and what the generated manifest asks for. The tablet
// side (shard-base/panel.js) runs here in a bare context, as a script, the way the tablet loads it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { validatePanel, buildShard, actionLabels, connectorsOf } = require('../panel-format');
const { validateManifest } = require('../manifest');

const panel = (actions, buttons) => ({ format: 2, grid: { cols: 4, rows: 2 }, actions, pages: [{ id: 'p1', name: 'Main', buttons }] });
const at = (col, o) => ({ col, row: 0, ...o });

const OBS = panel(
  [
    { id: 'rec', label: 'Record', default: { connector: 'obs', action: 'record.toggle' } },
    { id: 'game', default: { connector: 'obs', action: 'scene', value: 'Gaming' } },
    { id: 'mic', label: 'Mic', default: { connector: 'obs', action: 'input.mute.toggle', params: { input: 'Mic/Aux' } } },
    { id: 'micvol', kind: 'value', default: { connector: 'obs', action: 'input.volume', params: { input: 'Mic/Aux' } } },
    { id: 'start', default: { connector: 'obs', action: 'stream.start' } },
    { id: 'stop', default: { connector: 'obs', action: 'stream.stop' } },
  ],
  [
    at(0, { id: 'b1', type: 'press', action: 'rec', state: { connector: 'obs', key: 'recording' } }),
    at(1, { id: 'b2', type: 'press', action: 'game', label: 'Gaming', state: { connector: 'obs', key: 'scene', is: 'Gaming' } }),
    at(2, { id: 'b3', type: 'toggle', actions: ['start', 'stop'], label: 'Live', alt: { label: 'On air' }, state: { connector: 'obs', key: 'streaming' } }),
    at(3, { id: 'b4', type: 'press', action: 'mic', label: 'Mic {obs.stats.fps} fps' }),
    { id: 'b5', col: 0, row: 1, w: 3, type: 'slider', action: 'micvol' },
  ],
);

test('connector defaults, what buttons follow and what they show survive validation', () => {
  const r = validatePanel(OBS);
  assert.equal(r.ok, true, r.errors.join());
  assert.deepEqual(r.warnings, []);
  assert.deepEqual(r.panel.actions, OBS.actions);
  const got = r.panel.pages[0].buttons;
  OBS.pages[0].buttons.forEach((b, i) => {
    assert.deepEqual(got[i].state, b.state);
    assert.equal(got[i].label, b.label);
  });
});

test('what can\'t be a connector default or a state is dropped with a warning', () => {
  const r = validatePanel(panel(
    [
      { id: 'a', default: { connector: 'OBS!', action: 'x' } },
      { id: 'v', kind: 'value', default: { connector: 'obs', action: 'scene', value: 'Gaming' } },
      { id: 'b', default: 'f13' },
    ],
    [
      at(0, { type: 'press', action: 'a' }),
      { col: 0, row: 1, w: 2, type: 'slider', action: 'v' },
      at(1, { type: 'press', action: 'b', state: { connector: 'obs' } }),
      at(2, { type: 'press', action: 'b', state: { connector: 'obs', key: 'scene', is: { nested: true } } }),
      at(3, { type: 'hold', action: 'b', state: { connector: 'obs', key: 'recording' } }),
    ],
  ));
  assert.equal(r.ok, true);
  assert.equal(r.panel.actions.find((a) => a.id === 'a').default, undefined, 'an invalid connector id');
  assert.equal(r.panel.actions.find((a) => a.id === 'v').default, undefined, 'a slider sets the value itself');
  assert.equal(r.panel.pages[0].buttons[2].state, undefined);
  assert.equal(r.panel.pages[0].buttons[3].state, undefined);
  assert.equal(r.panel.pages[0].buttons[4].state, undefined, 'only press and toggle buttons follow a state');
  assert.equal(r.warnings.length, 4, r.warnings.join('\n'));
});

test('the manifest: connector defaults without params, the connectors it reads, and 0.8.0', () => {
  const r = validatePanel(OBS);
  const { manifest } = buildShard({ panel: r.panel, meta: { name: 'Stream' } });
  assert.equal(manifest.minAppVersion, '0.8.0');
  assert.deepEqual(manifest.permissions, { connectors: ['obs'] });
  const byId = Object.fromEntries(manifest.actions.map((a) => [a.id, a]));
  assert.deepEqual(byId.rec.default, { connector: 'obs', action: 'record.toggle' });
  assert.deepEqual(byId.game.default, { connector: 'obs', action: 'scene', value: 'Gaming' });
  assert.equal(byId.mic.default, undefined, 'its params are picked on each PC');
  assert.equal(byId.micvol.default, undefined);
  assert.equal(byId.micvol.kind, 'value');
  assert.equal(byId.game.label, 'Gaming');
  const checked = validateManifest(manifest, { appVersion: '0.8.0' });
  assert.equal(checked.ok, true, checked.errors.join('\n'));
  assert.equal(validateManifest(manifest, { appVersion: '0.7.2' }).ok, false, 'older apps refuse it');
});

test('a panel that only runs connector actions asks for no state; one without connectors stays as before', () => {
  const runs = validatePanel(panel([{ id: 'rec', default: { connector: 'obs', action: 'record.toggle' } }], [at(0, { type: 'press', action: 'rec' })])).panel;
  const m = buildShard({ panel: runs, meta: { name: 'Rec' } }).manifest;
  assert.equal(m.minAppVersion, '0.8.0');
  assert.equal(m.permissions, undefined);
  const plain = validatePanel(panel([{ id: 'k', default: 'f13' }], [at(0, { type: 'press', action: 'k', label: '{volume}%' })])).panel;
  const m2 = buildShard({ panel: plain, meta: { name: 'Vol' } }).manifest;
  assert.equal(m2.minAppVersion, '0.7.2');
  assert.deepEqual(m2.permissions, { state: ['volume'] });
});

test('connectorsOf lists the connectors whose state is shown; {media.title} is live data, not a connector', () => {
  const p = validatePanel(panel([{ id: 'k', default: 'f13' }], [
    at(0, { type: 'press', action: 'k', label: '{media.title} {hue.lights}' }),
    at(1, { type: 'toggle', actions: ['k', 'k'], alt: { label: '{obs.scene}' } }),
  ])).panel;
  assert.deepEqual(connectorsOf(p), ['hue', 'obs']);
});

test('action names leave out connector tokens and name connector actions without a text', () => {
  const p = validatePanel(panel(
    [{ id: 'a', default: { connector: 'obs', action: 'record.toggle' } }, { id: 'b', default: 'f13' }],
    [at(0, { type: 'press', action: 'a' }), at(1, { type: 'press', action: 'b', label: 'Scene: {obs.scene}' })],
  )).panel;
  const labels = actionLabels(p, { connector: (d) => `OBS Studio: ${d.action}` });
  assert.equal(labels.a, 'OBS Studio: record.toggle');
  assert.equal(labels.b, 'Scene:');
});

/* ---------- On the tablet ---------- */

const context = { window: {}, document: { readyState: 'complete' } };
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'shard-base', 'panel.js'), 'utf8'), context);
const { fillLive, lit } = context.window.LibrePanel;
const live = { volume: { level: 40 }, connectors: { obs: { scene: 'Gaming', recording: true, 'stats.fps': 59.94, scenes: ['A', 'B'], muted: false } } };

test('texts show what a connector publishes: numbers rounded, lists by length, on and off as ● and ○', () => {
  assert.equal(fillLive('{obs.scene} · {obs.stats.fps} fps · {volume}%', live), 'Gaming · 59.9 fps · 40%');
  assert.equal(fillLive('{obs.scenes} {obs.recording} {obs.muted}', live), '2 ● ○');
  assert.equal(fillLive('{obs.nothing} {hue.lights}', live), '— —');
  assert.equal(fillLive('{obs.constructor} {obs.__proto__}', live), '— —', 'only what the connector published');
});

test('a button\'s state: true, equal to its value, or unknown while the connector says nothing', () => {
  assert.equal(lit({ connector: 'obs', key: 'recording' }, live), true);
  assert.equal(lit({ connector: 'obs', key: 'muted' }, live), false);
  assert.equal(lit({ connector: 'obs', key: 'scene', is: 'Gaming' }, live), true);
  assert.equal(lit({ connector: 'obs', key: 'scene', is: 'Chat' }, live), false);
  assert.equal(lit({ connector: 'obs', key: 'scene' }, live), false, 'a text is not "on"');
  assert.equal(lit({ connector: 'obs', key: 'streaming' }, live), null);
  assert.equal(lit({ connector: 'hue', key: 'on' }, live), null);
  assert.equal(lit({ connector: 'obs', key: 'recording' }, null), null);
});
