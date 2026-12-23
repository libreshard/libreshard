// Audio on Linux (0.8.2): per-app volume, the default output and the microphone's mute, with the
// tool the desktop has (checked in the spike, plan §9, 2026-12-22):
// - pactl (PulseAudio, or PipeWire with pipewire-pulse): `pactl -f json` lists the streams with
//   their program (~5 ms); each change is one call (~4 ms).
// - wpctl (PipeWire alone, as on Ubuntu 24.04 with GNOME): `pw-dump` lists everything as JSON;
//   wpctl changes it (~11 ms). Its volumes are cubic: wpctl's 0.35 is 0.35³ in pw-dump.
// Outputs are named by their node (sink) name, which stays the same across restarts. Streams with no
// fixed target follow the default output when it changes. Both servers remember a program's volume.
const path = require('path');
const { execFile } = require('child_process');

const TIMEOUT_MS = 2000;
const NAME_MAX = 100;

const execRun = (cmd, args) => new Promise((resolve, reject) => {
  execFile(cmd, args, { timeout: TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 }, (e, out) => (e ? reject(e) : resolve(String(out))));
});

const clampLevel = (n) => Math.max(0, Math.min(100, Math.round(n)));
const text = (v) => (typeof v === 'string' ? v.slice(0, NAME_MAX) : '');
// The program of a stream: its binary, else the name it gave itself
const programOf = (props) => text(props['application.process.binary']) || text(props['application.name']);

// pactl -f json list sink-inputs → [{ index, exe, name, level }]. Each channel's "value_percent" is
// "35%"; the highest one counts, as the desktop's slider shows it.
function parsePactlInputs(json) {
  const list = JSON.parse(json);
  if (!Array.isArray(list)) return [];
  return list.flatMap((x) => {
    const props = (x && x.properties) || {};
    const exe = programOf(props);
    if (!exe || !Number.isInteger(x.index)) return [];
    const levels = Object.values(x.volume || {}).map((ch) => parseInt(ch && ch.value_percent, 10)).filter(Number.isFinite);
    return [{ index: x.index, exe, name: text(props['application.name']) || exe, level: levels.length ? clampLevel(Math.max(...levels)) : null }];
  });
}

// pactl -f json list sinks → [{ id: name, name: description }]
function parsePactlSinks(json) {
  const list = JSON.parse(json);
  if (!Array.isArray(list)) return [];
  return list.filter((x) => x && typeof x.name === 'string').map((x) => ({ id: x.name, name: text(x.description) || text(x.name) }));
}

// pw-dump → { streams: [{ id, exe, name, level }], sinks: [{ id: node name, node: id, name }],
// defaultSink: node name or null }
// When something changes while it dumps, pw-dump prints more arrays after the first one, with the
// objects that changed: they're merged by id, the last one winning, and "info": null means gone.
function pwObjects(json) {
  const byId = new Map();
  for (const part of String(json).split(/^\]\s*\n(?=\[)/m)) {
    const list = JSON.parse(part.trimEnd().endsWith(']') ? part : part + ']');
    if (!Array.isArray(list)) continue;
    for (const o of list) {
      if (!o || typeof o !== 'object') continue;
      const prev = byId.get(o.id);
      if (o.info === null && prev) byId.delete(o.id);
      else byId.set(o.id, prev && o.type === undefined ? { ...prev, ...o } : o);
    }
  }
  return [...byId.values()];
}

function parsePwDump(json) {
  const all = pwObjects(json);
  const clients = new Map(all.filter((o) => o && o.type === 'PipeWire:Interface:Client').map((o) => [o.id, (o.info && o.info.props) || {}]));
  const streams = [];
  const sinks = [];
  let defaultSink = null;
  for (const o of all) {
    if (!o) continue;
    // Metadata has no "info"; default.audio.sink is the output in use (default.configured.audio.sink,
    // the one the user picked, may be gone)
    if (o.type === 'PipeWire:Interface:Metadata' && o.props && o.props['metadata.name'] === 'default') {
      const entry = (o.metadata || []).find((m) => m && m.key === 'default.audio.sink');
      if (entry && entry.value && typeof entry.value.name === 'string') defaultSink = entry.value.name;
      continue;
    }
    if (o.type !== 'PipeWire:Interface:Node' || !o.info) continue;
    const props = o.info.props || {};
    if (props['media.class'] === 'Audio/Sink') {
      sinks.push({ id: text(props['node.name']), node: o.id, name: text(props['node.description']) || text(props['node.name']) });
    } else if (props['media.class'] === 'Stream/Output/Audio') {
      const client = clients.get(props['client.id']) || {};
      const exe = programOf(client) || programOf(props);
      if (!exe) continue;
      const p = ((o.info.params && o.info.params.Props) || []).find((x) => x && Array.isArray(x.channelVolumes));
      const level = p && p.channelVolumes.length ? clampLevel(Math.cbrt(Math.max(...p.channelVolumes)) * 100) : null;
      streams.push({ id: o.id, exe, name: text(client['application.name']) || text(props['application.name']) || exe, level });
    }
  }
  return { streams, sinks: sinks.filter((s) => s.id), defaultSink };
}

