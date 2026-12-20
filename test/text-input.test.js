// Typing a macro's text: the Windows inputs, the X11 plan and typer, against fake native APIs.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createTextInput, unicodeInputs, planText, keysymOf } = require('../text-input');

const fakeLog = () => {
  const warns = [];
  return { warns, info() {}, warn: (event) => warns.push(event), error() {} };
};

/* ---------- Windows ---------- */

test('a character is typed by its UTF-16 units: all down, then all up', () => {
  assert.deepEqual(unicodeInputs('ñ'), [{ scan: 0xf1, flags: 4 }, { scan: 0xf1, flags: 6 }]);
  // An emoji is a surrogate pair: both halves go in one call
  assert.deepEqual(unicodeInputs('😀'), [
    { scan: 0xd83d, flags: 4 }, { scan: 0xde00, flags: 4 },
    { scan: 0xd83d, flags: 6 }, { scan: 0xde00, flags: 6 },
  ]);
});

function fakeWindows({ accept } = {}) {
  const calls = [];
  return {
    calls,
    api: { send: (inputs) => { calls.push(inputs); return accept === undefined ? inputs.length : accept; } },
  };
}

test('on Windows each character goes in its own SendInput call', async () => {
  const w = fakeWindows();
  const t = createTextInput({ platform: 'win32', windows: () => w.api });
  assert.equal(t.supported, true);
  assert.deepEqual(await t.type('a€😀'), { ok: true });
  assert.deepEqual(w.calls.map((c) => c.length), [2, 2, 4]);
  assert.equal(w.calls[1][0].scan, 0x20ac);
});

test('on Windows typing ends where stopped() says so', async () => {
  const w = fakeWindows();
  const t = createTextInput({ platform: 'win32', windows: () => w.api });
  let n = 0;
  assert.deepEqual(await t.type('abcd', { stopped: () => n++ >= 2 }), { ok: true });
  assert.equal(w.calls.length, 2);
});

test('on Windows a refused input fails the step, and the log hears it once', async () => {
  const w = fakeWindows({ accept: 0 });
  const t = createTextInput({ platform: 'win32', windows: () => w.api });
  const log = fakeLog();
  t.setLog(log);
  assert.deepEqual(await t.type('ab'), { ok: false, reason: 'failed' });
  assert.deepEqual(await t.type('ab'), { ok: false, reason: 'failed' });
  assert.equal(w.calls.length, 2, 'it stops at the first refused character');
  assert.deepEqual(log.warns, ['text-failed']);
});

test('without koffi text is unavailable: the API is tried once and the log hears it once', async () => {
  let loads = 0;
  const t = createTextInput({ platform: 'win32', windows: () => { loads++; throw new Error("Cannot find module 'koffi'"); } });
  const log = fakeLog();
  t.setLog(log);
  assert.deepEqual(await t.type('a'), { ok: false, reason: 'unavailable' });
  assert.deepEqual(await t.type('a'), { ok: false, reason: 'unavailable' });
  assert.equal(loads, 1);
  assert.deepEqual(log.warns, ['text-unavailable']);
});

test('other systems are not supported, and nothing is loaded for them', async () => {
  let loads = 0;
  const t = createTextInput({ platform: 'darwin', windows: () => loads++, x11: () => loads++ });
  assert.equal(t.supported, false);
  assert.deepEqual(await t.type('a'), { ok: false, reason: 'unavailable' });
  assert.equal(loads, 0);
});

/* ---------- Linux (X11): the plan ---------- */

test('a keysym is the Latin-1 code, or 0x01000000 + the code point', () => {
  assert.equal(keysymOf('a'.codePointAt(0)), 0x61);
  assert.equal(keysymOf('ñ'.codePointAt(0)), 0xf1);
  assert.equal(keysymOf('€'.codePointAt(0)), 0x10020ac);
  assert.equal(keysymOf('😀'.codePointAt(0)), 0x101f600);
});

const ks = (ch) => keysymOf(ch.codePointAt(0));
const WHERE = new Map([
  [ks('a'), { kc: 38, level: 0 }], [ks('A'), { kc: 38, level: 1 }],
  [ks('1'), { kc: 10, level: 0 }], [ks('!'), { kc: 10, level: 1 }],
  [ks('@'), { kc: 24, level: 2 }], [ks('Ω'), { kc: 24, level: 3 }],
]);

test('each character is planned with the key and modifiers of its level, or a keysym when missing', () => {
  assert.deepEqual(planText('aA!@Ωñ', WHERE), [
    { kc: 38, shift: false, level3: false },
    { kc: 38, shift: true, level3: false },
    { kc: 10, shift: true, level3: false },
    { kc: 24, shift: false, level3: true },
    { kc: 24, shift: true, level3: true },
    { keysym: 0xf1 },
  ]);
});

test('with Caps Lock on, letters take the other level so they come out as asked; symbols do not', () => {
  assert.deepEqual(planText('aA!', WHERE, { capsLock: true }), [
    { kc: 38, shift: true, level3: false },
    { kc: 38, shift: false, level3: false },
    { kc: 10, shift: true, level3: false },
  ]);
});

test('without an AltGr key, AltGr characters go on a spare keycode', () => {
  assert.deepEqual(planText('@', WHERE, { level3: false }), [{ keysym: ks('@') }]);
});

/* ---------- Linux (X11): the typer ---------- */

