// The master volume on Linux, with whichever tool the desktop has (checked on 2026-12-20: Ubuntu 24.04
// with GNOME has wpctl and not pactl; XFCE on PulseAudio has pactl and not wpctl). One process per
// reading: ~9 ms with wpctl, ~4 ms with pactl. Both let the volume go past 100 %; readings are capped
// at 100 so shards get the same range everywhere.
const { execFile } = require('child_process');

const TIMEOUT_MS = 1500;

const run = (cmd, args) => new Promise((resolve, reject) => {
  execFile(cmd, args, { timeout: TIMEOUT_MS }, (e, out) => (e ? reject(e) : resolve(String(out))));
});

const level = (n) => Math.max(0, Math.min(100, Math.round(n)));

// "Volume: 0.40 [MUTED]" → { level: 40, muted: true }; null if it doesn't read like that
function parseWpctl(out) {
  const m = /Volume:\s*([0-9.]+)(.*)/.exec(out);
  return m ? { level: level(Number(m[1]) * 100), muted: /\[MUTED\]/.test(m[2]) } : null;
}

// "Volume: front-left: 26214 /  40% / -23.87 dB, …" and "Mute: no" → { level: 40, muted: false }.
// With channels at different levels, the highest one (as the desktop's slider shows it).
function parsePactl(volumeOut, muteOut) {
  const levels = [...String(volumeOut).matchAll(/(\d+)%/g)].map((m) => Number(m[1]));
  if (!levels.length) return null;
  return { level: level(Math.max(...levels)), muted: /Mute:\s*yes/i.test(muteOut) };
}

const TOOLS = {
  wpctl: async () => parseWpctl(await run('wpctl', ['get-volume', '@DEFAULT_AUDIO_SINK@'])),
  pactl: async () => {
    const [v, m] = await Promise.all([run('pactl', ['get-sink-volume', '@DEFAULT_SINK@']), run('pactl', ['get-sink-mute', '@DEFAULT_SINK@'])]);
    return parsePactl(v, m);
  },
};

function createLinuxVolume() {
  let tool = null; // the one that answered; until then each is tried in turn
  return {
    name: 'linux-wpctl-pactl',
    // { level: 0–100, muted }, or null when neither tool can tell
    async read() {
      if (tool) return TOOLS[tool]();
      for (const name of Object.keys(TOOLS)) {
        try {
          const v = await TOOLS[name]();
          if (v) { tool = name; return v; }
        } catch { /* not installed, or no sound server */ }
      }
      return null;
    },
  };
}

module.exports = { createLinuxVolume, parseWpctl, parsePactl };
