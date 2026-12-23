// Live data for shards (permissions.state): the PC's volume, what's playing, CPU, RAM and GPU use and
// the name of the app in front. Each kind comes from a source that answers the same way:
//   { name, read() → value or null, cover() (media only), reset() (optional) }
// A kind is only read while someone watches it, each on its own timer, and watchers hear when its
// value changes. Nothing here acts on the PC: reading goes on while the PC is paused.
const { nullLog, once } = require('../log');

const KINDS = ['volume', 'media', 'system', 'app'];
// How often each kind is read while watched (ms)
const EVERY = { volume: 500, media: 1000, system: 1000, app: 500 };
// A new watcher hears nothing until every kind it wants has a first value, or this long has passed
const FIRST_WAIT_MS = 1000;
const APP_NAME_MAX = 100;

// The app in front, from focus (focus/index.js): its name only, never the window's title. The title
// provider knows nothing else, so it gives null.
function appSource(focus) {
  return {
    name: 'focus',
    async read() {
      const a = await focus.active();
      const name = a && (a.name || (a.exe ? a.exe.replace(/\.exe$/i, '') : ''));
      return name ? { name: String(name).slice(0, APP_NAME_MAX) } : null;
    },
  };
}

// The sources for this system. Each native one is created lazily by its module and fails on its own
// (the kind then reads null), so a missing tool never stops the others.
function defaultSources({ platform = process.platform, focus } = {}) {
  const gpu = platform === 'win32' ? require('./gpu-windows').createWindowsGpu()
    : platform === 'linux' ? require('./gpu-linux').createLinuxGpu() : null;
  const sources = { system: require('./system').createSystem({ gpu }) };
  if (focus) sources.app = appSource(focus);
  if (platform === 'win32') {
    sources.volume = require('./volume-windows').createWindowsVolume();
    sources.media = require('./media-windows').createWindowsMedia();
  } else if (platform === 'linux') {
    sources.volume = require('./volume-linux').createLinuxVolume();
    sources.media = require('./media-linux').createLinuxMedia();
  }
  return sources;
}

// - sources: { kind: source } (defaultSources()); a kind without one always reads null.
// - every, firstWaitMs: shorter in tests.
// - log: read errors, once each (never the values: titles are the user's).
function createLiveData({ sources = {}, every = EVERY, firstWaitMs = FIRST_WAIT_MS, log = nullLog } = {}) {
  const warnOnce = once(log);
  // gen: bumped on each start and stop, so a reading that comes back after a stop is dropped
  const kinds = new Map(KINDS.map((k) => [k, { subs: new Set(), timer: null, has: false, value: null, json: 'null', gen: 0 }]));

  async function poll(kind) {
    const k = kinds.get(kind);
    const gen = k.gen;
    const src = sources[kind];
    let value = null;
    if (src) {
      try { value = (await src.read()) ?? null; } catch (e) {
        warnOnce('live-read-failed', { kind, source: src.name, error: e });
      }
    }
    if (gen !== k.gen || !k.subs.size) return;
    const json = JSON.stringify(value);
    const changed = !k.has || json !== k.json;
    Object.assign(k, { has: true, value, json });
    if (changed) for (const sub of [...k.subs]) sub.changed();
    if (src && gen === k.gen) k.timer = setTimeout(() => poll(kind), every[kind]);
  }

  function start(kind) {
    const k = kinds.get(kind);
    k.gen++;
    try { sources[kind]?.reset?.(); } catch { /* nothing to reset */ }
    poll(kind);
  }

  function stop(kind) {
    const k = kinds.get(kind);
    k.gen++;
    clearTimeout(k.timer);
    Object.assign(k, { timer: null, has: false, value: null, json: 'null' });
  }

  // Starts reading `list` (kinds) and calls cb() when their values change: the first time once all
  // have a value (or firstWaitMs passed), then on each change. Returns the function that stops it.
  function watch(list, cb) {
    const want = [...new Set(list)].filter((kind) => kinds.has(kind));
    const allRead = () => want.every((kind) => kinds.get(kind).has);
    const sub = {
      ready: false,
      gone: false,
      changed() {
        if (sub.gone) return;
        if (!sub.ready) {
          if (!allRead()) return;
          sub.ready = true;
          clearTimeout(sub.timer);
        }
        cb();
      },
    };
    sub.timer = setTimeout(() => { if (!sub.gone && !sub.ready) { sub.ready = true; cb(); } }, firstWaitMs);
    for (const kind of want) {
      const k = kinds.get(kind);
      k.subs.add(sub);
      if (k.subs.size === 1) start(kind);
    }
    // Already read for another watcher: hear it now
    if (want.length && allRead()) queueMicrotask(() => sub.changed());
    return () => {
      if (sub.gone) return;
      sub.gone = true;
      clearTimeout(sub.timer);
      for (const kind of want) {
        const k = kinds.get(kind);
        k.subs.delete(sub);
        if (!k.subs.size) stop(kind);
      }
    };
  }

  // Reads a watched kind again now (a value action just changed it), instead of at its next tick
  function refresh(kind) {
    const k = kinds.get(kind);
    if (!k || !k.subs.size || !sources[kind]) return;
    k.gen++;
    clearTimeout(k.timer);
    k.timer = null;
    poll(kind);
  }

  // The current values of the kinds in `list` that have been read: { kind: value or null }
  const values = (list) => Object.fromEntries(list.filter((kind) => kinds.get(kind)?.has).map((kind) => [kind, kinds.get(kind).value]));

  // The cover of what's playing ({ bytes, type, hash }), while someone watches media
  const cover = () => {
    if (!kinds.get('media').has) return null;
    try { return sources.media?.cover?.() || null; } catch { return null; }
  };

  // Stops every timer (the app is quitting, or a test ends)
  const close = () => {
    for (const kind of KINDS) {
      const k = kinds.get(kind);
      for (const sub of k.subs) { sub.gone = true; clearTimeout(sub.timer); }
      k.subs.clear();
      stop(kind);
    }
  };

  return { watch, values, cover, refresh, close };
}

module.exports = { KINDS, EVERY, createLiveData, defaultSources, appSource };