const SHIFT = 50, ALTGR = 92;
// Keycodes 8..13: a/A, 1/!/@, Shift, AltGr (only in group 0), then spare ones. Group 1 has q on 8.
function fakeX11({ group = 0, capsLock = false, spares = 2, altGr = true, fail } = {}) {
  const events = [];
  const groups = [
    { 8: ['a', 'A'], 9: ['1', '!', '@'] },
    { 8: ['q', 'Q'], 9: ['1', '!', '@'] },
  ];
  const max = 9 + spares;
  const rows = [];
  for (let kc = 8; kc <= max; kc++) rows.push(groups[0][kc] ? groups[0][kc].map(ks) : [0, 0]);
  const api = {
    open() {
      if (fail === 'open') throw new Error('No X display');
      events.push('open');
      return 'D';
    },
    close: (d) => events.push('close ' + d),
    keymap() {
      if (fail === 'keymap') throw new Error('bad keymap');
      return { min: 8, max, rows };
    },
    keysym: (d, kc, g, level) => {
      const syms = groups[g][kc];
      return syms && syms[level] ? ks(syms[level]) : 0;
    },
    state: () => ({ group, capsLock }),
    keycode: (d, keysym) => (keysym === 0xffe1 ? SHIFT : keysym === 0xfe03 && altGr ? ALTGR : 0),
    remap: (d, kc, keysym) => events.push(`map ${kc}=${keysym}`),
    key: (d, kc, down) => events.push((down ? '+' : '-') + kc),
    sync: () => {},
    trapErrors: () => { events.push('trap'); return () => events.push('untrap'); },
  };
  return { api, events };
}

const typer = (x) => createTextInput({ platform: 'linux', x11: () => x.api, timing: { gapMs: 0, remapMs: 0 } });
const keys = (events) => events.filter((e) => /^[+-]/.test(e));

test('on X11 Shift and AltGr are held around the key, and errors are trapped while typing', async () => {
  const x = fakeX11();
  assert.deepEqual(await typer(x).type('aA!@'), { ok: true });
  assert.deepEqual(x.events, [
    'open', 'trap',
    '+8', '-8',
    `+${SHIFT}`, '+8', '-8', `-${SHIFT}`,
    `+${SHIFT}`, '+9', '-9', `-${SHIFT}`,
    `+${ALTGR}`, '+9', '-9', `-${ALTGR}`,
    'untrap', 'close D',
  ]);
});

test('on X11 the active group is the one typed in, and Caps Lock is taken into account', async () => {
  const x = fakeX11({ group: 1, capsLock: true });
  await typer(x).type('q');
  assert.deepEqual(keys(x.events), [`+${SHIFT}`, '+8', '-8', `-${SHIFT}`]);
});

test('on X11 missing characters go on spare keycodes in batches, and every spare is emptied after', async () => {
  const x = fakeX11({ spares: 2 });
  // ñ and € fit the two spares (taken from the highest keycode down); ✓ needs a second batch
  assert.deepEqual(await typer(x).type('ñ€ñ✓'), { ok: true });
  const [s1, s2] = [11, 10];
  assert.deepEqual(x.events.filter((e) => e !== 'open' && e !== 'trap'), [
    `map ${s1}=${ks('ñ')}`, `map ${s2}=${ks('€')}`,
    `+${s1}`, `-${s1}`, `+${s2}`, `-${s2}`, `+${s1}`, `-${s1}`,
    `map ${s1}=${ks('✓')}`,
    `+${s1}`, `-${s1}`,
    `map ${s1}=0`, `map ${s2}=0`,
    'untrap', 'close D',
  ]);
});

test('on X11 with one spare keycode, each missing character takes its turn on it', async () => {
  const x = fakeX11({ spares: 1 });
  await typer(x).type('ñ€');
  assert.deepEqual(x.events.filter((e) => e.startsWith('map') || /^[+-]/.test(e)), [
    `map 10=${ks('ñ')}`, '+10', '-10', `map 10=${ks('€')}`, '+10', '-10', 'map 10=0',
  ]);
});

test('on X11 without an AltGr key, AltGr characters are typed from a spare keycode', async () => {
  const x = fakeX11({ altGr: false });
  await typer(x).type('@');
  assert.deepEqual(keys(x.events), ['+11', '-11']);
});

test('on X11 with no spare keycode, a missing character fails the step and nothing is left pressed', async () => {
  const x = fakeX11({ spares: 0 });
  assert.deepEqual(await typer(x).type('añ'), { ok: false, reason: 'failed' });
  assert.deepEqual(keys(x.events), ['+8', '-8']);
  assert.deepEqual(x.events.slice(-2), ['untrap', 'close D']);
});

test('on X11 typing ends where stopped() says so, and the spares are still emptied', async () => {
  const x = fakeX11();
  let n = 0;
  assert.deepEqual(await typer(x).type('ña€', { stopped: () => n++ >= 2 }), { ok: true });
  assert.deepEqual(keys(x.events), ['+11', '-11', '+8', '-8']);
  assert.deepEqual(x.events.slice(-4), ['map 11=0', 'map 10=0', 'untrap', 'close D']);
});

test('on X11 a failure puts the error handler back and closes the display', async () => {
  const x = fakeX11({ fail: 'keymap' });
  assert.deepEqual(await typer(x).type('a'), { ok: false, reason: 'failed' });
  assert.deepEqual(x.events, ['open', 'trap', 'untrap', 'close D']);
});

test('on X11 without a display text is unavailable', async () => {
  const x = fakeX11({ fail: 'open' });
  assert.deepEqual(await typer(x).type('a'), { ok: false, reason: 'unavailable' });
});
