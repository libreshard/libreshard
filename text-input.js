// Typing a macro's text step. nut-js's keyboard.type isn't used for it: checked on 2026-12-20, it
// typed only ASCII right. On Windows it dropped ñ, accents, €, emoji and CJK, and on a Latin American
// layout it left a dead key pending that changed the next character. On Linux (X11) it also dropped
// the Shift of symbols ("!" came out "1") and, for a character the keymap has only as a dead key
// (^ on a Spanish layout), it hit an X error, which ends a plain Node process.
//
// - Windows: SendInput with KEYEVENTF_UNICODE, one character at a time (both UTF-16 halves of an
//   emoji in one call). The window gets the characters themselves, whatever its layout. Games that
//   read the keyboard through Raw Input or DirectInput ignore these (VK_PACKET); text boxes get them.
// - Linux (X11): XTest. For each character, the key and level (none, Shift, AltGr, Shift+AltGr) that
//   type it in the active group of the keymap. A character the keymap doesn't have is put on a spare
//   keycode (one with no symbols) for a moment, as xdotool does, several at a time, with a pause
//   before and after so the window in front sees the new mapping first. Spare keycodes go back to
//   empty at the end. X errors go to a handler of ours while typing, so none can end the process.
//
// Both through koffi (an optional dependency, loaded lazily). Without it, or without an X display,
// text can't be typed: type() resolves { ok: false, reason: 'unavailable' } and nothing is pressed.
// Other systems aren't supported here (supported is false): the caller types as before.
const { nullLog, once } = require('./log');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Windows
const KEYEVENTF_KEYUP = 2;
const KEYEVENTF_UNICODE = 4;
const WIN_GAP_MS = 4;

// The inputs that type one character (a code point): each UTF-16 unit down, then each up
function unicodeInputs(ch) {
  const units = [];
  for (let i = 0; i < ch.length; i++) units.push(ch.charCodeAt(i));
  return [
    ...units.map((u) => ({ scan: u, flags: KEYEVENTF_UNICODE })),
    ...units.map((u) => ({ scan: u, flags: KEYEVENTF_UNICODE | KEYEVENTF_KEYUP })),
  ];
}

function windowsApi() {
  const koffi = require('koffi');
  const user32 = koffi.load('user32.dll');
  const KEYBDINPUT = koffi.struct('LS_KEYBDINPUT', { wVk: 'uint16_t', wScan: 'uint16_t', dwFlags: 'uint32_t', time: 'uint32_t', dwExtraInfo: 'uintptr_t' });
  // INPUT is 40 bytes on x64: the type, then a union whose largest member (MOUSEINPUT) is 32 bytes
  const INPUT = koffi.struct('LS_INPUT', { type: 'uint32_t', ki: KEYBDINPUT, pad: koffi.array('uint8_t', 8) });
  const SendInput = user32.func('uint32_t __stdcall SendInput(uint32_t, LS_INPUT *, int)');
  const size = koffi.sizeof(INPUT);
  const zero = [0, 0, 0, 0, 0, 0, 0, 0];
  return {
    // Sends keyboard inputs ({ scan, flags }); returns how many went in
    send(inputs) {
      const list = inputs.map((k) => ({ type: 1, ki: { wVk: 0, wScan: k.scan, dwFlags: k.flags, time: 0, dwExtraInfo: 0 }, pad: zero }));
      return SendInput(list.length, list, size);
    },
  };
}

async function typeWindows(api, text, stopped) {
  for (const ch of text) {
    if (stopped()) return;
    const inputs = unicodeInputs(ch);
    if (api.send(inputs) !== inputs.length) throw new Error('SendInput refused the input');
    await sleep(WIN_GAP_MS);
  }
}

// Linux (X11)
const XK_SHIFT_L = 0xffe1;
const XK_ISO_LEVEL3_SHIFT = 0xfe03;
const X_GAP_MS = 8;
const REMAP_MS = 30;

// The keysym of a character: Latin-1 is its own code, the rest 0x01000000 + the code point
const keysymOf = (cp) => ((cp >= 0x20 && cp <= 0x7e) || (cp >= 0xa0 && cp <= 0xff) ? cp : 0x01000000 + cp);
const isCased = (ch) => ch.toLowerCase() !== ch.toUpperCase();

