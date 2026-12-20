// CPU and RAM use, from Node's os module (no tool, every system). CPU use is the share of time the
// processors weren't idle since the previous reading; the first reading takes a short sample.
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

function createSystem({ cpus = () => os.cpus(), totalmem = () => os.totalmem(), freemem = () => os.freemem(), sampleMs = SAMPLE_MS } = {}) {
  let last = null;
  return {
    name: 'os',
    // { cpu: 0–100, ram: 0–100 } (percent in use)
    async read() {
      if (!last) { last = times(cpus()); await sleep(sampleMs); }
      const now = times(cpus());
      const cpu = cpuUse(last, now);
      last = now;
      const total = totalmem();
      return { cpu: cpu ?? 0, ram: total > 0 ? Math.round(100 * (1 - freemem() / total)) : 0 };
    },
    // A new watcher starts from a fresh sample, not from one taken long ago
    reset() { last = null; },
  };
}

module.exports = { createSystem, cpuUse, times };
