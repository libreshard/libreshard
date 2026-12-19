// desktop/macro.js (the PC window's checks while a macro is edited) agrees with actions.js, which
// checks it again when it's saved: same limits, and nothing the window lets through is refused.
const test = require('node:test');
const assert = require('node:assert/strict');
const Macro = require('../desktop/macro');
const { MACRO, cleanMacro } = require('../actions');

test('the window uses the same macro limits as the app', () => {
  assert.deepEqual(Macro.LIMITS, MACRO);
});

test('what the window accepts the app accepts, and what it refuses the app refuses', () => {
  const steps = (n, st) => Array.from({ length: n }, () => st);
  const cases = [
    [{ keys: 'ctrl+a' }, { wait: 100 }, { text: 'Hola' }],
    steps(MACRO.steps, { keys: 'a' }),
    steps(MACRO.steps + 1, { keys: 'a' }),
    [{ wait: 100 }],
    [],
    [{ keys: 'a' }, { wait: MACRO.waitMin - 1 }],
    [{ keys: 'a' }, { wait: MACRO.waitMax + 1 }],
    [{ keys: 'a' }, ...steps(3, { wait: 4000 })],
    [{ text: 'x'.repeat(MACRO.text + 1) }],
    [{ text: '😀'.repeat(MACRO.text) }],
    [{ text: '' }],
    [{ text: 'a\nb' }],
  ];
  for (const c of cases) assert.equal(Macro.problems(c).length === 0, !cleanMacro(c).error, JSON.stringify(c).slice(0, 80));
  assert.deepEqual(Macro.problems([{ keys: '' }]).map((p) => p.code), ['keys'], 'a keys step still being captured');
});

test('the summary reads the steps in order and cuts long text', () => {
  const t = (key, vars) => key + ':' + Object.values(vars).join(',');
  const label = (k) => k.toUpperCase();
  assert.equal(Macro.summary([{ keys: 'ctrl+a' }, { wait: 100 }, { text: 'Hi' }], t, label), 'CTRL+A → macro.sum.wait:100 → macro.sum.text:Hi');
  assert.equal(Macro.summary([{ text: 'x'.repeat(50) }], t, label), 'macro.sum.text:' + 'x'.repeat(40) + '…');
});