// What typing `text` takes, from a keymap read for the active group: `where` maps a keysym to its
// { kc, level } (level 0 none, 1 Shift, 2 AltGr, 3 Shift+AltGr). Each item is { kc, shift, level3 }
// for a key in the keymap, or { keysym } for a character that needs a spare keycode.
function planText(text, where, { capsLock = false, level3 = true } = {}) {
  const items = [];
  for (const ch of text) {
    const keysym = keysymOf(ch.codePointAt(0));
    const at = where.get(keysym);
    if (!at || (at.level >= 2 && !level3)) { items.push({ keysym }); continue; }
    let shift = at.level === 1 || at.level === 3;
    // Caps Lock works as Shift on letters: the other level types the case asked for
    if (capsLock && isCased(ch)) shift = !shift;
    items.push({ kc: at.kc, shift, level3: at.level >= 2 });
  }
  return items;
}

// The X calls typing needs; each display call takes the display first
function x11Api() {
  const koffi = require('koffi');
  const x11 = koffi.load('libX11.so.6');
  const xtst = koffi.load('libXtst.so.6');
  const XOpenDisplay = x11.func('void *XOpenDisplay(const char *)');
  const XCloseDisplay = x11.func('int XCloseDisplay(void *)');
  const XDisplayKeycodes = x11.func('int XDisplayKeycodes(void *, _Out_ int *, _Out_ int *)');
  const XGetKeyboardMapping = x11.func('void *XGetKeyboardMapping(void *, uint8_t, int, _Out_ int *)');
  const XChangeKeyboardMapping = x11.func('int XChangeKeyboardMapping(void *, int, int, unsigned long *, int)');
  const XFree = x11.func('int XFree(void *)');
  const XKeysymToKeycode = x11.func('uint8_t XKeysymToKeycode(void *, unsigned long)');
  const XkbKeycodeToKeysym = x11.func('unsigned long XkbKeycodeToKeysym(void *, uint8_t, int, int)');
  // XkbStateRec: only the first fields are read (group, then the modifiers locked, at byte 9)
  const XkbGetState = x11.func('int XkbGetState(void *, unsigned int, void *)');
  const XSync = x11.func('int XSync(void *, int)');
  const ErrorHandler = koffi.proto('int LS_XErrorHandler(void *, void *)');
  const XSetErrorHandler = x11.func('void *XSetErrorHandler(LS_XErrorHandler *)');
  const XSetErrorHandlerRaw = x11.func('void *XSetErrorHandler(void *)');
  const XTestFakeKeyEvent = xtst.func('int XTestFakeKeyEvent(void *, unsigned int, int, unsigned long)');
  // Registered once for the life of the process: X errors while typing are counted and ignored
  let errors = 0;
  const handler = koffi.register(() => { errors++; return 0; }, koffi.pointer(ErrorHandler));
  return {
    open() {
      const d = XOpenDisplay(null);
      if (!d) throw new Error('No X display');
      return d;
    },
    close: (d) => { XCloseDisplay(d); },
    // { min, max, rows }: rows[i] lists the core keysyms of keycode min + i (all 0 for a spare one)
    keymap(d) {
      const min = [0], max = [0];
      XDisplayKeycodes(d, min, max);
      const count = max[0] - min[0] + 1;
      const per = [0];
      const ptr = XGetKeyboardMapping(d, min[0], count, per);
      const flat = Array.from(koffi.decode(ptr, koffi.array('unsigned long', count * per[0])), Number);
      XFree(ptr);
      const rows = [];
      for (let i = 0; i < count; i++) rows.push(flat.slice(i * per[0], (i + 1) * per[0]));
      return { min: min[0], max: max[0], rows };
    },
    keysym: (d, kc, group, level) => Number(XkbKeycodeToKeysym(d, kc, group, level)),
    state(d) {
      const rec = new Uint8Array(32);
      XkbGetState(d, 0x100 /* XkbUseCoreKbd */, rec);
      return { group: rec[0], capsLock: (rec[9] & 2) !== 0 };
    },
    keycode: (d, keysym) => XKeysymToKeycode(d, keysym),
    // Puts a keysym on a keycode (0: empties it)
    remap: (d, kc, keysym) => { XChangeKeyboardMapping(d, kc, 2, new BigUint64Array([BigInt(keysym), BigInt(keysym)]), 1); },
    key: (d, kc, down) => { XTestFakeKeyEvent(d, kc, down ? 1 : 0, 0); },
    sync: (d) => { XSync(d, 0); },
    // Our handler while typing; returns what puts the previous one back
    trapErrors() {
      const previous = XSetErrorHandler(handler);
      return () => { XSetErrorHandlerRaw(previous); };
    },
    errors: () => errors,
  };
}

