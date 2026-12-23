// GPU use on Linux (0.8.2), for live data's system.gpu, where the driver gives it without root:
// - amdgpu: /sys/class/drm/cardN/device/gpu_busy_percent, with its memory in mem_info_vram_total.
// - NVIDIA: `nvidia-smi --query-gpu=utilization.gpu,memory.total`, when it's installed.
// Intel (i915) doesn't give it, so there's no value there. With several GPUs, the one with the most
// memory is shown, picked once per watch.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const DRM = '/sys/class/drm';
const TIMEOUT_MS = 2000;
const NVIDIA = ['--query-gpu=utilization.gpu,memory.total', '--format=csv,noheader,nounits'];

const execRun = (cmd, args) => new Promise((resolve, reject) => {
  execFile(cmd, args, { timeout: TIMEOUT_MS }, (e, out) => (e ? reject(e) : resolve(String(out))));
});

const clamp = (n) => Math.round(Math.max(0, Math.min(100, n)));

// nvidia-smi's lines ("37, 8192") → [{ index, use, memory (MiB) }]
function parseNvidia(out) {
  return String(out).split('\n').map((line) => line.split(',').map((x) => Number(x.trim())))
    .map(([use, memory], index) => ({ index, use, memory }))
    .filter((g) => Number.isFinite(g.use) && Number.isFinite(g.memory));
}

function createLinuxGpu({ run = execRun, readdir = (d) => fs.promises.readdir(d), readFile = (f) => fs.promises.readFile(f, 'utf8'), drm = DRM } = {}) {
  let chosen; // undefined: not picked yet; null: nothing readable; { amd: file } or { nvidia: index }

  const number = async (file) => { try { return Number((await readFile(file)).trim()); } catch { return NaN; } };

  async function nvidia() {
    try { return parseNvidia(await run('nvidia-smi', NVIDIA)); } catch { return []; }
  }

  async function pick() {
    const found = [];
    let cards = [];
    try { cards = (await readdir(drm)).filter((n) => /^card\d+$/.test(n)); } catch { /* no DRM */ }
    for (const card of cards) {
      const dir = path.posix.join(drm, card, 'device');
      const busy = path.posix.join(dir, 'gpu_busy_percent');
      if (!Number.isFinite(await number(busy))) continue;
      const vram = await number(path.posix.join(dir, 'mem_info_vram_total'));
      found.push({ memory: Number.isFinite(vram) ? vram / 2 ** 20 : 0, source: { amd: busy } });
    }
    for (const g of await nvidia()) found.push({ memory: g.memory, source: { nvidia: g.index } });
    if (!found.length) return null;
    return found.reduce((best, g) => (g.memory > best.memory ? g : best)).source;
  }

  return {
    name: 'sysfs',
    // 0–100, or null when no GPU here gives its use
    async read() {
      if (chosen === undefined) chosen = await pick();
      if (!chosen) return null;
      if (chosen.amd) {
        const v = await number(chosen.amd);
        return Number.isFinite(v) ? clamp(v) : null;
      }
      const g = (await nvidia()).find((x) => x.index === chosen.nvidia);
      return g ? clamp(g.use) : null;
    },
    reset() { chosen = undefined; },
  };
}

module.exports = { createLinuxGpu, parseNvidia };
