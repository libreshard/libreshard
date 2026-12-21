// The OBS connector bundled with LibreShard (connectors/bundled/obs): its manifest, and its script
// run in a VM with a fake window.Connector against a fake OBS that speaks obs-websocket 5
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');
const { validateConnector } = require('../connectors/manifest');
const { ConnectorStore } = require('../connectors/store');
const { cleanStateValue } = require('../connectors/host');

const ROOT = path.join(__dirname, '..', 'connectors', 'bundled', 'obs');
const MANIFEST = validateConnector(JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'))).manifest;
const SCRIPT = fs.readFileSync(path.join(ROOT, 'connector.js'), 'utf8');

const b64sha = (text) => crypto.createHash('sha256').update(text).digest('base64');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(check, what, ms = 3000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return;
    await wait(5);
  }
  assert.fail(`timed out waiting for ${what}`);
}

// A fake OBS: scenes with their items, inputs (some with audio), outputs, and the requests it got
// serverKey: the password OBS's WebSocket server asks for (named apart from the connector's setting)
function fakeObs({ serverKey = null } = {}) {
  const obs = {
    version: '31.0.0',
    serverKey,
    // In OBS's order, top first; obs-websocket numbers them from the bottom
    scenes: [
      { name: 'Game', items: [{ id: 1, source: 'Game capture', enabled: true }, { id: 2, source: 'Mic', enabled: true }] },
      { name: 'Chat', items: [{ id: 1, source: 'Webcam', enabled: false }] },
      { name: 'BRB', items: [] },
    ],
    inputs: [
      { name: 'Mic', audio: true, muted: false },
      { name: 'Desktop audio', audio: true, muted: true },
      { name: 'Game capture', audio: false },
      { name: 'Webcam', audio: false },
    ],
    scene: 'Game', preview: 'Chat', studio: false,
    transition: 'Fade', transitions: ['Cut', 'Fade'],
    recording: false, paused: false, streaming: false, virtualcam: false, replay: false, replayEnabled: true,
    recordDirectory: 'C:\\Users\\me\\Videos',
    requests: [],
    connections: 0,
    sock: null,
    volume: {},
    screenshots: [],
  };

  function handle(type, data = {}) {
    obs.requests.push({ type, data });
    const ok = (d = {}) => ({ ok: true, data: d });
    const no = (code, comment) => ({ ok: false, code, comment });
    const scene = (name) => obs.scenes.find((s) => s.name === name);
    const input = (name) => obs.inputs.find((i) => i.name === name);
    const n = obs.scenes.length;
    switch (type) {
      case 'GetVersion': return ok({ obsVersion: obs.version, rpcVersion: 1 });
      case 'GetSceneList': return ok({
        currentProgramSceneName: obs.scene,
        currentPreviewSceneName: obs.studio ? obs.preview : null,
        // obs-websocket's order: bottom first
        scenes: obs.scenes.map((s, i) => ({ sceneName: s.name, sceneIndex: n - 1 - i })).reverse(),
      });
      case 'GetCurrentProgramScene': return ok({ currentProgramSceneName: obs.scene, sceneName: obs.scene });
      case 'GetStudioModeEnabled': return ok({ studioModeEnabled: obs.studio });
      case 'SetStudioModeEnabled': obs.studio = data.studioModeEnabled; return ok();
      case 'GetSceneTransitionList': return ok({ currentSceneTransitionName: obs.transition, transitions: obs.transitions.map((t) => ({ transitionName: t })) });
      case 'GetRecordStatus': return ok({ outputActive: obs.recording, outputPaused: obs.paused, outputTimecode: obs.recording ? '00:01:05.250' : '00:00:00.000' });
      case 'GetStreamStatus': return ok({ outputActive: obs.streaming, outputTimecode: '00:00:00.000' });
      case 'GetVirtualCamStatus': return ok({ outputActive: obs.virtualcam });
      case 'GetReplayBufferStatus': return obs.replayEnabled ? ok({ outputActive: obs.replay }) : no(604, 'Replay buffer is not available.');
      case 'GetStats': return ok({ activeFps: 60.0000012, cpuUsage: 3.14159, renderSkippedFrames: 2, outputSkippedFrames: 7 });
      case 'GetInputList': return ok({ inputs: obs.inputs.map((i) => ({ inputName: i.name, inputKind: 'x' })) });
      case 'GetInputMute': {
        const i = input(data.inputName);
        if (!i) return no(600, 'No source was found.');
        return i.audio ? ok({ inputMuted: i.muted }) : no(604, 'The specified input does not support audio.');
      }
      case 'ToggleInputMute': case 'SetInputMute': {
        const i = input(data.inputName);
        if (!i || !i.audio) return no(600, 'No source was found.');
        i.muted = type === 'ToggleInputMute' ? !i.muted : data.inputMuted;
        setImmediate(() => obs.event('InputMuteStateChanged', { inputName: i.name, inputMuted: i.muted }));
        return ok(type === 'ToggleInputMute' ? { inputMuted: i.muted } : {});
      }
      case 'SetInputVolume': obs.volume[data.inputName] = data; return ok();
      case 'ToggleRecord':
        obs.recording = !obs.recording;
        setImmediate(() => obs.event('RecordStateChanged', { outputActive: obs.recording, outputState: obs.recording ? 'OBS_WEBSOCKET_OUTPUT_STARTED' : 'OBS_WEBSOCKET_OUTPUT_STOPPED' }));
        return ok({ outputActive: obs.recording });
      case 'PauseRecord': return obs.recording ? ok() : no(501, 'Recording is not active.');
      case 'SetCurrentProgramScene':
        if (!scene(data.sceneName)) return no(600, 'No source was found.');
        obs.scene = data.sceneName;
        setImmediate(() => obs.event('CurrentProgramSceneChanged', { sceneName: obs.scene }));
        return ok();
      case 'GetSceneItemId': {
        const item = scene(data.sceneName)?.items.find((x) => x.source === data.sourceName);
        return item ? ok({ sceneItemId: item.id }) : no(600, 'No scene items were found in the specified scene by that name or offset.');
      }
      case 'GetSceneItemEnabled': return ok({ sceneItemEnabled: scene(data.sceneName).items.find((x) => x.id === data.sceneItemId).enabled });
      case 'SetSceneItemEnabled': scene(data.sceneName).items.find((x) => x.id === data.sceneItemId).enabled = data.sceneItemEnabled; return ok();
      case 'GetRecordDirectory': return ok({ recordDirectory: obs.recordDirectory });
      case 'SaveSourceScreenshot': obs.screenshots.push(data); return ok();
      default: return no(204, `Your request type is not valid. (${type})`);
    }
  }

  // What Connector.ws returns: a socket to this fake OBS
  obs.connect = (url, protocols) => {
    obs.connections++;
    obs.url = url;
    obs.protocols = JSON.parse(JSON.stringify(protocols));
    const listeners = {};
    let open = true;
    const emit = (event, arg) => { for (const cb of listeners[event] || []) cb(arg); };
    const reply = (op, d) => setImmediate(() => { if (open) emit('message', JSON.stringify({ op, d })); });
    const salt = 'salt' + obs.connections;
    const challenge = 'challenge' + obs.connections;
    const sock = {
      on: (event, cb) => { (listeners[event] = listeners[event] || []).push(cb); },
      send: (text) => {
        const { op, d } = JSON.parse(text);
        if (op === 1) {
          if (obs.serverKey && d.authentication !== b64sha(b64sha(obs.serverKey + salt) + challenge)) return sock.drop(4009);
          return reply(2, { negotiatedRpcVersion: 1 });
        }
        if (op === 6) {
          const r = handle(d.requestType, d.requestData);
          return reply(7, { requestType: d.requestType, requestId: d.requestId, requestStatus: { result: r.ok, code: r.ok ? 100 : r.code, ...(r.comment ? { comment: r.comment } : {}) }, ...(r.ok ? { responseData: r.data } : {}) });
        }
        if (op === 8) {
          const results = d.requests.map((q) => {
            const r = handle(q.requestType, q.requestData);
            return { requestType: q.requestType, requestStatus: { result: r.ok, code: r.ok ? 100 : r.code, comment: r.comment }, ...(r.ok ? { responseData: r.data } : {}) };
          });
          return reply(9, { requestId: d.requestId, results });
        }
      },
      close: (code) => sock.drop(code || 1000),
      // The connection ends; `code` as OBS (or the network) gives it
      drop: (code = 1006) => {
        if (!open) return;
        open = false;
        if (obs.sock === sock) obs.sock = null;
        setImmediate(() => emit('close', { code, reason: '' }));
      },
      readyState: () => (open ? 1 : 3),
      push: (msg) => { if (open) emit('message', JSON.stringify(msg)); },
    };
    obs.sock = sock;
    setImmediate(() => {
      emit('open', { protocol: 'obswebsocket.json' });
      reply(0, { obsWebSocketVersion: '5.5.0', rpcVersion: 1, ...(obs.serverKey ? { authentication: { salt, challenge } } : {}) });
    });
    return sock;
  };
  // An event, as OBS pushes it to the connected client
  obs.event = (eventType, eventData) => { if (obs.sock) obs.sock.push({ op: 5, d: { eventType, eventIntent: 1, eventData } }); };
  return obs;
}

