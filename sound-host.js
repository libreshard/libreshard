// Talks to the hidden window that plays sounds (desktop/sound.html): decoding a file to check it and
// get its length, playing a library sound, stopping them all, and the audio outputs to pick from.
//
// The window is opened when first needed and kept (opening it takes a moment, playing must not).
// It caches each sound once decoded; a sound's bytes are sent the first time it plays. If the
// window goes away (a crash), the next request opens a new one.
//
// open({ onMessage, onGone }) is passed in (main.js makes the BrowserWindow) and returns
// { send(msg), close() }, so the tests run with a fake window.
const { nullLog } = require('./log');

function createSoundHost({ open, library, sink = () => '', log = nullLog, timeoutMs = 10000 }) {
  let host = null;
  let seq = 0;
  const pending = new Map();

  function gone() {
    host = null;
    for (const [, p] of pending) { clearTimeout(p.timer); p.resolve({ ok: false, reason: 'failed' }); }
    pending.clear();
  }
  function onMessage(msg) {
    const p = msg && pending.get(msg.req);
    if (!p) return;
    pending.delete(msg.req);
    clearTimeout(p.timer);
    p.resolve(msg);
  }
  function ensure() {
    if (host) return host;
    host = { ...open({ onMessage, onGone: gone }), loaded: new Set() };
    const id = sink();
    if (id) request({ type: 'sink', sinkId: id }).then((r) => { if (!r.ok) log.warn('sound-output-missing', {}); });
    return host;
  }
  // Sends a message that gets an answer; resolves { ok: false, reason: 'failed' } if none comes
  function request(msg) {
    const h = ensure();
    const req = ++seq;
    return new Promise((resolve) => {
      const timer = setTimeout(() => { pending.delete(req); resolve({ ok: false, reason: 'failed' }); }, timeoutMs);
      pending.set(req, { resolve, timer });
      h.send({ ...msg, req });
    });
  }

  return {
    // Plays a library sound: { ok } or { ok: false, reason: 'missing' | 'failed' }
    async play(id) {
      const e = library.get(id);
      if (!e) return { ok: false, reason: 'missing' };
      const h = ensure();
      if (!h.loaded.has(id)) {
        const data = library.read(id);
        const r = await request({ type: 'load', id, data });
        if (!r.ok) return { ok: false, reason: 'failed' };
        if (host === h) h.loaded.add(id);
      }
      const r = await request({ type: 'play', id, volume: e.volume });
      return r.ok ? { ok: true } : { ok: false, reason: r.reason === 'missing' ? 'missing' : 'failed' };
    },
    // Only if the window is open: nothing plays otherwise
    stopAll() { if (host) host.send({ type: 'stop-all' }); },
    // A removed sound leaves the window's cache too
    forget(id) { if (host && host.loaded.delete(id)) host.send({ type: 'forget', id }); },
    // Whether a file decodes, and its length: { ok, duration } (seconds)
    async decode(data) {
      const r = await request({ type: 'decode', data });
      return r.ok && typeof r.duration === 'number' ? { ok: true, duration: r.duration } : { ok: false };
    },
    // The audio outputs: [{ id, label }] (empty if the window can't list them)
    async outputs() {
      const r = await request({ type: 'outputs' });
      return r.ok && Array.isArray(r.outputs) ? r.outputs : [];
    },
    // The output changed in Ajustes: applied now if the window is open, else when it opens
    async setSink(id) {
      if (!host) return { ok: true };
      const r = await request({ type: 'sink', sinkId: id || '' });
      return { ok: !!r.ok };
    },
    close() {
      if (!host) return;
      const h = host;
      gone();
      h.close();
    },
  };
}

module.exports = { createSoundHost };
