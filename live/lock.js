// Locking the PC (0.8.2), as a trigger: { "builtin": "lock" }. Checked in the spike (plan §9,
// 2026-12-22):
// - Windows: LockWorkStation (user32), 0.3 ms; the sign-in screen shows.
// - Linux: `loginctl lock-session` with no id locks the caller's session; the desktop's locker
//   listens to logind (GNOME, KDE, Cinnamon, and XFCE with light-locker). XFCE without one only
//   locks with xflock4, so it goes first there. `xdg-screensaver lock` is the last resort.
// lock() → { ok: true } or { ok: false, reason: 'unavailable' | 'failed' }.
const { execFile } = require('child_process');

const TIMEOUT_MS = 5000;

const execRun = (cmd, args) => new Promise((resolve, reject) => {
  execFile(cmd, args, { timeout: TIMEOUT_MS }, (e, out) => (e ? reject(e) : resolve(String(out))));
});

// The commands to try, in order, for the desktop in XDG_CURRENT_DESKTOP
function linuxCommands(env = process.env) {
  const desktops = String(env.XDG_CURRENT_DESKTOP || '').toLowerCase().split(':');
  const list = [['loginctl', ['lock-session']], ['xdg-screensaver', ['lock']]];
  return desktops.includes('xfce') ? [['xflock4', []], ...list] : list;
}

function createLinuxLock({ run = execRun, env = process.env } = {}) {
  return {
    async lock() {
      let missing = 0;
      const commands = linuxCommands(env);
      for (const [cmd, args] of commands) {
        try { await run(cmd, args); return { ok: true }; } catch (e) {
          if (e && e.code === 'ENOENT') missing++;
        }
      }
      return { ok: false, reason: missing === commands.length ? 'unavailable' : 'failed' };
    },
  };
}

function createWindowsLock() {
  let LockWorkStation = null;
  return {
    async lock() {
      if (!LockWorkStation) {
        const koffi = require('koffi');
        LockWorkStation = koffi.load('user32.dll').func('int __stdcall LockWorkStation(void)');
      }
      // Fails when the PC is already locked or the call doesn't come from the user's desktop
      return LockWorkStation() ? { ok: true } : { ok: false, reason: 'failed' };
    },
  };
}

// The lock for this system, or null where there's none (macOS)
function createLock({ platform = process.platform, run, env } = {}) {
  if (platform === 'win32') return createWindowsLock();
  if (platform === 'linux') return createLinuxLock({ run, env });
  return null;
}

module.exports = { createLock, createLinuxLock, linuxCommands };
