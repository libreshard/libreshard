// What an action does, picked the same way in the PC window's Actions and in the shard editor: the
// macro editor, the "Open" picker, the "Sound" picker, the "Connector" picker and the key chooser. Each page keeps its own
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

  // Whether a connector's action can serve one of the shard's: a value action (a slider) goes to a
  // value action of the same sort (texts or numbers), anything else to any (a value action then
  // with a fixed value)
  const connectorServes = (a, ca) => (a.kind === 'value' ? ca.kind === 'value' && !!a.options === !!ca.options : true);

  // "Connector": the connector, one of its actions, what that action needs (from the lists the
  // connector publishes now: its scenes, its sources) and, for a button, the value it sets. `p` is
  // the picker's state: { connector, act, params, value, lists (null while loading) }.
  // opts: { connectors (installed: { id, name, enabled, manifest }), action (the shard's: { kind,
  // options }), loadLists() (after the connector changes), use(binding), cancel() }
  function connectorPicker(ui, p, opts) {
    const { h, t } = ui;
    const usable = opts.connectors.filter((c) => c.manifest.actions.some((ca) => connectorServes(opts.action, ca)));
    const c = usable.find((x) => x.id === p.connector) || null;
    const acts = c ? c.manifest.actions.filter((ca) => connectorServes(opts.action, ca)) : [];
    const ca = acts.find((x) => x.id === p.act) || null;
    const list = (name) => (p.lists && Array.isArray(p.lists[name]) ? p.lists[name] : []);
    const listSelect = (name, current, onchange) => (list(name).length || current !== undefined
      ? h('select', { onchange: (e) => onchange(e.target.value || undefined) },
        h('option', { value: '' }, t('actions.connectorPick')),
        // One picked before that the connector doesn't list now (it isn't connected) stays
        (list(name).includes(current) || current === undefined ? list(name) : [current, ...list(name)]).map((x) => h('option', { value: x, selected: x === current }, x)))
      : h('div', { class: 'hint small' }, p.lists ? t('actions.connectorNoList', { name: c.name }) : t('actions.connectorLoading')));
    // A button that goes to a value action sets a fixed value
    const fixed = ca && opts.action.kind !== 'value' && ca.kind === 'value';
    const ready = ca && (ca.params || []).every((x) => p.params[x.id]) && (!fixed || p.value !== undefined);
    const use = () => {
      const binding = { connector: c.id, action: ca.id };
      if ((ca.params || []).length) binding.params = Object.fromEntries(ca.params.map((x) => [x.id, p.params[x.id]]));
      if (fixed) binding.value = p.value;
      opts.use(binding);
    };
    const line = (label, control) => h('div', { class: 'row' }, h('label', { class: 'grow' }, label), control);
    return h('div', { class: 'ed-chooser connector-pick' },
      line(t('actions.connectorWhich'),
        h('select', { onchange: (e) => { Object.assign(p, { connector: e.target.value, act: null, params: {}, value: undefined, lists: null }); opts.loadLists(); ui.redraw(); } },
          usable.map((x) => h('option', { value: x.id, selected: x.id === p.connector }, x.name + (x.enabled ? '' : ' (' + t('actions.connectorDisabled') + ')'))))),
      c ? line(t('actions.connectorAction'),
        h('select', { onchange: (e) => { Object.assign(p, { act: e.target.value || null, params: {}, value: undefined }); ui.redraw(); } },
          h('option', { value: '' }, t('actions.connectorPick')),
          acts.map((x) => h('option', { value: x.id, selected: x.id === p.act }, x.label)))) : null,
      ca ? (ca.params || []).map((x) => line(x.label, listSelect(x.from, p.params[x.id], (val) => { p.params[x.id] = val; ui.redraw(); }))) : null,
      fixed ? line(t('actions.connectorValue'),
        ca.options ? listSelect(ca.options, p.value, (val) => { p.value = val; ui.redraw(); })
          : h('input', { type: 'number', min: ca.min, max: ca.max, step: ca.step, value: p.value ?? '',
            oninput: (e) => { const n = Number(e.target.value); p.value = e.target.value !== '' && n >= ca.min && n <= ca.max ? n : undefined; ui.redraw(); } })) : null,
      c && !c.enabled ? h('div', { class: 'hint small warn-text' }, t('actions.connectorOff', { name: c.name })) : null,
      h('div', { class: 'row' },
        h('button', { class: 'btn small', onclick: opts.cancel }, t('action.cancel')),
        h('button', { class: 'btn small primary', disabled: !ready, onclick: use }, t('actions.connectorUse'))));
  }

  // "System" (0.8.2): the PC's own targets. For a value action (a slider) the master volume and the
  // volume of a program that has sound now; for a button, muting the microphone, locking the PC,
  // muting or deafening in Discord (set up in Settings) and making an output the default. `p` is the picker's state: { apps, outputs } (null while loading).
  // opts: { action (the shard's: { kind, options }), current (its binding), load() (the lists
  // again), use(binding), cancel() }
  function systemPicker(ui, p, opts) {
    const { h, t } = ui;
    const cur = opts.current || {};
    const item = (label, on, binding, hint) => h('div', { class: 'sound-item' + (on ? ' current' : '') },
      h('span', { class: 'grow' }, label, hint ? h('span', { class: 'hint small' }, ' · ' + hint) : null),
      h('button', { class: 'btn small primary', onclick: () => opts.use(binding) }, t('actions.use')));
    const loading = (list) => (list === null ? h('div', { class: 'hint small' }, t('system.loading')) : null);
    let body;
    if (opts.action.kind === 'value') {
      body = [
        h('div', { class: 'sound-list' }, item(t('builtin.volume'), cur.builtin === 'volume', { builtin: 'volume' })),
        h('div', { class: 'hint small' }, t('system.appsHint')),
        loading(p.apps),
        p.apps && !p.apps.length ? h('div', { class: 'hint small' }, t('system.noApps')) : null,
        p.apps && p.apps.length ? h('div', { class: 'sound-list' }, p.apps.map((x) => item(x.name, cur.builtin === 'app-volume' && cur.app.exe.toLowerCase() === x.exe.toLowerCase(),
          { builtin: 'app-volume', app: { exe: x.exe, name: x.name } }, x.name.toLowerCase() === x.exe.replace(/\.exe$/i, '').toLowerCase() ? '' : x.exe))) : null,
      ];
    } else {
      body = [
        h('div', { class: 'sound-list' },
          item(t('builtin.mic-mute'), cur.builtin === 'mic-mute', { builtin: 'mic-mute' }, t('system.micHint')),
          item(t('builtin.lock'), cur.builtin === 'lock', { builtin: 'lock' }, t('system.lockHint')),
          item(t('builtin.discord-mute'), cur.builtin === 'discord-mute', { builtin: 'discord-mute' }, t('system.discordHint')),
          item(t('builtin.discord-deafen'), cur.builtin === 'discord-deafen', { builtin: 'discord-deafen' }, t('system.discordHint'))),
        h('div', { class: 'hint small' }, t('system.outputsHint')),
        loading(p.outputs),
        p.outputs && !p.outputs.length ? h('div', { class: 'hint small' }, t('system.noOutputs')) : null,
        p.outputs && p.outputs.length ? h('div', { class: 'sound-list' }, p.outputs.map((x) => item(x.name, cur.builtin === 'audio-output' && cur.device.id === x.id,
          { builtin: 'audio-output', device: { id: x.id, name: x.name } }, x.default ? t('system.inUse') : ''))) : null,
      ];
    }
    return h('div', { class: 'ed-chooser sound-picker' },
      body,
      h('div', { class: 'row' },
        h('button', { class: 'btn small', onclick: opts.load }, t('system.refresh')),
        h('button', { class: 'btn small', onclick: opts.cancel }, t('action.cancel'))));
  }

  // A MIDI binding, short: "MIDI note 60 · ch 1", "MIDI CC 7 = 127 · ch 1", "MIDI program 5 · ch 1"
  function midiLabel(t, m) {
    if (m.type === 'note') return t('midi.chip.note', { number: m.number, channel: m.channel });
    if (m.type === 'program') return t('midi.chip.program', { number: m.number, channel: m.channel });
    return t(m.value === undefined ? 'midi.chip.cc' : 'midi.chip.ccValue', { number: m.number, channel: m.channel, value: m.value });
  }

  // The MIDI picker's state for an action, from its binding (or a note on channel 1)
  const midiState = (action, current) => {
    const m = current && current.midi;
    if (m) return { type: m.type, channel: m.channel, number: m.number, value: m.value };
    return action.kind === 'value' ? { type: 'cc', channel: 1, number: 1 } : { type: 'note', channel: 1, number: 60 };
  };

  // "MIDI" (0.8.2): a note, a control change (CC) or a program change on a channel, sent to the
  // port picked in the PC's settings (Windows) or LibreShard's own port (Linux). A value action (a
  // slider) sends a CC with its value. `p` is midiState(); value is a note's velocity or a CC's
  // fixed value, 127 when left empty.
  // opts: { action (the shard's: { kind, options }), port: { choosesPort, name }, use(binding), cancel() }
  function midiPicker(ui, p, opts) {
    const { h, t } = ui;
    const slider = opts.action.kind === 'value';
    if (slider) { p.type = 'cc'; p.value = undefined; }
    const err = h('div', { class: 'hint small warn-text', hidden: true }, t('midi.invalid'));
    const field = (key, min, max, label) => h('input', {
      type: 'number', min, max, step: 1, value: p[key] ?? '', 'aria-label': label,
      oninput: (e) => { p[key] = e.target.value === '' ? undefined : Number(e.target.value); err.hidden = true; },
    });
    const line = (label, control) => h('div', { class: 'row' }, h('label', { class: 'grow' }, label), control);
    const inRange = (n, min, max) => Number.isInteger(n) && n >= min && n <= max;
    const use = () => {
      const m = { type: p.type, channel: p.channel, number: p.number };
      if (!slider && p.type !== 'program' && p.value !== undefined) m.value = p.value;
      if (!inRange(m.channel, 1, 16) || !inRange(m.number, 0, 127) || (m.value !== undefined && !inRange(m.value, 0, 127))) { err.hidden = false; return; }
      opts.use({ midi: m });
    };
    const numberLabel = t(p.type === 'note' ? 'midi.noteNumber' : p.type === 'cc' ? 'midi.ccNumber' : 'midi.programNumber');
    const valueLabel = t(p.type === 'note' ? 'midi.velocity' : 'midi.ccValue');
    const port = opts.port || {};
    return h('div', { class: 'ed-chooser midi-pick' },
      slider ? h('div', { class: 'hint small' }, t('midi.sliderHint'))
        : line(t('midi.type'), h('select', { onchange: (e) => { p.type = e.target.value; if (p.type === 'program') p.value = undefined; ui.redraw(); } },
          ['note', 'cc', 'program'].map((x) => h('option', { value: x, selected: x === p.type }, t('midi.type.' + x))))),
      line(t('midi.channel'), field('channel', 1, 16, t('midi.channel'))),
      line(numberLabel, field('number', 0, 127, numberLabel)),
      !slider && p.type !== 'program' ? [line(valueLabel, field('value', 0, 127, valueLabel)), h('div', { class: 'hint small' }, t('midi.valueHint'))] : null,
      h('div', { class: 'hint small' }, port.choosesPort ? (port.name ? t('midi.portIs', { name: port.name }) : t('midi.noPort')) : t('midi.ownPort')),
      err,
      h('div', { class: 'row' },
        h('button', { class: 'btn small', onclick: opts.cancel }, t('action.cancel')),
        h('button', { class: 'btn small primary', onclick: use }, t('actions.use'))));
  }

  root.Pickers = { fold, chooser, macroEditor, openerState, opener, soundPicker, connectorServes, connectorPicker, systemPicker, midiPicker, midiState, midiLabel };
})(this);
