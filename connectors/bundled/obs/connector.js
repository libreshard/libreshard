// OBS Studio connector, bundled with LibreShard. It talks to OBS 28 or newer through obs-websocket 5
// (in OBS: Tools → WebSocket Server Settings), over the WebSocket LibreShard opens for it
// (Connector.ws). It runs like any other connector: in a hidden page without Node, with only
// window.Connector. Protocol: https://github.com/obsproject/obs-websocket/blob/master/docs/generated/protocol.md
//
// - Connects with the address, port and password from its settings; OBS's challenge is answered
//   with SHA-256 (crypto.subtle). When OBS is closed it tries again, waiting longer each time.
// - Publishes OBS's state (recording, scenes, mutes, stats) and keeps it current from OBS's events;
//   when the connection drops, the state is cleared so no shard shows a stale "recording".
// - Runs the manifest's actions as obs-websocket requests.
(() => {
  'use strict';

  const OP = { hello: 0, identify: 1, identified: 2, event: 5, request: 6, response: 7, batch: 8, batchResponse: 9 };
  const RPC_VERSION = 1;
  const RETRY_MS = [1000, 2000, 5000, 10000, 30000];
  const REQUEST_MS = 4000;
  const STATS_MS = 2000;
  // OBS closed the connection and trying again won't help: the user has to change something first
  const FINAL_CLOSE = {
    4009: 'Wrong password: check it in the settings (OBS: Tools → WebSocket Server Settings)',
    4010: 'This OBS speaks another version of obs-websocket: OBS 28 or newer is needed',
    4011: 'OBS closed this connection (kicked in its WebSocket settings). Restart the connector to connect again',
  };
  // Every state key, cleared when the connection drops
  const KEYS = ['recording', 'record.paused', 'record.time', 'streaming', 'stream.time', 'virtualcam', 'replay', 'scene', 'preview-scene', 'scenes',
    'studio-mode', 'transition', 'transitions', 'sources', 'inputs', 'muted', 'stats.fps', 'stats.cpu', 'stats.render-skipped', 'stats.output-skipped'];

  let ws = null;
  let ready = false; // identified with OBS
  let failures = 0;
  let retryTimer = null;
  let statsTimer = null;
  let inputsTimer = null;
  let seq = 0;
  const waiting = new Map(); // requestId → { resolve, reject, timer }
  // What the connector keeps to answer actions and rebuild lists
  const known = { scenes: [], inputs: [], audio: [], muted: new Set(), studio: false };

  /* ---------- Talking to OBS ---------- */

  class ObsError extends Error {
    constructor(message, code) { super(message); this.code = code; }
  }

  function send(op, d) { if (ws) ws.send(JSON.stringify({ op, d })); }

  // One request: resolves with its responseData, rejects with OBS's comment
  function request(requestType, requestData) {
    if (!ready) return Promise.reject(new ObsError('OBS is not connected'));
    const requestId = String(++seq);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { waiting.delete(requestId); reject(new ObsError(`OBS didn't answer ${requestType}`)); }, REQUEST_MS);
      waiting.set(requestId, { resolve, reject, timer, kind: 'one' });
      send(OP.request, { requestType, requestId, ...(requestData ? { requestData } : {}) });
    });
  }

  // Several requests at once: resolves with one { ok, data, code, comment } per request
  function batch(requests) {
    if (!ready) return Promise.reject(new ObsError('OBS is not connected'));
    if (!requests.length) return Promise.resolve([]);
    const requestId = String(++seq);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { waiting.delete(requestId); reject(new ObsError("OBS didn't answer")); }, REQUEST_MS);
      waiting.set(requestId, { resolve, reject, timer, kind: 'batch' });
      send(OP.batch, { requestId, haltOnFailure: false, requests: requests.map(([requestType, requestData]) => ({ requestType, ...(requestData ? { requestData } : {}) })) });
    });
  }

  function onResponse(d) {
    const w = waiting.get(d.requestId);
    if (!w) return;
    waiting.delete(d.requestId);
    clearTimeout(w.timer);
    if (w.kind === 'batch') {
      w.resolve((d.results || []).map((r) => ({ ok: !!r.requestStatus?.result, data: r.responseData || {}, code: r.requestStatus?.code, comment: r.requestStatus?.comment })));
      return;
    }
    if (d.requestStatus?.result) w.resolve(d.responseData || {});
    else w.reject(new ObsError(d.requestStatus?.comment || `OBS refused ${d.requestType} (code ${d.requestStatus?.code})`, d.requestStatus?.code));
  }

  const toBase64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
  const sha256 = (text) => crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));

  // base64(sha256(base64(sha256(password + salt)) + challenge))
  async function authString(password, { salt, challenge }) {
    const secret = toBase64(await sha256(password + salt));
    return toBase64(await sha256(secret + challenge));
  }

  /* ---------- Connecting ---------- */

  async function connect() {
    retryTimer = null;
    const s = await Connector.settings();
    const host = String(s.host || '127.0.0.1');
    const port = Number(s.port) || 4455;
    const where = `${host.includes(':') ? `[${host}]` : host}:${port}`;
    if (failures === 0) Connector.setStatus('connecting', where);
    const sock = Connector.ws(`ws://${where}`, ['obswebsocket.json']);
    ws = sock;
    noPassword = false;
    sock.on('message', (text) => {
      if (ws !== sock || typeof text !== 'string') return;
      let msg;
      try { msg = JSON.parse(text); } catch { return; }
      if (!msg || typeof msg !== 'object' || !msg.d) return;
      // A request cut short by the connection dropping isn't worth a log line
      onMessage(msg.op, msg.d, s).catch((e) => { if (ready) Connector.error(e); });
    });
    sock.on('close', ({ code }) => {
      if (ws !== sock) return;
      ws = null;
      disconnected(FINAL_CLOSE[code] || null, where);
    });
  }

  let noPassword = false; // OBS asked for a password and none is set

  async function onMessage(op, d, settings) {
    switch (op) {
      case OP.hello: {
        const identify = { rpcVersion: RPC_VERSION };
        if (d.authentication) {
          if (!settings.password) {
            // Keep trying, slowly: the password may be turned off in OBS instead. Setting it here
            // starts the connector again.
            noPassword = true;
            failures = RETRY_MS.length;
            if (ws) ws.close(1000);
            return;
          }
          identify.authentication = await authString(settings.password, d.authentication);
        }
        send(OP.identify, identify);
        return;
      }
      case OP.identified:
        ready = true;
        failures = 0;
        Connector.setStatus('connected', `OBS ${await obsVersion()}`);
        startState();
        return;
      case OP.event: return onEvent(d.eventType, d.eventData || {});
      case OP.response:
      case OP.batchResponse: return onResponse(d);
      default:
    }
  }

  async function obsVersion() {
    try { return (await request('GetVersion')).obsVersion || ''; } catch { return ''; }
  }

  // The connection dropped: fail what was waiting, clear the state and try again (unless OBS said
  // trying again won't help)
  function disconnected(finalReason, where) {
    ready = false;
    clearInterval(statsTimer);
    clearTimeout(inputsTimer);
    statsTimer = inputsTimer = null;
    for (const w of waiting.values()) { clearTimeout(w.timer); w.reject(new ObsError('OBS is not connected')); }
    waiting.clear();
    known.scenes = []; known.inputs = []; known.audio = []; known.muted = new Set(); known.studio = false;
    Connector.setState(Object.fromEntries(KEYS.map((k) => [k, null])));
    if (finalReason) {
      Connector.setStatus('error', finalReason);
      Connector.warn(finalReason);
      return;
    }
    if (noPassword) Connector.setStatus('error', 'OBS asks for a password: set it in the settings');
    else Connector.setStatus('disconnected', `OBS is closed, or its WebSocket server is off (${where})`);
    if (failures === 0) Connector.log(`Not connected to OBS at ${where}`);
    const wait = RETRY_MS[Math.min(failures, RETRY_MS.length - 1)];
    failures++;
    retryTimer = setTimeout(() => { connect().catch((e) => Connector.error(e)); }, wait);
  }

  // Reads everything once connected, then the stats every few seconds. OBS may answer "not ready"
  // while it loads a scene collection: then it tries again shortly.
  function startState() {
    refreshAll().catch((e) => {
      if (!ready) return;
      Connector.warn(`Couldn't read OBS's state: ${e.message}`);
      setTimeout(() => { if (ready) startState(); }, 2000);
    });
    clearInterval(statsTimer);
    statsTimer = setInterval(() => { refreshStats().catch(() => {}); }, STATS_MS);
  }

  /* ---------- State ---------- */

  // OBS lists scenes with index 0 at the bottom; shards get them top first, as OBS shows them
  const sceneNames = (scenes) => [...(scenes || [])].sort((a, b) => b.sceneIndex - a.sceneIndex).map((s) => s.sceneName).filter((n) => typeof n === 'string');
  const timecode = (t) => (typeof t === 'string' ? t.replace(/\.\d+$/, '') : null);
  const round1 = (n) => (typeof n === 'number' && Number.isFinite(n) ? Math.round(n * 10) / 10 : null);

  function publishSources() {
    const sources = [...new Set([...known.scenes, ...known.inputs])].sort((a, b) => a.localeCompare(b));
    Connector.setState({ sources });
  }

  function publishMuted() {
    Connector.setState({ muted: known.audio.filter((n) => known.muted.has(n)) });
  }

  async function refreshAll() {
    const [scenes, studio, transitions, record, stream, vcam, replay] = await batch([
      ['GetSceneList'], ['GetStudioModeEnabled'], ['GetSceneTransitionList'],
      ['GetRecordStatus'], ['GetStreamStatus'], ['GetVirtualCamStatus'], ['GetReplayBufferStatus'],
    ]);
    if (!scenes.ok) throw new ObsError(scenes.comment || `code ${scenes.code}`, scenes.code);
    known.studio = !!studio.data.studioModeEnabled;
    applyScenes(scenes.data);
    Connector.setState({
      'studio-mode': known.studio,
      transition: transitions.data.currentSceneTransitionName ?? null,
      transitions: (transitions.data.transitions || []).map((t) => t.transitionName).filter((n) => typeof n === 'string'),
      recording: !!record.data.outputActive,
      'record.paused': !!record.data.outputPaused,
      'record.time': record.data.outputActive ? timecode(record.data.outputTimecode) : null,
      streaming: !!stream.data.outputActive,
      'stream.time': stream.data.outputActive ? timecode(stream.data.outputTimecode) : null,
      virtualcam: !!vcam.data.outputActive,
      // Off when the replay buffer isn't enabled in OBS's output settings (the request fails)
      replay: replay.ok && !!replay.data.outputActive,
    });
    await refreshInputs();
    await refreshStats();
  }

  function applyScenes(data) {
    known.scenes = sceneNames(data.scenes);
    Connector.setState({
      scenes: known.scenes,
      scene: data.currentProgramSceneName ?? null,
      'preview-scene': known.studio ? data.currentPreviewSceneName ?? null : null,
    });
    publishSources();
  }

  async function refreshScenes() { applyScenes(await request('GetSceneList')); }

  // The inputs, and which of them have audio: GetInputMute only works on those
  async function refreshInputs() {
    const { inputs } = await request('GetInputList');
    known.inputs = (inputs || []).map((i) => i.inputName).filter((n) => typeof n === 'string');
    const mutes = await batch(known.inputs.map((inputName) => ['GetInputMute', { inputName }]));
    known.audio = [];
    known.muted = new Set();
    mutes.forEach((r, i) => {
      if (!r.ok) return;
      known.audio.push(known.inputs[i]);
      if (r.data.inputMuted) known.muted.add(known.inputs[i]);
    });
    known.audio.sort((a, b) => a.localeCompare(b));
    Connector.setState({ inputs: known.audio });
    publishMuted();
    publishSources();
  }

  // Inputs come and go in bursts (a scene collection loading): refresh once they settle
  function refreshInputsSoon() {
    clearTimeout(inputsTimer);
    inputsTimer = setTimeout(() => { inputsTimer = null; refreshInputs().catch(() => {}); }, 300);
  }

  async function refreshStats() {
    const [stats, record, stream] = await batch([['GetStats'], ['GetRecordStatus'], ['GetStreamStatus']]);
    Connector.setState({
      'stats.fps': round1(stats.data.activeFps),
      'stats.cpu': round1(stats.data.cpuUsage),
      'stats.render-skipped': stats.ok ? stats.data.renderSkippedFrames ?? null : null,
      'stats.output-skipped': stats.ok ? stats.data.outputSkippedFrames ?? null : null,
      'record.time': record.data.outputActive ? timecode(record.data.outputTimecode) : null,
      'stream.time': stream.data.outputActive ? timecode(stream.data.outputTimecode) : null,
    });
  }

  function onEvent(type, d) {
    const later = (p) => { p.catch(() => {}); };
    switch (type) {
      case 'RecordStateChanged':
        Connector.setState({
          recording: !!d.outputActive,
          'record.paused': d.outputState === 'OBS_WEBSOCKET_OUTPUT_PAUSED',
          ...(d.outputActive ? {} : { 'record.time': null }),
        });
        return;
      case 'StreamStateChanged':
        Connector.setState({ streaming: !!d.outputActive, ...(d.outputActive ? {} : { 'stream.time': null }) });
        return;
      case 'VirtualcamStateChanged': Connector.setState({ virtualcam: !!d.outputActive }); return;
      case 'ReplayBufferStateChanged': Connector.setState({ replay: !!d.outputActive }); return;
      case 'CurrentProgramSceneChanged': Connector.setState({ scene: d.sceneName ?? null }); return;
      case 'CurrentPreviewSceneChanged': Connector.setState({ 'preview-scene': known.studio ? d.sceneName ?? null : null }); return;
      case 'SceneListChanged':
      case 'SceneNameChanged':
      case 'SceneCreated':
      case 'SceneRemoved':
        later(refreshScenes());
        return;
      case 'StudioModeStateChanged':
        known.studio = !!d.studioModeEnabled;
        Connector.setState({ 'studio-mode': known.studio });
        later(refreshScenes());
        return;
      case 'CurrentSceneTransitionChanged':
        // A new transition may have been added too: there is no event for the list
        later(request('GetSceneTransitionList').then((t) => Connector.setState({
          transition: t.currentSceneTransitionName ?? null,
          transitions: (t.transitions || []).map((x) => x.transitionName).filter((n) => typeof n === 'string'),
        })));
        return;
      case 'InputCreated':
      case 'InputRemoved':
      case 'InputNameChanged':
        refreshInputsSoon();
        return;
      case 'CurrentSceneCollectionChanged': startState(); return;
      case 'InputMuteStateChanged':
        if (d.inputMuted) known.muted.add(d.inputName);
        else known.muted.delete(d.inputName);
        publishMuted();
        return;
      case 'ExitStarted':
        Connector.setStatus('disconnected', 'OBS is closing');
        return;
      default:
    }
  }

  /* ---------- Actions ---------- */

  // Actions that are a single request without data
  const SIMPLE = {
    'record.toggle': 'ToggleRecord', 'record.start': 'StartRecord', 'record.stop': 'StopRecord',
    'record.pause.toggle': 'ToggleRecordPause', 'record.pause': 'PauseRecord', 'record.resume': 'ResumeRecord',
    'stream.toggle': 'ToggleStream', 'stream.start': 'StartStream', 'stream.stop': 'StopStream',
    'virtualcam.toggle': 'ToggleVirtualCam', 'virtualcam.start': 'StartVirtualCam', 'virtualcam.stop': 'StopVirtualCam',
    'replay.toggle': 'ToggleReplayBuffer', 'replay.start': 'StartReplayBuffer', 'replay.stop': 'StopReplayBuffer', 'replay.save': 'SaveReplayBuffer',
    'studio-mode.transition': 'TriggerStudioModeTransition',
  };
  for (const [id, requestType] of Object.entries(SIMPLE)) Connector.onAction(id, () => request(requestType));

  Connector.onAction('scene', ({ value }) => request('SetCurrentProgramScene', { sceneName: value }));
  Connector.onAction('preview-scene', ({ value }) => request('SetCurrentPreviewScene', { sceneName: value }));
  Connector.onAction('transition', ({ value }) => request('SetCurrentSceneTransition', { transitionName: value }));
  Connector.onAction('studio-mode.toggle', async () => {
    const { studioModeEnabled } = await request('GetStudioModeEnabled');
    await request('SetStudioModeEnabled', { studioModeEnabled: !studioModeEnabled });
  });

  // A picture of the program scene, saved where OBS saves recordings
  Connector.onAction('screenshot', async () => {
    const [{ recordDirectory }, { currentProgramSceneName }] = await Promise.all([request('GetRecordDirectory'), request('GetCurrentProgramScene')]);
    if (!recordDirectory || !currentProgramSceneName) throw new ObsError('OBS has no recording folder or no scene');
    const p = (n) => String(n).padStart(2, '0');
    const d = new Date();
    const name = `Screenshot ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}.png`;
    const sep = recordDirectory.includes('\\') && !recordDirectory.includes('/') ? '\\' : '/';
    await request('SaveSourceScreenshot', { sourceName: currentProgramSceneName, imageFormat: 'png', imageFilePath: recordDirectory.replace(/[\\/]+$/, '') + sep + name });
  });

  // A source inside a scene: its item id, or a clear error when it isn't in that scene
  async function sceneItem({ scene, source }) {
    try {
      return (await request('GetSceneItemId', { sceneName: scene, sourceName: source })).sceneItemId;
    } catch (e) {
      if (e.code === 600) throw new ObsError(`"${source}" is not in the scene "${scene}"`, 600);
      throw e;
    }
  }
  async function showSource(params, on) {
    const sceneItemId = await sceneItem(params);
    const enabled = typeof on === 'boolean' ? on : !(await request('GetSceneItemEnabled', { sceneName: params.scene, sceneItemId })).sceneItemEnabled;
    await request('SetSceneItemEnabled', { sceneName: params.scene, sceneItemId, sceneItemEnabled: enabled });
  }
  Connector.onAction('source.toggle', ({ params }) => showSource(params));
  Connector.onAction('source.show', ({ params }) => showSource(params, true));
  Connector.onAction('source.hide', ({ params }) => showSource(params, false));

  Connector.onAction('input.mute.toggle', ({ params }) => request('ToggleInputMute', { inputName: params.input }));
  Connector.onAction('input.mute', ({ params }) => request('SetInputMute', { inputName: params.input, inputMuted: true }));
  Connector.onAction('input.unmute', ({ params }) => request('SetInputMute', { inputName: params.input, inputMuted: false }));
  Connector.onAction('input.volume', ({ value, params }) => request('SetInputVolume', { inputName: params.input, ...volumeOf(value) }));

  // 0–100 like the position of OBS's own volume slider, which is logarithmic (libobs's log fader:
  // -96 dB at the bottom, 0 dB at the top). 0 is silence.
  function volumeOf(percent) {
    const def = Math.min(1, Math.max(0, percent / 100));
    if (def <= 0) return { inputVolumeMul: 0 };
    if (def >= 1) return { inputVolumeDb: 0 };
    const db = -(96 + 6) * Math.pow((96 + 6) / 6, -def) + 6;
    return { inputVolumeDb: Math.max(-100, Math.round(db * 10) / 10) };
  }

  connect().catch((e) => Connector.error(e));
})();
