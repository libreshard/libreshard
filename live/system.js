// CPU and RAM use, from Node's os module (no tool, every system). CPU use is the share of time the
// processors weren't idle since the previous reading; the first reading takes a short sample.
// GPU use (0.8.2) comes from a source of its own (gpu-windows.js, gpu-linux.js) and is left out
// where the PC can't tell; a GPU source that fails is not asked again, and never costs CPU and RAM.
const os = require('os');

const SAMPLE_MS = 200;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function times(cpus) {
  let idle = 0;
  let total = 0;
  for (const c of cpus) {
    for (const [k, v] of Object.entries(c.times)) { total += v; if (k === 'idle') idle += v; }
  }
  return { idle, total };
}

// Percent of the time not idle between two snapshots (0–100), or null if no time passed
function cpuUse(before, after) {
  const total = after.total - before.total;
  if (total <= 0) return null;
  return Math.max(0, Math.min(100, Math.round(100 * (1 - (after.idle - before.idle) / total))));
}

function createSystem({ cpus = () => os.cpus(), totalmem = () => os.totalmem(), freemem = () => os.freemem(), sampleMs = SAMPLE_MS, gpu = null } = {}) {
  let last = null;
  let gpuBroken = false;
  async function askGpu(method) {
    if (!gpu || gpuBroken || !gpu[method]) return null;
    try { return await gpu[method](); } catch { gpuBroken = true; return null; }
  }
  return {
    name: 'os',
    // { cpu: 0–100, ram: 0–100, gpu?: 0–100 } (percent in use)
    async read() {
      if (!last) { last = times(cpus()); await askGpu('sample'); await sleep(sampleMs); }
      const now = times(cpus());
      const cpu = cpuUse(last, now);
      last = now;
      const total = totalmem();
      const out = { cpu: cpu ?? 0, ram: total > 0 ? Math.round(100 * (1 - freemem() / total)) : 0 };
      const g = await askGpu('read');
      if (typeof g === 'number' && Number.isFinite(g)) out.gpu = g;
      return out;
    },
    // A new watcher starts from a fresh sample, not from one taken long ago
    reset() { last = null; try { gpu?.reset?.(); } catch { /* nothing to reset */ } },
  };
}

module.exports = { createSystem, cpuUse, times };
