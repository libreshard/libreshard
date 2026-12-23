// Connector manifests (connectors/manifest.js): what a connector may declare, and what an update adds
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { validateConnector, parseDestination, hostKind, mainFile, diff, LIMITS } = require('../connectors/manifest');

const base = (extra = {}) => ({
  id: 'obs', type: 'connector', name: 'OBS Studio', version: '1.0.0', author: 'LibreShard',
  connect: ['ws://{host}:{port}'],
  settings: [
    { id: 'host', type: 'host', label: 'Address', default: '127.0.0.1' },
    { id: 'port', type: 'number', label: 'Port', default: 4455, min: 1, max: 65535 },
    { id: 'password', type: 'secret', label: 'Password' },
  ],
  state: [
    { id: 'recording', type: 'boolean', label: 'Recording' },
    { id: 'scene', type: 'string', label: 'Scene' },
    { id: 'scenes', type: 'list', label: 'Scenes' },
    { id: 'inputs', type: 'list', label: 'Inputs' },
  ],
  actions: [
    { id: 'record.toggle', label: { en: 'Start/stop recording', es: 'Grabar/parar' } },
    { id: 'scene', label: 'Scene', kind: 'value', options: 'scenes' },
    { id: 'volume', label: 'Volume', kind: 'value', params: [{ id: 'input', label: 'Input', from: 'inputs' }] },
    { id: 'input.mute', label: 'Mute', params: [{ id: 'input', label: 'Input', from: 'inputs' }] },
  ],
  ...extra,
});

test('a full connector manifest is accepted and cleaned up', () => {
  const r = validateConnector(base({ ignored: true }), { appVersion: '0.8.0' });
  assert.deepEqual(r.errors, []);
  const m = r.manifest;
  assert.equal(m.main, 'connector.js', 'main defaults to connector.js');
  assert.equal(m.ignored, undefined);
  assert.deepEqual(m.connect, [{ scheme: 'ws', text: 'ws://{host}:{port}', host: { setting: 'host' }, port: { setting: 'port' }, kind: 'user' }]);
  assert.deepEqual(m.actions[1], { id: 'scene', label: 'Scene', kind: 'value', options: 'scenes' });
  assert.deepEqual(m.actions[2], { id: 'volume', label: 'Volume', kind: 'value', min: 0, max: 100, step: 1, params: [{ id: 'input', label: 'Input', from: 'inputs' }] });
  assert.equal(m.settings.find((s) => s.id === 'password').type, 'secret');
});

test('it must say it is a connector, with a valid id and main file', () => {
  assert.match(validateConnector(base({ type: 'shard' })).errors.join('\n'), /"type" must be "connector"/);
  assert.match(validateConnector(base({ id: 'Bad Id' })).errors.join('\n'), /"id"/);
  for (const main of ['../x.js', '/abs.js', 'x.html', 'a\\b.js']) {
    assert.match(validateConnector(base({ main })).errors.join('\n'), /"main"/, main);
  }
  assert.equal(validateConnector(base({ main: 'src/index.mjs' })).ok, true);
  assert.equal(validateConnector(null).ok, false);
});

test('destinations: literal or from settings, with their kind of place', () => {
  const settings = base().settings;
  assert.deepEqual(parseDestination('http://127.0.0.1:8080/api', settings), { scheme: 'http', text: 'http://127.0.0.1:8080/api', host: { value: '127.0.0.1' }, port: { value: 8080 }, kind: 'local' });
  assert.equal(parseDestination('wss://example.com', settings).port.value, 443, 'default port of the scheme');
  assert.equal(parseDestination('ws://[::1]:4455', settings).host.value, '::1');
  assert.equal(hostKind('localhost'), 'local');
  assert.equal(hostKind('192.168.1.20'), 'lan');
  assert.equal(hostKind('printer.local'), 'lan');
  assert.equal(hostKind('8.8.8.8'), 'internet');
  assert.equal(hostKind('api.example.com'), 'internet');
  for (const bad of ['ftp://127.0.0.1:1', 'tcp://127.0.0.1', 'udp://127.0.0.1:1/path', 'ws://{nope}:1', 'ws://{port}:1', 'ws://{host}:{host}', 'ws://127.0.0.1:70000', 'ws://bad_host:1', 'nonsense', 42]) {
    assert.equal(typeof parseDestination(bad, settings), 'string', String(bad));
  }
  assert.match(validateConnector(base({ connect: new Array(LIMITS.connect + 1).fill('ws://localhost:1') })).errors.join('\n'), /more than/);
});

