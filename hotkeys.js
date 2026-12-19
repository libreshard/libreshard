// Whether another program already took a shortcut on this PC, for the Actions window's warnings.
//
// Windows only: it tries to register the combo as a global hotkey (RegisterHotKey) and frees it at
// once. If that fails, someone registered it first; programs that read the keyboard another way
// (low-level hooks, as games and some chat apps do) aren't seen, so a free answer proves nothing.
// That's why this only ever warns. Other systems, and combos it can't express (several main keys,
// punctuation that depends on the layout), answer null: unknown.
//
// Native calls go through koffi (an optional dependency, loaded lazily), like focus/elevation.js.
const { nullLog, once } = require('./log');

const MOD = { alt: 0x1, lalt: 0x1, ralt: 0x1, ctrl: 0x2, control: 0x2, lctrl: 0x2, rctrl: 0x2, shift: 0x4, lshift: 0x4, rshift: 0x4, win: 0x8, meta: 0x8, cmd: 0x8 };
const MOD_NOREPEAT = 0x4000;
const HOTKEY_ID = 0xbfff; // the top of the range an application may use; freed right away

// keys.js name → Windows virtual-key code, for the keys that are the same on every layout
const VK = {
  enter: 0x0d, esc: 0x1b, tab: 0x09, space: 0x20, backspace: 0x08, delete: 0x2e, insert: 0x2d,
  home: 0x24, end: 0x23, pageup: 0x21, pagedown: 0x22, up: 0x26, down: 0x28, left: 0x25, right: 0x27,
  print: 0x2c, printscreen: 0x2c, numlock: 0x90,
  numpadplus: 0x6b, numpadminus: 0x6d, numpadmul: 0x6a, numpaddiv: 0x6f, numpaddot: 0x6e, numpadenter: 0x0d,
  mute: 0xad, voldown: 0xae, volup: 0xaf, next: 0xb0, prev: 0xb1, playpause: 0xb3,
};
for (let i = 0; i < 26; i++) VK[String.fromCharCode(97 + i)] = 0x41 + i;
for (let i = 0; i <= 9; i++) { VK[String(i)] = 0x30 + i; VK['numpad' + i] = 0x60 + i; }
for (let i = 1; i <= 24; i++) VK['f' + i] = 0x6f + i;

// "ctrl+shift+f13" → { mods, vk }, or null if RegisterHotKey can't express it
function toHotkey(combo) {
  let mods = 0;
  const main = [];
  for (const part of String(combo).toLowerCase().split('+').filter(Boolean)) {
    if (MOD[part]) mods |= MOD[part]; else main.push(part);
  }
  if (main.length !== 1 || VK[main[0]] === undefined) return null;
  return { mods, vk: VK[main[0]] };
}

function windowsApi() {
  const koffi = require('koffi');
  const user32 = koffi.load('user32.dll');
  const RegisterHotKey = user32.func('int __stdcall RegisterHotKey(void *hwnd, int id, uint32 mods, uint32 vk)');
  const UnregisterHotKey = user32.func('int __stdcall UnregisterHotKey(void *hwnd, int id)');
  return {
    // true: taken by someone else. Must run on a thread with a message loop (Electron's main one).
    taken(mods, vk) {
      if (!RegisterHotKey(null, HOTKEY_ID, mods | MOD_NOREPEAT, vk)) return true;
      UnregisterHotKey(null, HOTKEY_ID);
      return false;
    },
  };
}

// platform and api are injectable for the tests; api is only built (koffi loaded) on first use
function createHotkeys({ platform = process.platform, api = windowsApi, log = nullLog } = {}) {
  let native; // undefined: not loaded yet; null: unavailable
  const warnOnce = once(log);
  const load = () => {
    if (native !== undefined) return native;
    try { native = platform === 'win32' ? api() : null; } catch (e) {
      native = null;
      warnOnce('hotkeys-unavailable', { error: e });
    }
    return native;
  };
  // combos → { combo: true (taken) | false (free, as far as this can tell) | null (unknown) }
  function check(combos) {
    const out = {};
    for (const combo of combos) {
      const hk = toHotkey(combo);
      const n = hk && load();
      if (!n) { out[combo] = null; continue; }
      try { out[combo] = n.taken(hk.mods, hk.vk); } catch (e) {
        warnOnce('hotkeys-failed', { error: e });
        out[combo] = null;
      }
    }
    return out;
  }
  return { check };
}

module.exports = { createHotkeys, toHotkey };
