// Macros in the PC window: the limits, the checks the window makes while the user edits one, and a
// one-line summary for reviews. The app checks them again when saving (actions.js cleanMacro), and
// test/macro-ui.test.js keeps both in step. Plain script: window.Macro in the page, module.exports
// in tests.
(function (root) {
  // The same limits as actions.js MACRO
  const LIMITS = { steps: 50, waitMin: 10, waitMax: 5000, waitTotal: 10000, text: 500 };
  const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

  // What's wrong with a macro being edited: [{ code, vars }], empty when it can be saved.
  // A keys step without keys yet ({ keys: '' }) counts as missing keys.
  function problems(steps) {
    const out = [];
    const add = (code, vars = {}) => { if (!out.some((p) => p.code === code)) out.push({ code, vars }); };
    if (steps.length > LIMITS.steps) add('steps', { max: LIMITS.steps });
    if (!steps.some((st) => st.wait === undefined)) add('empty');
    for (const st of steps) {
      if (st.keys !== undefined && !st.keys) add('keys');
      if (st.wait !== undefined && (!Number.isInteger(st.wait) || st.wait < LIMITS.waitMin || st.wait > LIMITS.waitMax)) {
        add('wait', { min: LIMITS.waitMin, max: LIMITS.waitMax });
      }
      if (st.text !== undefined && (!st.text || CONTROL.test(st.text))) add('textEmpty');
    }
    if (totals(steps).waits > LIMITS.waitTotal) add('waitTotal', { max: LIMITS.waitTotal / 1000 });
    if (totals(steps).chars > LIMITS.text) add('text', { max: LIMITS.text });
    return out;
  }

  // All the waits (ms) and the characters of all the text steps
  function totals(steps) {
    let waits = 0;
    let chars = 0;
    for (const st of steps) {
      if (Number.isInteger(st.wait)) waits += st.wait;
      if (typeof st.text === 'string') chars += [...st.text].length;
    }
    return { waits, chars };
  }

  // "Ctrl+A → wait 100 ms → type “Hello”", with the page's t() and key labels. Long text is cut.
  function summary(steps, t, keyLabel) {
    return steps.map((st) => {
      if (st.keys !== undefined) return keyLabel(st.keys);
      if (st.wait !== undefined) return t('macro.sum.wait', { ms: st.wait });
      const text = [...st.text];
      return t('macro.sum.text', { text: text.length > 40 ? text.slice(0, 40).join('') + '…' : st.text });
    }).join(' → ');
  }

  const api = { LIMITS, problems, totals, summary };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Macro = api;
})(this);
