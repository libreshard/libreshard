// The mouse, for shards with permissions.pointer (0.7.2): relative moves, buttons and the wheel.
// nut-js's mouse isn't used: it only moves to absolute positions (read the position, add, set it),
// which on Windows goes through the virtual desktop's coordinates and on X11 through the root
// window's. Relative input moves the way a real mouse does, across screens of any size and scale,
// with the user's pointer speed and acceleration applied, and games that read raw mouse input get it.
//
// - Windows: SendInput with MOUSEINPUT: MOUSEEVENTF_MOVE (relative), the buttons' DOWN/UP flags,
//   MOUSEEVENTF_WHEEL and MOUSEEVENTF_HWHEEL (120 per notch; fractions build up until they make a unit).
// - Linux (X11): XTest. XTestFakeRelativeMotionEvent, XTestFakeButtonEvent with buttons 1–3, and
//   the wheel as buttons 4 (up), 5 (down), 6 (left) and 7 (right), one press per notch (fractions
//   build up until they make one). One display connection, opened on first use and kept.
//
// overWindows(ids) tells whether the window under the pointer is LibreShard's, for the server to refuse
// a shard's click there. It asks the system which window is on top at that point, so a LibreShard
// window covered by another app doesn't count:
// - Windows: WindowFromPoint at GetCursorPos, its top-level ancestor (GetAncestor GA_ROOT); ours if
//   this process owns it (GetWindowThreadProcessId: our windows, dialogs and the tray's menu) or it's
//   one of ids.
// - X11: XQueryPointer from the root window down (the window manager's frame, then the app's window);
//   ours if a window on the way is one of ids or has our _NET_WM_PID. X errors (a window closing
//   meanwhile) are trapped, not fatal.
//
// Both through koffi (an optional dependency, loaded lazily). Without it, or without an X display,
// every call answers { ok: false, reason: 'unavailable' } and nothing moves. Other systems aren't
// supported (supported is false). Calls are synchronous and take microseconds.
const { nullLog, once } = require('./log');

const BUTTONS = ['left', 'right', 'middle'];

// Windows
const MOUSEEVENTF = { MOVE: 0x1, WHEEL: 0x800, HWHEEL: 0x1000 };
const WIN_BUTTON = { left: [0x2, 0x4], right: [0x8, 0x10], middle: [0x20, 0x40] }; // [down, up]
const WHEEL_DELTA = 120;

function buildWindowsApi() {
  const koffi = require('koffi');
  const user32 = koffi.load('user32.dll');
  const MOUSEINPUT = koffi.struct('LS_MOUSEINPUT', { dx: 'int32_t', dy: 'int32_t', mouseData: 'int32_t', dwFlags: 'uint32_t', time: 'uint32_t', dwExtraInfo: 'uintptr_t' });
  // INPUT is 40 bytes on x64: the type, padding, then the union, whose largest member is MOUSEINPUT
  const INPUT = koffi.struct('LS_MOUSE_INPUT', { type: 'uint32_t', mi: MOUSEINPUT });
  const SendInput = user32.func('uint32_t __stdcall SendInput(uint32_t, LS_MOUSE_INPUT *, int)');
  koffi.struct('LS_POINTER_POINT', { x: 'int32_t', y: 'int32_t' });
  const GetCursorPos = user32.func('bool __stdcall GetCursorPos(_Out_ LS_POINTER_POINT *)');
  const WindowFromPoint = user32.func('void * __stdcall WindowFromPoint(LS_POINTER_POINT)');
  const GetAncestor = user32.func('void * __stdcall GetAncestor(void *, uint32_t)');
  const GetWindowThreadProcessId = user32.func('uint32_t __stdcall GetWindowThreadProcessId(void *, _Out_ uint32_t *)');
  const GA_ROOT = 2;
  const size = koffi.sizeof(INPUT);
  return {
    // The top-level window under the cursor: { id, pid }; id 0 over no window; null if unreadable
    underCursor() {
      const p = {};
      if (!GetCursorPos(p)) return null;
      const h = WindowFromPoint(p);
      if (!h) return { id: 0n, pid: 0 };
      const root = GetAncestor(h, GA_ROOT) || h;
      const pid = [0];
      GetWindowThreadProcessId(root, pid);
      return { id: BigInt(koffi.address(root)), pid: pid[0] };
    },
    // Sends one mouse input; whether it went in
    send({ dx = 0, dy = 0, data = 0, flags }) {
      return SendInput(1, [{ type: 0, mi: { dx, dy, mouseData: data, dwFlags: flags, time: 0, dwExtraInfo: 0 } }], size) === 1;
    },
  };
}