// Runs connector.js like the hidden page would, with a fake window.Connector. Every state key it
// publishes is checked against the manifest, like the host does.
function runConnector(obs, settings = {}) {
  // stopped: the test is over, and no timer of the connector runs again. problems: state that
  // doesn't fit the manifest (an assertion here would only reach the connector's own catch).
  const c = { state: {}, statuses: [], logs: [], problems: [], handlers: new Map(), stopped: false };
  const Connector = {
    settings: async () => ({ host: '127.0.0.1', port: 4455, password: '', ...settings }),
    onAction: (id, fn) => c.handlers.set(id, fn),
    setState: (values) => {
      for (const [k, v] of Object.entries(values)) {
        const item = MANIFEST.state.find((s) => s.id === k);
        if (!item || cleanStateValue(item.type, v) === undefined) { c.problems.push(`${k}: ${JSON.stringify(v)}`); continue; }
        if (v === null) delete c.state[k];
        else c.state[k] = JSON.parse(JSON.stringify(v)); // a copy from the main realm, as IPC gives the host
      }
    },
    setStatus: (status, message) => c.statuses.push({ status, message }),
    ws: (url, protocols) => obs.connect(url, protocols),
    log: (...a) => c.logs.push(['info', a.join(' ')]),
    warn: (...a) => c.logs.push(['warn', a.join(' ')]),
    error: (...a) => c.logs.push(['error', a.join(' ')]),
  };
  const timers = new Set();
  const intervals = new Set();
  const context = vm.createContext({
    Connector, crypto: globalThis.crypto, TextEncoder, btoa, atob, console,
    setTimeout: (fn, ms) => {
      if (c.stopped) return null;
      const t = setTimeout(() => { timers.delete(t); if (!c.stopped) fn(); }, ms);
      timers.add(t);
      return t;
    },
    clearTimeout: (t) => { timers.delete(t); clearTimeout(t); },
    setInterval: (fn, ms) => {
      if (c.stopped) return null;
      const t = setInterval(() => { if (!c.stopped) fn(); }, ms);
      intervals.add(t);
      return t;
    },
    clearInterval: (t) => { intervals.delete(t); clearInterval(t); },
  });
  vm.runInContext(SCRIPT, context, { filename: 'connector.js' });
  c.act = (id, { value, params = {} } = {}) => c.handlers.get(id)({ value, params });
  c.status = () => c.statuses[c.statuses.length - 1] || {};
  c.stop = () => {
    c.stopped = true;
    for (const t of timers) clearTimeout(t);
    for (const t of intervals) clearInterval(t);
    if (obs.sock) obs.sock.drop(1000);
    assert.deepEqual(c.problems, [], 'every state value fits the manifest');
  };
  return c;
}

