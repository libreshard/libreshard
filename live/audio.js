// The PC's audio targets (0.8.2) and the state of the actions bound to them.
// - createAudio(): this system's module (audio-windows.js or audio-linux.js), each answering
//   { snapshot(), apps(), setAppVolume(exe, level), outputs(), setOutput(id), toggleMic() }, or null.
// - createActionStates({ audio }): what the tablet gets for an action bound to one of these targets,
//   read from audio.snapshot() only while some open shard has one: mic-mute is on while the
//   microphone is muted, audio-output while its device is the default output, and app-volume has
//   the program's volume on the action's range (null while it plays nothing). Discord's buttons
//   (live/discord.js) come from its own notices: discord-mute is on while muted or deafened (Discord
//   then reports mute: false), discord-deafen while deafened.
const { nullLog, once } = require('../log');

const EVERY_MS = 500;

function createAudio({ platform = process.platform } = {}) {
  if (platform === 'win32') return require('./audio-windows').createWindowsAudio();
  if (platform === 'linux') return require('./audio-linux').createLinuxAudio();
  return null;
}

// A 0–100 level on a value action's range, on one of its steps
function onRange(action, level) {
  const min = action.min ?? 0;
  const max = action.max ?? 100;
  const step = action.step ?? 1;
  const steps = Math.round(((level / 100) * (max - min)) / step);
  return Math.min(max, Number((min + steps * step).toPrecision(12)));
}

// The state of one resolved action ({ kind, min, max, step, binding }) from a snapshot and Discord's
// voice ({ mute, deaf } or null): { on }, { value }, or undefined for an action without one. null
// values: not known (no microphone, Discord not connected…).
function stateOf(action, snap, voice = null) {
  const b = action && action.binding;
  if (!b || !b.builtin) return undefined;
  if (b.builtin === 'discord-mute') return { on: voice ? voice.mute || voice.deaf : null };
  if (b.builtin === 'discord-deafen') return { on: voice ? voice.deaf : null };
  if (b.builtin === 'mic-mute') return { on: snap && snap.mic ? snap.mic.muted === true : null };
  if (b.builtin === 'audio-output') return { on: snap ? snap.output === b.device.id : null };
  if (b.builtin === 'app-volume') {
    const level = snap && snap.apps ? snap.apps[b.app.exe.toLowerCase()] : undefined;
    return { value: typeof level === 'number' ? onRange(action, level) : null };
  }
  return undefined;
}

// - audio: createAudio()'s module, or null (every state then reads null)
// - discord: live/discord.js createDiscord(), or null: { voice(), onChange(cb) → stop }
// - every: how often it's read while watched (ms)
function createActionStates({ audio, discord = null, every = EVERY_MS, log = nullLog } = {}) {
  const warnOnce = once(log);
  const subs = new Set();
  // Discord tells when its voice changes: watchers hear it at once, without polling
  let lastVoice = JSON.stringify(discord ? discord.voice() : null);
  const stopDiscord = discord ? discord.onChange(() => {
    const v = JSON.stringify(discord.voice());
    if (v === lastVoice) return;
    lastVoice = v;
    if (read) for (const cb of [...subs]) cb();
  }) : null;
  let snap = null;
  let read = false; // a first snapshot came (or failed)
  let timer = null;
  let gen = 0;

  async function poll() {
    const g = gen;
    let next = null;
    if (audio) {
      try { next = (await audio.snapshot()) || null; } catch (e) { warnOnce('audio-read-failed', { source: audio.name, error: e }); }
    }
    if (g !== gen || !subs.size) return;
    const changed = !read || JSON.stringify(next) !== JSON.stringify(snap);
    snap = next;
    read = true;
    if (changed) for (const cb of [...subs]) cb();
    if (audio && g === gen) timer = setTimeout(poll, every);
  }

  function stop() {
    gen++;
    clearTimeout(timer);
    timer = null;
    snap = null;
    read = false;
  }

  return {
    // Calls cb() once read and on each change; returns the function that stops it
    watch(cb) {
      subs.add(cb);
      if (subs.size === 1) { gen++; poll(); } else if (read) queueMicrotask(() => { if (subs.has(cb)) cb(); });
      return () => {
        if (!subs.delete(cb)) return;
        if (!subs.size) stop();
      };
    },
    ready: () => read,
    // { actionId: state } for the actions (resolved) that have one
    of(actions) {
      const out = {};
      for (const a of actions) {
        const st = stateOf(a, snap, discord ? discord.voice() : null);
        if (st !== undefined) out[a.id] = st;
      }
      return out;
    },
    // Reads again now (an action just changed something), instead of at the next tick
    refresh() {
      if (!subs.size || !audio) return;
      gen++;
      clearTimeout(timer);
      timer = null;
      poll();
    },
    close() { subs.clear(); stop(); if (stopDiscord) stopDiscord(); },
  };
}

module.exports = { createAudio, createActionStates, stateOf, onRange, EVERY_MS };
