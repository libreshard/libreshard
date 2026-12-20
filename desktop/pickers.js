// What an action does, picked the same way in the PC window's Actions and in the shard editor: the
// macro editor, the "Open" picker, the "Sound" picker and the key chooser. Each page keeps its own
// state and decides what a choice changes; these only draw and report through callbacks.
//
// `ui`: { h (the page's element helper), t (its strings), platform, locale, keyLabel(combo), redraw() }
// Plain script: window.Pickers in both pages.
(function (root) {
  // Text for searching: lowercase, without accents
  const fold = (v) => String(v || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

  // Modifiers and one key from the list: for what can't be captured (Win, Alt+Tab…)
  function chooser(ui, current, onUse) {
    const { h, t } = ui;
    const K = root.Keycodes;
    const { mods, keys } = K.split(current);
    const checks = K.MODIFIERS.map((m) => h('input', { type: 'checkbox', checked: mods.includes(m) }));
    const select = h('select', { 'aria-label': t('editor.key') },
      h('option', { value: '' }, t('editor.noMainKey')),
      Object.entries(K.GROUPS).map(([group, names]) => h('optgroup', { label: t('keys.group.' + group) },
        names.map((n) => h('option', { value: n, selected: n === keys[0] }, K.label(n, ui.platform))))));
    const use = () => {
      const combo = K.join(K.MODIFIERS.filter((m, i) => checks[i].checked), [select.value]);
      if (combo) onUse(combo);
    };
    return h('div', { class: 'ed-chooser' },
      h('div', { class: 'row' }, K.MODIFIERS.map((m, i) => h('label', { class: 'ed-check' }, checks[i], ' ', K.label(m, ui.platform)))),
      h('div', { class: 'row' }, select, h('button', { class: 'btn small primary', onclick: use }, t('actions.use'))));
  }

  // The macro editor: one line per step, then add, status, cancel and save. It edits `m.steps` (a
  // copy: nothing changes until save(steps)); `m.chooser` is the step whose key chooser is open.
  // opts: { danger(combo), capture: { on(i), preview(i), start(i), stop() }, save(steps), cancel() }
  function macroEditor(ui, m, opts) {
    const { h, t } = ui;
    const M = root.Macro;
    const status = h('div', { class: 'hint small', role: 'status' });
    const save = h('button', { class: 'btn small primary', onclick: () => {
      opts.save(m.steps.map((st) => (st.wait !== undefined ? { wait: st.wait } : st.text !== undefined ? { text: st.text } : { keys: st.keys })));
    } }, t('macro.save'));
    // Typing in a field updates only the status, so the field keeps its focus
    const refresh = () => {
      const found = M.problems(m.steps);
      const tot = M.totals(m.steps);
      status.textContent = found.length ? found.map((p) => t('macro.error.' + p.code, p.vars)).join(' ')
        : t('macro.status', { count: m.steps.length, seconds: (tot.waits / 1000).toLocaleString(ui.locale), chars: tot.chars, max: M.LIMITS.text });
      status.classList.toggle('warn-text', found.length > 0);
      save.disabled = found.length > 0;
    };
    const move = (i, d) => { [m.steps[i], m.steps[i + d]] = [m.steps[i + d], m.steps[i]]; m.chooser = null; ui.redraw(); };
    const kind = (st) => (st.keys !== undefined ? 'keys' : st.wait !== undefined ? 'wait' : 'text');
    const step = (st, i) => {
      let body;
      if (st.keys !== undefined) {
        const cap = opts.capture.on(i);
        const combo = cap && opts.capture.preview(i) ? opts.capture.preview(i) : st.keys;
        body = [
          h('span', { class: 'key' + (combo ? '' : ' empty') + (combo && opts.danger(combo) ? ' danger' : '') }, combo ? ui.keyLabel(combo) : t('actions.none')),
          h('button', { class: 'btn small' + (cap ? ' primary' : ''), onclick: () => (cap ? opts.capture.stop() : opts.capture.start(i)) },
            cap ? t('editor.capturing') : t('actions.change')),
          h('button', { class: 'btn small' + (m.chooser === i ? ' on' : ''), onclick: () => { m.chooser = m.chooser === i ? null : i; ui.redraw(); } }, t('editor.chooseKey')),
        ];
      } else if (st.wait !== undefined) {
        body = [
          h('input', { type: 'number', class: 'macro-wait', min: M.LIMITS.waitMin, max: M.LIMITS.waitMax, step: 10, value: st.wait,
            'aria-label': t('macro.step.wait'), oninput: (e) => { st.wait = Number(e.target.value); refresh(); } }),
          h('span', { class: 'meta' }, t('macro.ms')),
        ];
      } else {
        body = [h('input', { type: 'text', class: 'grow-input', value: st.text, maxlength: M.LIMITS.text, placeholder: t('macro.textPlaceholder'),
          'aria-label': t('macro.step.text'), oninput: (e) => { st.text = e.target.value; refresh(); } })];
      }
      return [
        h('div', { class: 'macro-step' },
          h('span', { class: 'macro-kind' }, t('macro.step.' + kind(st))),
          body,
          st.text === undefined ? h('span', { class: 'grow' }) : null, // a text field grows itself
          h('button', { class: 'btn small', disabled: i === 0, title: t('macro.up'), 'aria-label': t('macro.up'), onclick: () => move(i, -1) }, '↑'),
          h('button', { class: 'btn small', disabled: i === m.steps.length - 1, title: t('macro.down'), 'aria-label': t('macro.down'), onclick: () => move(i, 1) }, '↓'),
          h('button', { class: 'btn small', title: t('macro.remove'), 'aria-label': t('macro.remove'), onclick: () => { m.steps.splice(i, 1); m.chooser = null; ui.redraw(); } }, '✕')),
        m.chooser === i ? chooser(ui, st.keys, (combo) => { st.keys = combo; m.chooser = null; ui.redraw(); }) : null,
      ];
    };
    const full = m.steps.length >= M.LIMITS.steps;
    const add = (st, capture) => {
      m.steps.push(st);
      if (capture) opts.capture.start(m.steps.length - 1); else ui.redraw();
    };
    const box = h('div', { class: 'ed-chooser macro-editor' },
      h('div', { class: 'hint small' }, t('macro.hint')),
      m.steps.map(step),
      h('div', { class: 'row' },
        h('button', { class: 'btn small', disabled: full, onclick: () => add({ keys: '' }, true) }, t('macro.add.keys')),
        h('button', { class: 'btn small', disabled: full, onclick: () => add({ wait: 100 }) }, t('macro.add.wait')),
        h('button', { class: 'btn small', disabled: full, onclick: () => add({ text: '' }) }, t('macro.add.text'))),
      status,
      h('div', { class: 'row' }, h('button', { class: 'btn small', onclick: opts.cancel }, t('action.cancel')), save));
    refresh();
    return box;
  }

  // The state an "Open" picker starts with: on the kind of what it opens now, else the program list
  function openerState(current) {
    const url = current && current.kind === 'url';
    return { tab: current ? current.kind : 'app', apps: null, loading: false, query: '', url: url ? current.target : '', name: url ? current.name : '' };
  }

  // "Open": an installed program (with a search), another program, a file or a folder from a dialog,
  // or a web address. `o` is openerState(); o.apps is filled by opts.loadApps().
  // opts: { loadApps(), pick(kind) → Promise<open | null>, use({ kind, target, name }), cancel() }
  function opener(ui, o, opts) {
    const { h, t } = ui;
    const tabs = ['app', 'file', 'folder', 'url'].map((tab) => h('button', {
      class: 'btn small' + (o.tab === tab ? ' on' : ''), 'aria-pressed': String(o.tab === tab), onclick: () => { o.tab = tab; ui.redraw(); if (tab === 'app') opts.loadApps(); },
    }, t('open.tab.' + tab)));
    const pick = async (kind) => { const open = await opts.pick(kind); if (open) opts.use(open); };
    let body;
    if (o.tab === 'app') {
      // The search filters the list in place, so the box keeps its focus while typing
      const list = h('div', { class: 'open-apps' }, o.apps === null ? h('div', { class: 'hint small' }, t('open.loading'))
        : !o.apps.length ? h('div', { class: 'hint small' }, t('open.noApps'))
          : o.apps.map((app) => h('button', { class: 'open-app', 'data-name': fold(app.name), onclick: () => opts.use({ kind: 'app', target: app.target, name: app.name }) },
            app.icon ? h('img', { src: app.icon, alt: '' }) : h('span', { class: 'ico small' }, app.name.charAt(0).toUpperCase()), app.name)));
      const filter = () => { const q = fold(o.query.trim()); for (const el of list.querySelectorAll('.open-app')) el.hidden = !!q && !el.dataset.name.includes(q); };
      const search = h('input', { type: 'search', class: 'grow-input', placeholder: t('open.search'), value: o.query,
        oninput: (e) => { o.query = e.target.value; filter(); } });
      setTimeout(filter);
      body = [h('div', { class: 'row' }, search, ui.platform === 'win32' ? h('button', { class: 'btn small', onclick: () => pick('app') }, t('open.other')) : null),
        list, ui.platform === 'win32' ? h('div', { class: 'hint small' }, t('open.storeNote')) : null];
    } else if (o.tab === 'file' || o.tab === 'folder') {
      body = h('div', { class: 'row' }, h('button', { class: 'btn small primary', onclick: () => pick(o.tab) }, t(o.tab === 'file' ? 'open.chooseFile' : 'open.chooseFolder')));
    } else {
      const err = h('div', { class: 'hint small warn-text', hidden: true }, t('open.urlInvalid'));
      const url = h('input', { type: 'url', class: 'grow-input', placeholder: 'https://', value: o.url, 'aria-label': t('open.url'), oninput: (e) => { o.url = e.target.value; err.hidden = true; } });
      const name = h('input', { type: 'text', class: 'grow-input', maxlength: 100, placeholder: t('open.urlName'), value: o.name, 'aria-label': t('open.urlName'), oninput: (e) => { o.name = e.target.value; } });
      const go = () => {
        let ok = false;
        try { ok = ['http:', 'https:'].includes(new URL(o.url.trim()).protocol); } catch { ok = false; }
        if (!ok) { err.hidden = false; return; }
        opts.use({ kind: 'url', target: o.url.trim(), name: o.name.trim() });
      };
      body = [h('div', { class: 'row' }, url), h('div', { class: 'row' }, name, h('button', { class: 'btn small primary', onclick: go }, t('actions.use'))), err];
    }
    return h('div', { class: 'ed-chooser opener' },
      h('div', { class: 'hint small' }, t('open.hint')),
      h('div', { class: 'row' }, tabs),
      body,
      h('div', { class: 'row' }, h('button', { class: 'btn small', onclick: opts.cancel }, t('action.cancel'))));
  }

  // "Sound": one of the PC's sounds (Settings → Sounds), each with ▶ to hear it first, or a new one
  // added from here. opts: { list, current (a sound id), play(id), add() → Promise<id | null>, use(id), cancel() }
  function soundPicker(ui, opts) {
    const { h, t } = ui;
    const seconds = (s) => t('sound.seconds', { n: (Math.round(s * 10) / 10).toLocaleString(ui.locale) });
    const add = async () => { const id = await opts.add(); if (id) opts.use(id); };
    return h('div', { class: 'ed-chooser sound-picker' },
      h('div', { class: 'hint small' }, t('sound.pickHint')),
      opts.list.length ? h('div', { class: 'sound-list' }, opts.list.map((s) => h('div', { class: 'sound-item' + (opts.current === s.id ? ' current' : '') },
        h('button', { class: 'btn small', 'aria-label': t('sound.play', { name: s.name }), title: t('sound.play', { name: s.name }), onclick: () => opts.play(s.id) }, '▶'),
        h('span', { class: 'grow' }, s.name),
        h('span', { class: 'hint small' }, seconds(s.duration)),
        h('button', { class: 'btn small primary', onclick: () => opts.use(s.id) }, t('actions.use'))))) : h('div', { class: 'hint small' }, t('sound.none')),
      h('div', { class: 'row' },
        h('button', { class: 'btn small', onclick: add }, t('sound.add')),
        h('button', { class: 'btn small', onclick: opts.cancel }, t('action.cancel'))));
  }

  root.Pickers = { fold, chooser, macroEditor, openerState, opener, soundPicker };
})(this);