// The X calls the mouse needs, on one display opened on first use
function buildX11Api() {
  const koffi = require('koffi');
  const x11 = koffi.load('libX11.so.6');
  const xtst = koffi.load('libXtst.so.6');
  const XOpenDisplay = x11.func('void *XOpenDisplay(const char *)');
  const XFlush = x11.func('int XFlush(void *)');
  const XTestFakeRelativeMotionEvent = xtst.func('int XTestFakeRelativeMotionEvent(void *, int, int, unsigned long)');
  const XTestFakeButtonEvent = xtst.func('int XTestFakeButtonEvent(void *, unsigned int, int, unsigned long)');
  const XDefaultRootWindow = x11.func('unsigned long XDefaultRootWindow(void *)');
  const XQueryPointer = x11.func('int XQueryPointer(void *, unsigned long, _Out_ unsigned long *, _Out_ unsigned long *, _Out_ int *, _Out_ int *, _Out_ int *, _Out_ int *, _Out_ unsigned int *)');
  const XInternAtom = x11.func('unsigned long XInternAtom(void *, const char *, int)');
  const XGetWindowProperty = x11.func('int XGetWindowProperty(void *, unsigned long, unsigned long, long, long, int, unsigned long, _Out_ unsigned long *, _Out_ int *, _Out_ unsigned long *, _Out_ unsigned long *, _Out_ void **)');
  const XFree = x11.func('int XFree(void *)');
  // Its own prototype name: text-input.js registers LS_XErrorHandler, and koffi refuses a repeated name
  const ErrorHandler = koffi.proto('int LS_PointerXErrorHandler(void *, void *)');
  const XSetErrorHandler = x11.func('void *XSetErrorHandler(LS_PointerXErrorHandler *)');
  const XSetErrorHandlerRaw = x11.func('void *XSetErrorHandler(void *)');
  const ignore = koffi.register(() => 0, koffi.pointer(ErrorHandler)); // kept for the life of the process
  const XA_CARDINAL = 6;
  const d = XOpenDisplay(null);
  if (!d) throw new Error('No X display');
  let pidAtom; // _NET_WM_PID, looked up once (0 if no window ever set it)
  return {
    move: (dx, dy) => { XTestFakeRelativeMotionEvent(d, dx, dy, 0); XFlush(d); },
    button: (n, down) => { XTestFakeButtonEvent(d, n, down ? 1 : 0, 0); XFlush(d); },
    root: () => BigInt(XDefaultRootWindow(d)),
    // The child of w that holds the pointer (0n: none, or the pointer is on another screen)
    childAt(w) {
      const out = [0], child = [0], i = [0], m = [0];
      if (!XQueryPointer(d, w, out, child, i, i, i, i, m)) return 0n;
      return BigInt(child[0]);
    },
    // The window's _NET_WM_PID, or 0
    pidOf(w) {
      if (pidAtom === undefined) pidAtom = XInternAtom(d, '_NET_WM_PID', 1);
      if (!pidAtom) return 0;
      const type = [0], format = [0], count = [0], after = [0], prop = [null];
      if (XGetWindowProperty(d, w, pidAtom, 0, 1, 0, XA_CARDINAL, type, format, count, after, prop) !== 0) return 0;
      try {
        return prop[0] && format[0] === 32 && Number(count[0]) > 0 ? Number(koffi.decode(prop[0], 'unsigned long')) : 0;
      } finally {
        if (prop[0]) XFree(prop[0]);
      }
    },
    // Runs fn with X errors ignored (a window may close between two calls)
    trapped(fn) {
      const previous = XSetErrorHandler(ignore);
      try { return fn(); } finally { XSetErrorHandlerRaw(previous); }
    },
  };
}
// Built once per process: koffi refuses a type name registered twice, so a second pointer (in the
// tests, or a second require) shares the first one's API. A failure is tried again next time.
const cached = (build) => { let api; return () => (api || (api = build())); };
const windowsApi = cached(buildWindowsApi);
const x11Api = cached(buildX11Api);