// - run(cmd, args) → its output (tests pass their own)
// - self: program names to leave out (LibreShard's own sounds have their own setting)
function createLinuxAudio({ run = execRun, self = [path.basename(process.execPath)] } = {}) {
  const selfSet = new Set(self.map((x) => x.toLowerCase()));
  const mine = (s) => !selfSet.has(s.exe.toLowerCase());
  const muted = (out) => /\[MUTED\]|Mute:\s*yes/i.test(out);

  const TOOLS = {
    pactl: {
      streams: async () => parsePactlInputs(await run('pactl', ['-f', 'json', 'list', 'sink-inputs'])).filter(mine),
      async snapshot() {
        const [streams, output, mic] = await Promise.all([
          this.streams(),
          run('pactl', ['get-default-sink']).then((s) => s.trim() || null),
          run('pactl', ['get-source-mute', '@DEFAULT_SOURCE@']).then((s) => ({ muted: muted(s) })).catch(() => null),
        ]);
        return { streams, output, mic };
      },
      setStream: (s, level) => run('pactl', ['set-sink-input-volume', String(s.index), clampLevel(level) + '%']),
      async outputs() {
        const [sinks, def] = await Promise.all([run('pactl', ['-f', 'json', 'list', 'sinks']).then(parsePactlSinks), run('pactl', ['get-default-sink'])]);
        return sinks.map((s) => ({ ...s, default: s.id === def.trim() }));
      },
      setOutput: (s) => run('pactl', ['set-default-sink', s.id]),
      async toggleMic() {
        await run('pactl', ['set-source-mute', '@DEFAULT_SOURCE@', 'toggle']);
        return muted(await run('pactl', ['get-source-mute', '@DEFAULT_SOURCE@']));
      },
    },
    wpctl: {
      dump: async () => parsePwDump(await run('pw-dump', [])),
      streams: async function streams() { return (await this.dump()).streams.filter(mine); },
      async snapshot() {
        const [dump, mic] = await Promise.all([
          this.dump(),
          run('wpctl', ['get-volume', '@DEFAULT_AUDIO_SOURCE@']).then((s) => ({ muted: muted(s) })).catch(() => null),
        ]);
        return { streams: dump.streams.filter(mine), output: dump.defaultSink, mic };
      },
      setStream: (s, level) => run('wpctl', ['set-volume', '-l', '1.0', String(s.id), (clampLevel(level) / 100).toFixed(2)]),
      async outputs() {
        const d = await this.dump();
        return d.sinks.map(({ id, name }) => ({ id, name, default: id === d.defaultSink }));
      },
      // wpctl takes the node's id, which changes across restarts: looked up by name each time
      setOutput: async function setOutput(s) {
        const sink = (await this.dump()).sinks.find((x) => x.id === s.id);
        if (sink) await run('wpctl', ['set-default', String(sink.node)]);
      },
      async toggleMic() {
        await run('wpctl', ['set-mute', '@DEFAULT_AUDIO_SOURCE@', 'toggle']);
        return muted(await run('wpctl', ['get-volume', '@DEFAULT_AUDIO_SOURCE@']));
      },
    },
  };

  let tool = null; // the one that answered; until then each is tried in turn
  async function pick() {
    if (tool) return TOOLS[tool];
    for (const name of Object.keys(TOOLS)) {
      try { await TOOLS[name].streams(); tool = name; return TOOLS[name]; } catch { /* not installed, or no sound server */ }
    }
    return null;
  }

  return {
    name: 'linux-pactl-wpctl',
    // { apps: { program (lowercased): level 0–100 }, output: sink name or null, mic: { muted } or null },
    // or null when neither tool answers
    async snapshot() {
      const t = await pick();
      if (!t) return null;
      const s = await t.snapshot();
      const apps = {};
      for (const x of s.streams) if (x.level !== null) apps[x.exe.toLowerCase()] = Math.max(apps[x.exe.toLowerCase()] ?? 0, x.level);
      return { apps, output: s.output, mic: s.mic };
    },
    // The programs with sound now: [{ exe, name }] by name
    async apps() {
      const t = await pick();
      if (!t) return [];
      const by = new Map();
      for (const s of await t.streams()) if (!by.has(s.exe.toLowerCase())) by.set(s.exe.toLowerCase(), { exe: s.exe, name: s.name });
      return [...by.values()].sort((a, b) => a.name.localeCompare(b.name));
    },
    async setAppVolume(exe, level) {
      const t = await pick();
      if (!t) return { ok: false, reason: 'unavailable' };
      const mineNow = (await t.streams()).filter((s) => s.exe.toLowerCase() === String(exe).toLowerCase());
      if (!mineNow.length) return { ok: false, reason: 'not-playing' };
      try { for (const s of mineNow) await t.setStream(s, level); } catch { return { ok: false, reason: 'failed' }; }
      return { ok: true };
    },
    async outputs() {
      const t = await pick();
      return t ? t.outputs() : [];
    },
    async setOutput(id) {
      const t = await pick();
      if (!t) return { ok: false, reason: 'unavailable' };
      const out = (await t.outputs()).find((x) => x.id === id);
      if (!out) return { ok: false, reason: 'no-device' };
      try { await t.setOutput(out); } catch { return { ok: false, reason: 'failed' }; }
      return { ok: true };
    },
    async toggleMic() {
      const t = await pick();
      if (!t) return { ok: false, reason: 'unavailable' };
      try { return { ok: true, muted: await t.toggleMic() }; } catch { return { ok: false, reason: 'no-device' }; }
    },
  };
}

module.exports = { createLinuxAudio, parsePactlInputs, parsePactlSinks, parsePwDump };