const connected = (c) => until(() => c.status().status === 'connected' && c.state.inputs, 'connected');

test('the bundled manifest is valid and loads as a bundled connector', () => {
  const { ok, errors } = validateConnector(JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8')), { appVersion: '0.7.2' });
  assert.deepEqual(errors, []);
  assert.ok(ok);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'libreshard-obs-'));
  try {
    const store = new ConnectorStore({ dir: path.join(dir, 'user'), bundledDir: path.dirname(ROOT), stateFile: path.join(dir, 's.json'), dataDir: path.join(dir, 'd'), appVersion: '0.7.2' });
    store.load();
    assert.deepEqual(store.rejected, []);
    const e = store.get('obs');
    assert.equal(e.bundled, true);
    assert.equal(e.enabled, false, 'off until the user turns it on');
    assert.deepEqual(store.settingsOf('obs').values, { host: '127.0.0.1', port: 4455 });
    // Every action with params takes them from a list the connector publishes
    for (const a of MANIFEST.actions) for (const p of a.params || []) assert.ok(MANIFEST.state.some((s) => s.id === p.from && s.type === 'list'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('connects with the password and publishes OBS state', async () => {
  const obs = fakeObs({ serverKey: 'hunter2' });
  const c = runConnector(obs, { password: 'hunter2' });
  try {
    await connected(c);
    assert.equal(obs.url, 'ws://127.0.0.1:4455');
    assert.deepEqual(obs.protocols, ['obswebsocket.json']);
    assert.deepEqual(c.statuses.map((s) => s.status), ['connecting', 'connected']);
    assert.equal(c.status().message, 'OBS 31.0.0');
    await until(() => c.state['stats.fps'] !== undefined, 'stats');
    assert.deepEqual(c.state, {
      scenes: ['Game', 'Chat', 'BRB'], // as OBS shows them, top first
      scene: 'Game',
      sources: ['BRB', 'Chat', 'Desktop audio', 'Game', 'Game capture', 'Mic', 'Webcam'],
      'studio-mode': false,
      transition: 'Fade',
      transitions: ['Cut', 'Fade'],
      recording: false,
      'record.paused': false,
      streaming: false,
      virtualcam: false,
      replay: false,
      inputs: ['Desktop audio', 'Mic'], // only the inputs with audio
      muted: ['Desktop audio'],
      'stats.fps': 60,
      'stats.cpu': 3.1,
      'stats.render-skipped': 2,
      'stats.output-skipped': 7,
    });
  } finally {
    c.stop();
  }
});

test('a wrong password stops trying; a missing one says so', async () => {
  const obs = fakeObs({ serverKey: 'hunter2' });
  const c = runConnector(obs, { password: 'nope' });
  try {
    await until(() => c.status().status === 'error', 'error');
    assert.match(c.status().message, /Wrong password/);
    await wait(1200);
    assert.equal(obs.connections, 1, 'no new attempt');
  } finally {
    c.stop();
  }
  const obs2 = fakeObs({ serverKey: 'hunter2' });
  const c2 = runConnector(obs2);
  try {
    await until(() => c2.status().status === 'error', 'error');
    assert.match(c2.status().message, /asks for a password/);
  } finally {
    c2.stop();
  }
});

test('actions become obs-websocket requests, and events update the state', async () => {
  const obs = fakeObs();
  const c = runConnector(obs);
  try {
    await connected(c);

    await c.act('record.toggle');
    assert.equal(obs.requests.at(-1).type, 'ToggleRecord');
    await until(() => c.state.recording === true, 'recording');
    obs.event('RecordStateChanged', { outputActive: true, outputState: 'OBS_WEBSOCKET_OUTPUT_PAUSED' });
    assert.equal(c.state['record.paused'], true);
    await until(() => c.state['record.time'] === '00:01:05', 'record time');

    await c.act('scene', { value: 'Chat' });
    assert.deepEqual(obs.requests.at(-1), { type: 'SetCurrentProgramScene', data: { sceneName: 'Chat' } });
    await until(() => c.state.scene === 'Chat', 'scene');

    await c.act('input.mute.toggle', { params: { input: 'Mic' } });
    await until(() => c.state.muted.includes('Mic'), 'mic muted');
    await c.act('input.unmute', { params: { input: 'Desktop audio' } });
    await until(() => !c.state.muted.includes('Desktop audio'), 'desktop unmuted');
    assert.deepEqual(c.state.muted, ['Mic']);

    await c.act('source.toggle', { params: { scene: 'Chat', source: 'Webcam' } });
    assert.equal(obs.scenes[1].items[0].enabled, true);
    await c.act('source.hide', { params: { scene: 'Game', source: 'Mic' } });
    assert.equal(obs.scenes[0].items[1].enabled, false);
    await assert.rejects(c.act('source.show', { params: { scene: 'BRB', source: 'Webcam' } }), /"Webcam" is not in the scene "BRB"/);

    await c.act('input.volume', { value: 0, params: { input: 'Mic' } });
    assert.deepEqual(obs.volume.Mic, { inputName: 'Mic', inputVolumeMul: 0 });
    await c.act('input.volume', { value: 100, params: { input: 'Mic' } });
    assert.deepEqual(obs.volume.Mic, { inputName: 'Mic', inputVolumeDb: 0 });
    await c.act('input.volume', { value: 50, params: { input: 'Mic' } });
    assert.equal(obs.volume.Mic.inputVolumeDb, -18.7); // the middle of OBS's own slider

    await c.act('screenshot');
    assert.equal(obs.screenshots.length, 1);
    assert.equal(obs.screenshots[0].sourceName, 'Chat');
    assert.match(obs.screenshots[0].imageFilePath, /^C:\\Users\\me\\Videos\\Screenshot \d{4}-\d\d-\d\d \d\d-\d\d-\d\d\.png$/);

    await c.act('studio-mode.toggle');
    assert.equal(obs.studio, true);

    // OBS's refusal reaches the tablet as the action's error
    obs.recording = false;
    await assert.rejects(c.act('record.pause'), /Recording is not active/);

    // A new source shows up in the lists
    obs.inputs.push({ name: 'Music', audio: true, muted: false });
    obs.event('InputCreated', { inputName: 'Music' });
    await until(() => c.state.inputs.includes('Music') && c.state.sources.includes('Music'), 'new input');
    obs.scenes.push({ name: 'Outro', items: [] });
    obs.event('SceneListChanged', { scenes: [] });
    await until(() => c.state.scenes.at(-1) === 'Outro', 'new scene');
  } finally {
    c.stop();
  }
});

test('when OBS closes, the state clears, actions fail and it connects again', async () => {
  const obs = fakeObs();
  const c = runConnector(obs);
  try {
    await connected(c);
    obs.sock.drop(1006);
    await until(() => c.status().status === 'disconnected', 'disconnected');
    assert.deepEqual(c.state, {});
    assert.match(c.status().message, /OBS is closed/);
    await assert.rejects(c.act('record.toggle'), /OBS is not connected/);
    // The first retry comes after a second
    await until(() => obs.connections === 2 && c.status().status === 'connected', 'reconnected', 3000);
    await until(() => c.state.scenes, 'state again');
    assert.equal(c.state.scene, 'Game');
  } finally {
    c.stop();
  }
});