const X_BUTTON = { left: 1, middle: 2, right: 3 };
const X_WHEEL = { up: 4, down: 5, left: 6, right: 7 };

// platform and the APIs are injectable for the tests; an API is only built (koffi loaded) on first use
function createPointer({ platform = process.platform, windows = windowsApi, x11 = x11Api, pid = process.pid } = {}) {
  let native; // undefined: not loaded yet; null: unavailable
  let warnOnce = once(nullLog);
  const supported = platform === 'win32' || platform === 'linux';
  const rest = { x: 0, y: 0 }; // wheel notches not sent yet (fractions of a unit)

  function load() {
    if (native === undefined) {
      try {
        native = platform === 'win32' ? windows() : platform === 'linux' ? x11() : null;
      } catch (e) {
        native = null;
        warnOnce('pointer-unavailable', { error: e });
      }
    }
    return native;
  }

  // Runs fn(native); { ok: true }, or { ok: false, reason } when it can't or fails
  function run(fn) {
    if (!supported || !load()) return { ok: false, reason: 'unavailable' };
    try {
      return fn(native) === false ? { ok: false, reason: 'failed' } : { ok: true };
    } catch (e) {
      warnOnce('pointer-failed', { error: e });
      return { ok: false, reason: 'failed' };
    }
  }

  // Moves by dx, dy (whole pixels before the user's pointer speed; right and down are positive)
  const move = (dx, dy) => run((n) => (platform === 'win32'
    ? n.send({ dx: Math.round(dx), dy: Math.round(dy), flags: MOUSEEVENTF.MOVE })
    : n.move(Math.round(dx), Math.round(dy))));

  // Scrolls dx, dy wheel notches (fractions allowed): dy > 0 scrolls down, dx > 0 right
  function scroll(dx, dy) {
    return run((n) => {
      const unit = platform === 'win32' ? WHEEL_DELTA : 1;
      const take = (axis, v) => {
        const all = rest[axis] + v * unit;
        const whole = Math.trunc(all);
        rest[axis] = all - whole;
        return whole;
      };
      const x = take('x', dx);
      const y = take('y', dy);
      let ok = true;
      if (platform === 'win32') {
        // The wheel's positive is away from the user, which scrolls up
        if (y) ok = n.send({ data: -y, flags: MOUSEEVENTF.WHEEL }) && ok;
        if (x) ok = n.send({ data: x, flags: MOUSEEVENTF.HWHEEL }) && ok;
      } else {
        const clicks = (count, button) => { for (let i = 0; i < Math.abs(count); i++) { n.button(button, true); n.button(button, false); } };
        clicks(y, y > 0 ? X_WHEEL.down : X_WHEEL.up);
        clicks(x, x > 0 ? X_WHEEL.right : X_WHEEL.left);
      }
      return ok;
    });
  }

  // Presses (down true) or releases a button: 'left', 'right' or 'middle'
  function button(name, down) {
    if (!BUTTONS.includes(name)) return { ok: false, reason: 'failed' };
    return run((n) => (platform === 'win32'
      ? n.send({ flags: WIN_BUTTON[name][down ? 0 : 1] })
      : n.button(X_BUTTON[name], down)));
  }

  // Whether the window under the pointer is LibreShard's: one of ids (the native handles of its
  // windows, as numbers or bigints) or one this process owns. true or false; null when it can't tell
  function overWindows(ids) {
    if (!supported || !load()) return null;
    const ours = new Set(ids.map((id) => BigInt(id)));
    try {
      if (platform === 'win32') {
        const w = native.underCursor();
        if (!w) return null;
        return w.pid === pid || ours.has(BigInt(w.id));
      }
      return native.trapped(() => {
        // From the root down: the window manager's frame holds the app's window, which may hold more
        let w = native.root();
        for (let depth = 0; depth < 8; depth++) {
          w = native.childAt(w);
          if (!w) return false;
          if (ours.has(w) || native.pidOf(w) === pid) return true;
        }
        return false;
      });
    } catch (e) {
      warnOnce('pointer-failed', { error: e });
      return null;
    }
  }

  const setLog = (log) => { warnOnce = once(log); };

  return { supported, move, scroll, button, overWindows, setLog };
}

module.exports = { createPointer, BUTTONS, ...createPointer() };