async function typeX11(api, text, stopped, { gapMs = X_GAP_MS, remapMs = REMAP_MS } = {}) {
  const d = api.open();
  const untrap = api.trapErrors();
  const onSpare = new Map(); // keysym → spare keycode, for the current batch
  const used = new Set(); // every spare keycode given a keysym, to empty them all at the end
  try {
    const { min, max, rows } = api.keymap(d);
    const { group, capsLock } = api.state(d);
    // The lowest level wins: a character on several keys is typed the simplest way
    const where = new Map();
    for (let level = 0; level < 4; level++) {
      for (let kc = min; kc <= max; kc++) {
        const ks = api.keysym(d, kc, group, level);
        if (ks && !where.has(ks)) where.set(ks, { kc, level });
      }
    }
    const spares = [];
    for (let kc = max; kc >= min; kc--) if (rows[kc - min].every((ks) => !ks)) spares.push(kc);
    const shiftKc = api.keycode(d, XK_SHIFT_L);
    const level3Kc = api.keycode(d, XK_ISO_LEVEL3_SHIFT);
    const items = planText(text, where, { capsLock, level3: !!level3Kc });
    const tap = (kc) => { api.key(d, kc, true); api.key(d, kc, false); };
    for (let i = 0; i < items.length; i++) {
      if (stopped()) return;
      const it = items[i];
      if (it.keysym !== undefined) {
        if (!spares.length) throw new Error('No spare keycode');
        if (!onSpare.has(it.keysym)) {
          // A new batch: the characters ahead that need one, as many as there are spare keycodes
          if (onSpare.size) await sleep(remapMs);
          onSpare.clear();
          for (let j = i; j < items.length && onSpare.size < spares.length; j++) {
            const ks = items[j].keysym;
            if (ks !== undefined && !onSpare.has(ks)) onSpare.set(ks, spares[onSpare.size]);
          }
          for (const [ks, kc] of onSpare) { api.remap(d, kc, ks); used.add(kc); }
          api.sync(d);
          await sleep(remapMs);
        }
        tap(onSpare.get(it.keysym));
      } else {
        if (it.shift) api.key(d, shiftKc, true);
        if (it.level3) api.key(d, level3Kc, true);
        tap(it.kc);
        if (it.level3) api.key(d, level3Kc, false);
        if (it.shift) api.key(d, shiftKc, false);
      }
      api.sync(d);
      await sleep(gapMs);
    }
  } finally {
    if (used.size) {
      await sleep(remapMs);
      for (const kc of used) api.remap(d, kc, 0);
    }
    api.sync(d);
    untrap();
    api.close(d);
  }
}

// platform and the APIs are injectable for the tests; an API is only built (koffi loaded) on first use
function createTextInput({ platform = process.platform, windows = windowsApi, x11 = x11Api, timing } = {}) {
  let native; // undefined: not loaded yet; null: unavailable
  let warnOnce = once(nullLog);
  const supported = platform === 'win32' || platform === 'linux';

  function load() {
    if (native === undefined) {
      try {
        native = platform === 'win32' ? windows() : platform === 'linux' ? x11() : null;
      } catch (e) {
        native = null;
        warnOnce('text-unavailable', { error: e });
      }
    }
    return native;
  }

  // Types the text. stopped() is asked before each character: when it says so, typing ends there.
  // Resolves { ok: true } or { ok: false, reason: 'unavailable' | 'failed' }.
  async function type(text, { stopped = () => false } = {}) {
    if (!supported || !load()) return { ok: false, reason: 'unavailable' };
    try {
      if (platform === 'win32') await typeWindows(native, text, stopped);
      else await typeX11(native, text, stopped, timing);
      return { ok: true };
    } catch (e) {
      warnOnce('text-failed', { error: e });
      return { ok: false, reason: /No X display/.test(e.message) ? 'unavailable' : 'failed' };
    }
  }

  const setLog = (log) => { warnOnce = once(log); };

  return { supported, type, setLog };
}

module.exports = { createTextInput, unicodeInputs, planText, keysymOf, ...createTextInput() };