test('state and actions: declared types, lists for options and params, limits', () => {
  const err = (extra) => validateConnector(base(extra)).errors.join('\n');
  assert.match(err({ state: [{ id: 'x', type: 'object', label: 'X' }] }), /"type" must be one of/);
  assert.match(err({ state: [{ id: 'x', type: 'boolean' }] }), /needs a "label"/);
  assert.match(err({ actions: [{ id: 'a', label: 'A', kind: 'value', options: 'recording' }] }), /must name a "list"/);
  assert.match(err({ actions: [{ id: 'a', label: 'A', min: 1 }] }), /need "kind": "value"/);
  assert.match(err({ actions: [{ id: 'a', label: 'A', kind: 'value', min: 5, max: 1 }] }), /min below max/);
  assert.match(err({ actions: [{ id: 'a', label: 'A', params: [{ id: 'p', label: 'P', from: 'scene' }] }] }), /"from" a "list"/);
  assert.match(err({ actions: [{ id: 'a', label: 'A' }, { id: 'a', label: 'B' }] }), /repeated/);
  const keys = (n) => new Array(n).fill(0).map((_, i) => ({ id: `k${i}`, type: 'number', label: 'K' }));
  assert.deepEqual(validateConnector(base({ state: keys(LIMITS.state), actions: [] })).errors, []);
  assert.match(err({ state: keys(LIMITS.state + 1) }), /more than 250/);
  assert.match(err({ actions: new Array(LIMITS.actions + 1).fill(0).map((_, i) => ({ id: `a${i}`, label: 'A' })) }), /more than/);
  assert.match(validateConnector(base({ minAppVersion: '9.0.0' }), { appVersion: '0.8.0' }).errors.join('\n'), /needs LibreShard 9\.0\.0/);
});

test('a secret setting has no default, and shards can not declare secrets', () => {
  const { validateSchema } = require('../shard-settings');
  assert.match(validateConnector(base({ settings: [{ id: 'k', type: 'secret', label: 'Key', default: 'x' }] })).errors.join('\n'), /default/);
  assert.equal(validateSchema([{ id: 'k', type: 'secret', label: 'Key' }]).errors.length > 0, true);
  assert.equal(validateSchema([{ id: 'h', type: 'host', label: 'Host' }]).errors.length > 0, true);
});

test('the main file must stay inside the connector', () => {
  const root = path.resolve('/tmp/c');
  assert.equal(mainFile(root, { main: 'connector.js' }), path.join(root, 'connector.js'));
  assert.equal(mainFile(root, { main: '../x.js' }), null);
});

test('an update lists the destinations, actions, state and secrets it adds', () => {
  const before = validateConnector(base()).manifest;
  const after = validateConnector(base({
    version: '1.1.0',
    connect: ['ws://{host}:{port}', 'https://api.example.com'],
    settings: [...base().settings, { id: 'token', type: 'secret', label: 'Token' }],
    state: [...base().state, { id: 'fps', type: 'number', label: 'FPS' }],
    actions: [...base().actions, { id: 'screenshot', label: 'Screenshot' }],
  })).manifest;
  assert.deepEqual(diff(before, after), {
    fromVersion: '1.0.0',
    addedConnect: ['https://api.example.com'],
    addedActions: ['screenshot'],
    addedState: ['fps'],
    addedSecrets: ['token'],
    addedFiles: [],
  });
});
