// The panel editor. It owns the panel being edited and talks to the main process only through
// window.libreshardEditor (editor-preload.js): the main process validates and installs on "Save".
// The canvas is an iframe (panel-preview.html) drawn by the tablet's own code; it reports clicks and
// drags, and this page changes the panel and sends it back. Texts are always set as text.
// Buttons run the panel's actions (panel format 2, panel-format.js): each new button gets an action
// of its own, and several buttons can share one. Actions no button uses are dropped on every change.
const api = window.libreshardEditor;
const K = window.Keycodes;
const M = window.Macro;
const P = window.Pickers;

const SIZES = { landscape: [1280, 800], portrait: [800, 1280], phone: [390, 844] };
const TYPES = ['press', 'hold', 'repeat', 'toggle', 'slider', 'page', 'label'];
const KEYED = ['press', 'hold', 'repeat'];
// Buttons that work on the tablet alone (shard-base/panel.js): no action, nothing sent to the PC
const WIDGETS = ['clock', 'timer', 'stopwatch', 'counter'];

let init = null; // what the main process sent: strings, platform, icons, limits
const S = {
  id: null, meta: { name: '', icon: '', tags: [] }, panel: null, images: {},
  page: 0, sel: null, size: 'landscape', tab: 'button',
  undo: [], redo: [], saved: '', coalesce: null,
  small: [], check: null, loadWarnings: [],
  imported: null, // { report, marks, targets } after importing a Stream Deck profile, until the first save
  copyOf: null, // { name, version, kind } while editing someone else's panel, until the first save
  capture: null, // { done(combo) } while capturing a key
  custom: {}, // what the user chose on this PC for this panel's actions: { actionId: value }
  actionIds: new Set(), // every action id seen in this session (see newAction)
  // What "open" and "sound" actions were set to in this session: { actionId: { open } | { sound } }.
  // Part of the undo history; saved to the PC's action-bindings.json with the panel, never in it.
  targets: {},
  picker: null, // { action, kind: 'macro' | 'open' | 'sound' | 'connector', macro?, opener?, conn? }: the one open
  sounds: [], // the PC's sounds: [{ id, name, duration }]
  connectors: [], // the installed connectors: [{ id, name, enabled, manifest }]
  connLists: {}, // what each connector published when last asked: { id: state }
};

const $ = (id) => document.getElementById(id);

function t(key, vars = {}) {
  const s = (init && init.strings[key]) || key;
  return s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
}

// h('div', { class: 'x', onclick: fn }, 'text', child…). Strings become text nodes.
function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'value' || k === 'checked' || k === 'selected') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  return fill(el, ...children);
}
function fill(el, ...children) {
  el.replaceChildren(...children.flat(Infinity)
    .filter((c) => c !== null && c !== undefined && c !== false)
    .map((c) => (c instanceof Node ? c : String(c))));
  return el;
}

let toastTimer;
function toast(text, error = false) {
  const el = $('toast');
  el.textContent = text;
  el.className = 'toast' + (error ? ' error' : '');
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, error ? 8000 : 3500);
}

/* ---------- The panel ---------- */

const page = () => S.panel.pages[S.page];
const selected = () => (S.sel ? page().buttons.find((b) => b.id === S.sel) || null : null);
const allButtons = () => S.panel.pages.flatMap((p) => p.buttons);
const graphemes = (s, n) => [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(s)].slice(0, n).map((x) => x.segment).join('');

function freshId(prefix, used) {
  let n = 1;
  while (used.has(prefix + n)) n++;
  return prefix + n;
}
const newButtonId = () => freshId('b', new Set(allButtons().map((b) => b.id)));
const newPageId = () => freshId('p', new Set(S.panel.pages.map((p) => p.id)));

/* ---------- Actions ---------- */

const actionById = (id) => S.panel.actions.find((a) => a.id === id) || null;
// The actions a button runs and what runs each, as panel-format.js usesOf(): role "tap", "second"
// (a toggle's second tap), "long" or "double"
function usesOf(b) {
  const out = [];
  if (b.action) out.push({ id: b.action, role: 'tap' });
  if (b.actions) b.actions.forEach((id, i) => out.push({ id, role: i ? 'second' : 'tap' }));
  if (b.longAction) out.push({ id: b.longAction, role: 'long' });
  if (b.doubleAction) out.push({ id: b.doubleAction, role: 'double' });
  return out;
}
const actionsOfButton = (b) => usesOf(b).map((u) => u.id);
// A new action (doing what `from` does, if given) at the end of the list; returns its id. Its id
// was never used in this session: what the user picked on the PC for a removed action stays with it
// until the panel is saved (main then forgets it).
function newAction(from) {
  for (const x of S.panel.actions) S.actionIds.add(x.id);
  const a = { id: freshId('a', S.actionIds), default: '' };
  if (from && from.kind) { a.kind = from.kind; delete a.default; }
  if (from && (!from.kind || from.default)) a.default = JSON.parse(JSON.stringify(from.default ?? ''));
  if (from && S.targets[from.id]) S.targets[a.id] = JSON.parse(JSON.stringify(S.targets[from.id]));
  S.actionIds.add(a.id);
  S.panel.actions.push(a);
  return a.id;
}
// Drops the actions no button uses (after deleting a button, or picking another action)
function pruneActions() {
  const used = new Set(allButtons().flatMap(actionsOfButton));
  S.panel.actions = S.panel.actions.filter((a) => used.has(a.id));
}
// The buttons that run an action
const usersOf = (id) => allButtons().filter((b) => actionsOfButton(b).includes(id));
// A value action that sets the master volume, for a new slider
const VOLUME = { kind: 'value', default: { builtin: 'volume' } };
// Live data in a button's text (and the % after it), as panel-format.js LIVE_NAME: left out of an action's name
const LIVE_TEXT = /\{(volume|cpu|ram|gpu|media\.title|media\.artist|app)\}%?/g;
// An action's name when it has no label of its own: like actionLabels() in panel-format.js, the
// text of the first button that runs it, else its keys, else what kind of action it is
function autoName(a) {
  for (const b of allButtons()) {
    const use = usesOf(b).find((u) => u.id === a.id);
    if (!use) continue;
    const text = (use.role === 'second' ? (b.alt && b.alt.label) || b.label : b.label || '').replace(LIVE_TEXT, ' ').replace(/\s+/g, ' ').trim();
    // Only symbols left ("{volume}%"): the action is named after what it is
    const label = /[\p{L}\p{N}]/u.test(text) ? text : '';
    if (!label) continue;
    return use.role === 'long' ? t('editor.nameLong', { label }) : use.role === 'double' ? t('editor.nameDouble', { label }) : label;
  }
  if (typeof a.default === 'string') return a.default ? K.label(a.default, init.platform) : '';
  if (a.default && a.default.connector) return connectorDoes(a.default);
  if (a.kind === 'value') return t('editor.type.slider');
  return a.default ? 'Macro' : a.kind ? t('editor.kind.' + a.kind) : '';
}
const actionName = (a) => a.label || autoName(a) || t('editor.actionUnnamed');
// What an action is set to: keys, a macro, a connector's action, (for "open" and "sound") what it
// opens or plays, picked in this session or before on this PC (`custom`), or a value it sets (a slider's)
const kindOf = (a) => (a.kind === 'open' || a.kind === 'sound' || a.kind === 'value' ? a.kind
  : a.default && a.default.connector ? 'connector' : a.default && a.default.builtin ? 'system' : a.default && a.default.midi ? 'midi'
    : a.default && a.default.macro ? 'macro' : 'keys');
// One of the PC's own targets (0.8.2), short: "Mute the microphone", "Output: Headphones"
const builtinDoes = (d) => t('builtin.' + d.builtin, { name: (d.app || d.device || {}).name });
// The PC's own targets whose actions light a button by their state (actions.js STATEFUL_BUILTINS)
const STATEFUL = ['app-volume', 'audio-output', 'mic-mute', 'discord-mute', 'discord-deafen'];
// A connector's action, short: "OBS Studio: Scene · Gaming", by the installed connector's names
const connectorById = (id) => S.connectors.find((c) => c.id === id) || null;
function connectorDoes(d) {
  const c = connectorById(d.connector);
  const ca = c && c.manifest.actions.find((x) => x.id === d.action);
  const extra = [...Object.values(d.params || {}), ...(d.value !== undefined ? [String(d.value)] : [])];
  return `${c ? c.name : d.connector}: ${ca ? ca.label : d.action}${extra.length ? ' · ' + extra.join(' · ') : ''}`;
}
const soundName = (id) => (S.sounds.find((x) => x.id === id) || {}).name || '';
// { none: true } (here or in the Actions window): left unassigned on purpose, to pick later
function targetOf(a) {
  const picked = S.targets[a.id];
  const custom = S.custom[a.id];
  if ((a.kind === 'open' || a.kind === 'sound') && ((picked && picked.none) || (!picked && custom && custom.none))) {
    return { name: t('editor.unassigned'), none: true };
  }
  if (a.kind === 'open') {
    if (picked && picked.open) return { name: picked.open.name || picked.open.target, detail: picked.open.target };
    if (custom && custom.open) return { name: custom.open };
  }
  if (a.kind === 'sound') {
    const id = (picked && picked.sound) || (custom && custom.sound);
    if (id) return { name: soundName(id) || t('sound.missing'), id };
  }
  return null;
}
// What an action does, short: its keys, "Macro", ↗ and what it opens, ♪ and the sound, or what
// a slider sets
function actionDoes(a) {
  if (a.default && a.default.connector) return connectorDoes(a.default);
  if (a.default && a.default.builtin) return builtinDoes(a.default);
  if (a.default && a.default.midi) return P.midiLabel(t, a.default.midi);
  if (a.kind === 'value') return t('editor.unassigned');
  if (a.kind === 'open' || a.kind === 'sound') {
    const target = targetOf(a);
    return (a.kind === 'open' ? '↗' : '♪') + (target ? ' ' + target.name : '');
  }
  if (a.default && a.default.macro) return t('macro.chip', { count: a.default.macro.length });
  return a.default ? K.label(a.default, init.platform) : t('editor.noKey');
}
// Whether an action can run: it has keys or a macro, or something to open or play
const ready = (a) => !!a && (a.kind === 'open' || a.kind === 'sound' ? !!targetOf(a) : !!a.default);
// Which actions a button of `type` can run: sliders set values; the rest never do, and hold and
// repeat buttons only press keys
const fitsType = (a, type) => (type === 'slider' ? kindOf(a) === 'value' : ['hold', 'repeat'].includes(type) ? kindOf(a) === 'keys' : kindOf(a) !== 'value');

// Whether a rectangle is inside the grid and free on the current page (ignoring button `id`)
function fits(col, row, w, h, id, p = page()) {
  const { cols, rows } = S.panel.grid;
  if (col < 0 || row < 0 || col + w > cols || row + h > rows) return false;
  return !p.buttons.some((b) => b.id !== id && col < b.col + b.w && b.col < col + w && row < b.row + b.h && b.row < row + h);
}

// A button that can't do anything yet: saving is refused until it can
const incomplete = (b) => ((KEYED.includes(b.type) || b.type === 'toggle' || b.type === 'slider') && !actionsOfButton(b).every((id) => ready(actionById(id)))) ||
  (b.type === 'toggle' && (!b.actions || b.actions.length !== 2)) ||
  (b.type === 'page' && !b.page);

// Every key the panel's actions press by default (macro steps too)
function keysInUse() {
  const keys = new Set();
  for (const a of S.panel.actions) {
    if (typeof a.default === 'string' && a.default) keys.add(a.default);
    else if (a.default && a.default.macro) a.default.macro.forEach((st) => st.keys && keys.add(st.keys));
  }
  return [...keys];
}

/* ---------- Changes, undo and redo ---------- */

const snapshot = () => JSON.stringify({ panel: S.panel, meta: S.meta, targets: S.targets });

// Applies fn to the panel as one undo step. Edits with the same `coalesce` key in a row (typing in
// one field) make a single step.
function change(fn, { coalesce = null, props = true, pages = true } = {}) {
  const before = snapshot();
  fn();
  pruneActions();
  if (snapshot() === before) return;
  if (!coalesce || coalesce !== S.coalesce) {
    S.undo.push(before);
    if (S.undo.length > 200) S.undo.shift();
  }
  S.coalesce = coalesce;
  S.redo = [];
  render({ props, pages });
}

function restore(snap) {
  const s = JSON.parse(snap);
  S.panel = s.panel;
  S.meta = s.meta;
  S.targets = s.targets || {};
  S.picker = null;
  S.page = Math.min(S.page, S.panel.pages.length - 1);
  if (!selected()) S.sel = null;
  S.coalesce = null;
  render();
}
function undo() { if (S.undo.length) { S.redo.push(snapshot()); restore(S.undo.pop()); } }
function redo() { if (S.redo.length) { S.undo.push(snapshot()); restore(S.redo.pop()); } }

/* ---------- Rendering ---------- */

function render({ props = true, pages = true } = {}) {
  const dirty = snapshot() !== S.saved;
  api.setDirty(dirty);
  document.title = `${S.meta.name || t('editor.untitled')}${dirty ? ' •' : ''} · ${t('editor.windowTitle')}`;
  if (document.activeElement !== $('name')) $('name').value = S.meta.name;
  if (document.activeElement !== $('icon')) $('icon').value = S.meta.icon;
  $('cols').value = S.panel.grid.cols;
  $('rows').value = S.panel.grid.rows;
  $('pageBar').checked = S.panel.pageBar !== false;
  $('undo').disabled = !S.undo.length;
  $('redo').disabled = !S.redo.length;
  $('save').textContent = S.copyOf ? t('editor.saveCopy') : t('action.save');
  if (pages) renderPages();
  renderTags();
  if (props) renderProps();
  sendPreview();
  scheduleCheck();
  renderWarnings();
}

// The shard's categories (manifest "tags"), which the tablet's menu filters by: up to init.maxTags
// from init.tags. Once that many are on, the rest can't be ticked.
function renderTags() {
  const tags = S.meta.tags || [];
  const full = tags.length >= init.maxTags;
  fill($('tags'), init.tags.map((tag) => {
    const on = tags.includes(tag);
    return h('label', { class: 'ed-check' },
      h('input', {
        type: 'checkbox', checked: on, disabled: !on && full,
        onchange: (e) => change(() => {
          S.meta.tags = e.target.checked ? [...tags, tag] : tags.filter((x) => x !== tag);
        }, { props: false, pages: false }),
      }),
      ' ', t('gallery.tag.' + tag));
  }));
}

function sendPreview() {
  const frame = $('preview');
  if (!frame.contentWindow || !S.previewReady || !S.panel) return;
  frame.contentWindow.postMessage({
    t: 'render', panel: S.panel, name: S.meta.name, images: S.images, page: page().id, selected: S.sel, marks: importMarks(),
    // "Open" and "sound" actions with nothing picked yet: their buttons are marked like a missing key
    unready: S.panel.actions.filter((a) => (a.kind === 'open' || a.kind === 'sound') && !ready(a)).map((a) => a.id),
  }, '*');
}

// The iframe is drawn at the device's size and scaled down to fit the stage
function layoutPreview() {
  const [w, h] = SIZES[S.size];
  const stage = $('stage');
  const scale = Math.min((stage.clientWidth - 24) / w, (stage.clientHeight - 24) / h, 1);
  const frame = $('preview');
  frame.style.width = w + 'px';
  frame.style.height = h + 'px';
  frame.style.transform = `scale(${scale})`;
  $('frameBox').style.width = Math.round(w * scale) + 'px';
  $('frameBox').style.height = Math.round(h * scale) + 'px';
}

function renderPages() {
  const pages = S.panel.pages;
  fill($('pages'), pages.map((p, i) => h('div', { class: 'ed-page' + (i === S.page ? ' on' : '') },
    h('input', {
      value: p.name, maxlength: '60', 'aria-label': t('editor.pageNameLabel'),
      onfocus: () => selectPage(i),
      oninput: (e) => change(() => { p.name = e.target.value; }, { coalesce: 'page-name:' + p.id, props: false, pages: false }),
      onchange: (e) => change(() => { p.name = e.target.value.trim() || t('editor.pageName', { n: i + 1 }); }),
    }),
    h('span', { class: 'ed-count' }, String(p.buttons.length)),
    h('button', { class: 'icon-btn', title: t('editor.pageUp'), 'aria-label': t('editor.pageUp'), disabled: i === 0, onclick: () => movePage(i, -1) }, '↑'),
    h('button', { class: 'icon-btn', title: t('editor.pageDown'), 'aria-label': t('editor.pageDown'), disabled: i === pages.length - 1, onclick: () => movePage(i, 1) }, '↓'),
    h('button', { class: 'icon-btn', title: t('editor.pageDelete'), 'aria-label': t('editor.pageDelete'), disabled: pages.length === 1, onclick: () => deletePage(i) }, '✕'))));
  $('addPage').disabled = pages.length >= init.limits.pages;
}

function selectPage(i) {
  if (i === S.page) return;
  S.page = i;
  S.sel = null;
  render();
}

function addPage() {
  change(() => {
    S.panel.pages.push({ id: newPageId(), name: t('editor.pageName', { n: S.panel.pages.length + 1 }), layout: 'grid', buttons: [] });
    S.page = S.panel.pages.length - 1;
    S.sel = null;
  });
}

function movePage(i, d) {
  change(() => {
    const pages = S.panel.pages;
    [pages[i], pages[i + d]] = [pages[i + d], pages[i]];
    if (S.page === i) S.page = i + d; else if (S.page === i + d) S.page = i;
  });
}

function deletePage(i) {
  const p = S.panel.pages[i];
  if (p.buttons.length && !confirm(t('editor.pageDeleteConfirm', { name: p.name, count: p.buttons.length }))) return;
  change(() => {
    S.panel.pages.splice(i, 1);
    // Buttons that opened it now need another page
    for (const b of allButtons()) if (b.type === 'page' && b.page === p.id) b.page = '';
    S.page = Math.min(S.page, S.panel.pages.length - 1);
    S.sel = null;
  });
}

/* ---------- Buttons ---------- */

function createButton(col, row) {
  change(() => {
    const b = { id: newButtonId(), col, row, w: 1, h: 1, type: 'press', action: newAction() };
    page().buttons.push(b);
    S.sel = b.id;
    S.tab = 'button';
  });
}

function deleteButton() {
  const b = selected();
  if (!b) return;
  change(() => {
    const p = page();
    p.buttons.splice(p.buttons.indexOf(b), 1);
    S.sel = null;
  });
}

// A copy in the first free place of the same size, scanning row by row. The copy gets actions of
// its own with the same keys: changing one button's keys doesn't change the other's.
function duplicateButton() {
  const b = selected();
  if (!b) return;
  const { cols, rows } = S.panel.grid;
  for (let row = 0; row + b.h <= rows; row++) {
    for (let col = 0; col + b.w <= cols; col++) {
      if (!fits(col, row, b.w, b.h, null)) continue;
      change(() => {
        const copy = { ...JSON.parse(JSON.stringify(b)), id: newButtonId(), col, row };
        if (copy.action) copy.action = newAction(actionById(copy.action));
        if (copy.actions) copy.actions = copy.actions.map((id) => newAction(actionById(id)));
        if (copy.longAction) copy.longAction = newAction(actionById(copy.longAction));
        if (copy.doubleAction) copy.doubleAction = newAction(actionById(copy.doubleAction));
        page().buttons.push(copy);
        S.sel = copy.id;
      });
      return;
    }
  }
  toast(t('editor.noRoom'), true);
}

function moveSelected(dc, dr) {
  const b = selected();
  if (!b || !fits(b.col + dc, b.row + dr, b.w, b.h, b.id)) return;
  change(() => { b.col += dc; b.row += dr; }, { coalesce: 'move:' + b.id });
}

// The button's first action stays across types (a press that becomes a toggle keeps it as the
// first tap); one it no longer runs is dropped, unless another button runs it too.
function setType(b, type) {
  change(() => {
    // Hold and repeat buttons only press keys, and only sliders set values: an action this type
    // can't run stays with the other buttons that run it, and this one gets a new one
    const first = actionsOfButton(b)[0];
    const keeps = first && fitsType(actionById(first), type);
    b.type = type;
    delete b.action; delete b.actions; delete b.repeat; delete b.page; delete b.longAction; delete b.doubleAction;
    delete b.hours; delete b.seconds; delete b.duration; delete b.step; delete b.onLong;
    // The note of an imported button says why it had no action: once it has one, it's out of date
    if (type !== 'none') delete b.note;
    if (!KEYED.includes(type) && type !== 'toggle') delete b.tapSound;
    if (type !== 'toggle') delete b.alt;
    if (KEYED.includes(type)) b.action = keeps ? first : newAction();
    // A new slider sets the master volume and shows it
    if (type === 'slider') { b.action = keeps ? first : newAction(VOLUME); if (!b.label) b.label = '{volume}%'; }
    if (type === 'repeat') b.repeat = 100;
    if (type === 'toggle') { b.actions = [keeps ? first : newAction(), newAction()]; b.alt = {}; }
    if (type === 'page') b.page = S.panel.pages.find((p) => p.id !== page().id)?.id || 'back';
    if (type === 'timer') b.duration = 300;
    if (type === 'counter') b.step = 1;
  });
}

// Changes the grid size, removing (after asking) the buttons that wouldn't fit any more
function setGrid(cols, rows) {
  const max = init.limits.grid;
  cols = Math.max(1, Math.min(max, Math.round(cols) || 1));
  rows = Math.max(1, Math.min(max, Math.round(rows) || 1));
  const out = allButtons().filter((b) => b.col + b.w > cols || b.row + b.h > rows);
  if (out.length && !confirm(t('editor.gridShrink', { count: out.length }))) { render(); return; }
  change(() => {
    S.panel.grid = { cols, rows };
    for (const p of S.panel.pages) p.buttons = p.buttons.filter((b) => !out.includes(b));
    if (!selected()) S.sel = null;
  });
}

/* ---------- Choosing keys ---------- */

// A combo: modifiers, then one or more keys pressed in order (Alt + Num 1 + Num 6 + Num 4 is a
// Windows Alt code). "Choose…" has a select per key plus an empty one to add another. `slot` tells
// apart two key fields of one button (a toggle's two actions).
function keyField(value, onChange, labelKey, slot = labelKey) {
  const capturing = S.capture && S.capture.field === slot;
  const shown = capturing && S.capture.preview ? S.capture.preview : value;
  const { mods, keys } = K.split(value);
  const checks = K.MODIFIERS.map((m) => h('input', { type: 'checkbox', checked: mods.includes(m), onchange: () => apply() }));
  const keyOptions = (selected) => Object.entries(K.GROUPS).map(([group, names]) => h('optgroup', { label: t('keys.group.' + group) },
    names.map((n) => h('option', { value: n, selected: n === selected }, K.label(n, init.platform)))));
  const selects = keys.map((k) => h('select', { onchange: () => apply(), 'aria-label': t('editor.key') },
    h('option', { value: '' }, t('editor.removeKey')), keyOptions(k)));
  if (keys.length < K.MAX_KEYS) {
    selects.push(h('select', { onchange: () => apply(), 'aria-label': t('editor.addKey') },
      h('option', { value: '', selected: true }, keys.length ? t('editor.addKey') : t('editor.noMainKey')), keyOptions(null)));
  }
  function apply() {
    const combo = K.join(K.MODIFIERS.filter((m, i) => checks[i].checked), selects.map((s) => s.value));
    if (combo.length > K.MAX_LENGTH) { toast(t('editor.comboTooLong'), true); renderProps(); return; }
    onChange(combo);
  }
  const where = S.sel + ':' + slot; // the chooser stays open while its button is the one shown
  const open = S.chooser === where;
  return h('div', { class: 'ed-keyfield' },
    h('div', { class: 'label' }, t(labelKey)),
    h('div', { class: 'ed-keyrow' },
      h('span', { class: 'key' + (shown ? '' : ' empty') }, shown ? K.label(shown, init.platform) : t('editor.noKey')),
      h('button', {
        class: 'btn small' + (capturing ? ' primary' : ''),
        onclick: () => (capturing ? stopCapture() : startCapture(slot, onChange)),
      }, capturing ? t('editor.capturing') : t('editor.capture')),
      h('button', { class: 'btn small' + (open ? ' on' : ''), onclick: () => { S.chooser = open ? null : where; renderProps(); } }, t('editor.chooseKey'))),
    open ? h('div', { class: 'ed-chooser' },
      h('div', { class: 'row' }, K.MODIFIERS.map((m, i) => h('label', { class: 'ed-check' }, checks[i], ' ', K.label(m, init.platform)))),
      selects) : null,
    capturing ? h('div', { class: 'hint small' }, t('editor.captureHint')) : null);
}

// "Capture" collects the keys pressed until every key is released: modifiers, then the other keys
// in the order they went down (no repeats). A modifier alone also counts (to hold Shift, say).
function startCapture(field, done) {
  S.capture = { field, done, mods: [], keys: [], down: new Set(), preview: '' };
  renderProps();
  // The current layout's map, asked anew each time: the user may have switched layouts since
  refreshLayout();
}
let layoutMap = null;
function refreshLayout() {
  if (navigator.keyboard && navigator.keyboard.getLayoutMap) {
    navigator.keyboard.getLayoutMap().then((m) => { layoutMap = m; }).catch(() => {});
  }
}
function stopCapture() {
  S.capture = null;
  renderProps();
}
// Ends the capture with a combo. The properties are always drawn again: capturing the combo the
// button already had changes nothing in the panel, so change() alone wouldn't redraw them and the
// button would stay on "Press the keys…" with the capture already over.
function finishCapture(combo) {
  const { done } = S.capture;
  S.capture = null;
  done(combo);
  renderProps();
}
const MODIFIER_FLAGS = { ctrl: 'ctrlKey', shift: 'shiftKey', alt: 'altKey', win: 'metaKey' };
window.addEventListener('keydown', (e) => {
  const c = S.capture;
  if (!c) return;
  e.preventDefault();
  e.stopPropagation();
  if (e.repeat) return;
  const r = K.fromEvent(e, init.platform, layoutMap);
  if (r.unknown) { stopCapture(); toast(t('editor.keyUnknown', { key: r.unknown }), true); return; }
  const got = r.modifier !== undefined ? { mods: r.mods, keys: [] } : K.split(r.combo);
  for (const m of got.mods) if (!c.mods.includes(m)) c.mods.push(m);
  for (const k of got.keys) if (!c.keys.includes(k) && c.keys.length < K.MAX_KEYS) c.keys.push(k);
  c.down.add(e.code);
  const combo = K.join(c.mods, c.keys);
  if (combo.length > K.MAX_LENGTH) { stopCapture(); toast(t('editor.comboTooLong'), true); return; }
  c.preview = combo;
  renderProps();
}, true);
window.addEventListener('keyup', (e) => {
  const c = S.capture;
  if (!c) return;
  e.preventDefault();
  c.down.delete(e.code);
  // A modifier whose release the system kept (Win often) still ends the capture once it's up
  for (const code of [...c.down]) {
    const m = K.fromEvent({ code, key: '' }, init.platform).modifier;
    if (m && !e[MODIFIER_FLAGS[m]]) c.down.delete(code);
  }
  if (!c.down.size && (c.mods.length || c.keys.length)) finishCapture(K.join(c.mods, c.keys));
}, true);
window.addEventListener('blur', () => { if (S.capture) stopCapture(); });

/* ---------- Properties of the selected button ---------- */

const field = (labelKey, control, hint) => h('div', { class: 'ed-prop' },
  h('label', null, t(labelKey)), control, hint ? h('div', { class: 'hint small' }, hint) : null);

function colorField(labelKey, obj, prop, fallback) {
  const on = !!obj[prop];
  return h('div', { class: 'ed-prop ed-color' },
    h('label', { class: 'ed-check' },
      h('input', { type: 'checkbox', checked: on, onchange: (e) => change(() => { if (e.target.checked) obj[prop] = fallback; else delete obj[prop]; }) }),
      ' ', t(labelKey)),
    on ? h('input', { type: 'color', value: obj[prop], oninput: (e) => change(() => { obj[prop] = e.target.value; }, { coalesce: 'color:' + prop, props: false }) }) : null);
}

function iconImg(name, color = '#e6f1fa') {
  const body = init.icons[name] || '';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${body.replace(/#000/g, color)}</svg>`;
  return h('img', { src: 'data:image/svg+xml,' + encodeURIComponent(svg), alt: '' });
}

// Turns an image file into one of the panel's images and returns its name ("images/<hash>.png").
// This sandboxed page decodes it (Chromium reads PNG, JPEG, WebP and a GIF's first frame) and
// shrinks it to 288 px; the main process checks the PNG, encodes it again and keeps it in the draft.
async function addImageFile(file, use = 'icon') {
  if (file.size > 20 * 1024 * 1024) throw new Error(t('editor.imageTooBig'));
  let bitmap;
  try { bitmap = await createImageBitmap(file); } catch { throw new Error(t('editor.imageInvalid')); }
  const max = { button: init.limits.buttonImage, background: init.limits.background }[use] || init.limits.image;
  const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)));
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const png = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
  const r = await api.addImage(png, use);
  if (!r || r.ok === false) throw new Error(((r && r.errors) || [t('editor.imageInvalid')]).join('\n'));
  S.images[r.file] = r.url;
  return r.file;
}

// Lets the user pick an image file; resolves with its name in the panel, or null
function pickImage(use = 'icon') {
  return new Promise((resolve) => {
    const input = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif' });
    input.addEventListener('cancel', () => resolve(null));
    input.addEventListener('change', () => {
      const file = input.files && input.files[0];
      if (!file) { resolve(null); return; }
      addImageFile(file, use).then(resolve, (e) => { toast(e.message, true); resolve(null); });
    });
    input.click();
  });
}

// Icon of a button or of a toggle's second state: none, one of LibreShard's, an emoji or an image
function iconField(obj) {
  const icon = obj.icon;
  const kind = icon ? icon.kind : 'none';
  const set = (v) => change(() => { if (v) obj.icon = v; else delete obj.icon; });
  const chooseImage = async () => { const file = await pickImage(); if (file) set({ kind: 'image', file }); };
  const tabs = h('div', { class: 'ed-seg' }, ['none', 'builtin', 'emoji', 'image'].map((k) => h('button', {
    class: 'btn small' + (kind === k ? ' on' : ''),
    onclick: () => {
      if (k === kind) return;
      if (k === 'image') chooseImage();
      else set(k === 'none' ? null : k === 'builtin' ? { kind: 'builtin', name: Object.keys(init.icons)[0] } : { kind: 'emoji', text: '⭐' });
    },
  }, t('editor.icon.' + k))));
  let body = null;
  if (kind === 'builtin') {
    body = h('div', { class: 'ed-icons' }, Object.keys(init.icons).map((name) => h('button', {
      class: 'ed-iconbtn' + (icon.name === name ? ' on' : ''), title: name, 'aria-label': name,
      onclick: () => set({ kind: 'builtin', name }),
    }, iconImg(name))));
  } else if (kind === 'emoji') {
    body = h('input', {
      class: 'ed-emoji', value: icon.text, 'aria-label': t('editor.icon.emoji'),
      oninput: (e) => { const text = graphemes(e.target.value.trim(), 2); if (text) change(() => { obj.icon = { kind: 'emoji', text }; }, { coalesce: 'emoji', props: false }); },
    });
  } else if (kind === 'image') {
    body = [
      h('div', { class: 'row' },
        S.images[icon.file] ? h('img', { class: 'ed-thumb', src: S.images[icon.file], alt: '' }) : null,
        h('button', { class: 'btn small', onclick: chooseImage }, t('editor.icon.changeImage')),
        h('button', { class: 'btn small', onclick: () => set(null) }, t('editor.icon.removeImage'))),
      h('div', { class: 'hint small' }, t('editor.imageHint')),
    ];
  }
  return h('div', { class: 'ed-prop' }, h('label', null, t('editor.icon')), tabs, body);
}

// What a text can show: the PC's live data, and what the installed connectors publish
function liveHint() {
  const tokens = S.connectors.flatMap((c) => (c.manifest.state || []).filter((s) => s.type !== 'list').slice(0, 3).map((s) => `{${c.id}.${s.id}}`)).slice(0, 6);
  return t('editor.liveHint') + (tokens.length ? ' ' + t('editor.connectorTokens', { tokens: tokens.join(', ') }) : '');
}

function lookFields(obj, prefix) {
  return [
    field('editor.label', h('textarea', {
      rows: '2', maxlength: String(init.limits.text), value: obj.label || '',
      oninput: (e) => change(() => { if (e.target.value.trim()) obj.label = e.target.value; else delete obj.label; }, { coalesce: prefix + 'label', props: false }),
    }), liveHint()),
    iconField(obj),
    colorField('editor.buttonColor', obj, 'color', '#1a3150'),
    bgImageField(obj),
    colorField('editor.textColor', obj, 'textColor', '#e6eef7'),
  ];
}

// An image that covers the whole button, under its icon and text (up to 640 px)
function bgImageField(obj) {
  const choose = async () => { const file = await pickImage('button'); if (file) change(() => { obj.bgImage = file; }); };
  return h('div', { class: 'ed-prop' },
    h('label', null, t('editor.bgImage')),
    obj.bgImage
      ? h('div', { class: 'row' },
        S.images[obj.bgImage] ? h('img', { class: 'ed-thumb cover', src: S.images[obj.bgImage], alt: '' }) : null,
        h('button', { class: 'btn small', onclick: choose }, t('editor.icon.changeImage')),
        h('button', { class: 'btn small', onclick: () => change(() => { delete obj.bgImage; }) }, t('editor.icon.removeImage')))
      : h('div', { class: 'row' }, h('button', { class: 'btn small', onclick: choose }, t('editor.icon.pickImage'))));
}

/* ---------- The panel's look ("Look" tab) ---------- */

const THEMES = window.LS_THEMES;
const look = () => THEMES.resolve(S.panel.style);

// Changes the panel's own style settings (the ones over its theme); empty groups are dropped
function setStyle(fn, opts) {
  change(() => {
    const s = S.panel.style || (S.panel.style = {});
    fn(s);
    for (const k of ['button', 'tabs', 'text']) if (s[k] && !Object.keys(s[k]).length) delete s[k];
    if (!Object.keys(s).length) delete S.panel.style;
  }, opts);
}
const setGroup = (group, key, value, opts) => setStyle((s) => {
  const g = s[group] || (s[group] = {});
  if (value === undefined) delete g[key]; else g[key] = value;
}, opts);

// The color the panel's text sits on: the buttons', or the background's when buttons have no fill
function textBackdrop(st) {
  if (st.button.fill !== 'none') return st.button.color;
  const bg = st.background;
  return bg?.kind === 'color' ? bg.color : bg?.kind === 'gradient' ? bg.colors[0] : null;
}
function lowContrast() {
  const st = look().style;
  const under = textBackdrop(st);
  return under && THEMES.contrast(st.text.color, under) < 4.5 ? THEMES.contrast(st.text.color, under) : 0;
}

// A small picture of a theme: its background and three buttons
function themeThumb(name) {
  const st = THEMES.resolve({ theme: name }).style;
  const box = h('div', { class: 'ed-theme-thumb' });
  const bg = st.background;
  box.style.background = bg?.kind === 'color' ? bg.color : bg?.kind === 'gradient' ? `linear-gradient(160deg, ${bg.colors[0]}, ${bg.colors[1]})`
    : 'radial-gradient(110% 80% at 100% 0%, #133452 0%, transparent 60%), #0d1b2a';
  for (let i = 0; i < 3; i++) {
    const b = h('span');
    b.style.background = st.button.fill === 'none' ? 'transparent' : st.button.color;
    b.style.border = `${Math.min(2, st.button.border)}px solid ${st.button.borderColor}`;
    b.style.borderRadius = Math.round(st.button.radius / 4) + 'px';
    b.style.color = st.text.color;
    b.textContent = 'A';
    box.append(b);
  }
  return box;
}

function renderLook(box) {
  const own = S.panel.style || {};
  const st = look().style;
  const b = st.button;
  const tb = st.tabs;
  const pick = (label, value, options, onchange) => h('div', { class: 'ed-prop ed-row2' }, h('label', null, t(label)),
    h('select', { onchange: (e) => onchange(e.target.value) }, options.map(([v, l]) => h('option', { value: v, selected: v === value }, t(l)))));
  const colorInput = (value, set) => h('input', { type: 'color', value, oninput: (e) => set(e.target.value, { coalesce: 'look-color', props: false }), onchange: (e) => { set(e.target.value); renderProps(); } });
  const range = (label, value, min, max, set) => h('div', { class: 'ed-prop ed-row2' }, h('label', null, t(label)),
    h('span', { class: 'row' },
      h('input', { type: 'range', min: String(min), max: String(max), value: String(value), oninput: (e) => { e.target.nextSibling.textContent = e.target.value; set(Number(e.target.value), { coalesce: 'look-range-' + label, props: false }); }, onchange: (e) => { set(Number(e.target.value)); renderProps(); } }),
      h('span', { class: 'ed-count' }, String(value))));

  // Background
  const bg = own.background;
  const bgKind = bg ? bg.kind : 'theme';
  const bgBody = [];
  if (bgKind === 'color') bgBody.push(h('div', { class: 'ed-prop ed-row2' }, h('label', null, t('look.color')), colorInput(bg.color, (v, o) => setStyle((s) => { s.background = { kind: 'color', color: v }; }, o))));
  if (bgKind === 'gradient') {
    bgBody.push(h('div', { class: 'ed-prop ed-row2' }, h('label', null, t('look.colors')), h('span', { class: 'row' },
      colorInput(bg.colors[0], (v, o) => setStyle((s) => { s.background = { kind: 'gradient', colors: [v, s.background.colors[1]] }; }, o)),
      colorInput(bg.colors[1], (v, o) => setStyle((s) => { s.background = { kind: 'gradient', colors: [s.background.colors[0], v] }; }, o)))));
  }
  if (bgKind === 'image') {
    bgBody.push(h('div', { class: 'row' },
      S.images[bg.file] ? h('img', { class: 'ed-thumb cover', src: S.images[bg.file], alt: '' }) : null,
      h('button', { class: 'btn small', onclick: () => chooseBackground() }, t('editor.icon.changeImage'))));
    bgBody.push(range('look.dim', bg.dim || 0, 0, 80, (v, o) => setStyle((s) => { s.background = { ...s.background, dim: v }; if (!v) delete s.background.dim; }, o)));
  }
  async function chooseBackground() {
    const file = await pickImage('background');
    if (file) setStyle((s) => { s.background = { kind: 'image', file, dim: (s.background && s.background.dim) || 40 }; });
  }
  const setBgKind = (kind) => {
    if (kind === 'image') { chooseBackground(); renderProps(); return; }
    setStyle((s) => {
      const base = textBackdrop(st) || '#0d1b2a';
      if (kind === 'theme') delete s.background;
      else if (kind === 'color') s.background = { kind: 'color', color: st.background?.kind === 'color' ? st.background.color : '#0d1b2a' };
      else s.background = { kind: 'gradient', colors: st.background?.kind === 'gradient' ? st.background.colors : ['#0d1b2a', base] };
    });
  };

  const contrast = lowContrast();
  const custom = Object.keys(own).some((k) => k !== 'theme');
  fill(box,
    h('h2', null, t('look.theme')),
    h('div', { class: 'ed-themes' }, THEMES.NAMES.map((name) => h('button', {
      class: 'ed-theme' + (st.theme === name ? ' on' : ''),
      onclick: () => setStyle((s) => { for (const k of Object.keys(s)) delete s[k]; if (name !== 'libreshard') s.theme = name; }),
    }, themeThumb(name), h('span', null, t('theme.' + name))))),
    h('div', { class: 'hint small' }, t('look.themeHint')),
    custom ? h('button', { class: 'btn small', onclick: () => setStyle((s) => { for (const k of Object.keys(s)) if (k !== 'theme') delete s[k]; }) }, t('look.reset')) : null,
    contrast ? h('div', { class: 'warnbox warn' }, t('look.contrast', { ratio: contrast.toFixed(1) })) : null,

    h('h2', null, t('look.background')),
    pick('look.kind', bgKind, [['theme', 'look.bg.theme'], ['color', 'look.bg.color'], ['gradient', 'look.bg.gradient'], ['image', 'look.bg.image']], setBgKind),
    bgBody,

    h('h2', null, t('look.buttons')),
    range('look.radius', b.radius, 0, 40, (v, o) => setGroup('button', 'radius', v, o)),
    range('look.border', b.border, 0, 4, (v, o) => setGroup('button', 'border', v, o)),
    b.border ? h('div', { class: 'ed-prop ed-row2' }, h('label', null, t('look.borderColor')), colorInput(b.borderColor, (v, o) => setGroup('button', 'borderColor', v, o))) : null,
    pick('look.fill', b.fill, [['gradient', 'look.fill.gradient'], ['flat', 'look.fill.flat'], ['none', 'look.fill.none']], (v) => setGroup('button', 'fill', v)),
    b.fill !== 'none' ? h('div', { class: 'ed-prop ed-row2' }, h('label', null, t('look.buttonColor')), colorInput(b.color, (v, o) => setGroup('button', 'color', v, o))) : null,
    h('div', { class: 'ed-prop ed-row2' }, h('label', null, t('look.activeColor')), colorInput(b.activeColor, (v, o) => setGroup('button', 'activeColor', v, o))),
    h('label', { class: 'ed-check' }, h('input', { type: 'checkbox', checked: b.shadow, onchange: (e) => setGroup('button', 'shadow', e.target.checked) }), ' ', t('look.shadow')),
    pick('look.imageFit', b.imageFit, [['inset', 'look.imageFit.inset'], ['bleed', 'look.imageFit.bleed']], (v) => setGroup('button', 'imageFit', v)),
    h('h2', null, t('look.tabs')),
    S.panel.pages.length < 2 || S.panel.pageBar === false ? h('div', { class: 'hint small' }, t('look.tabsHidden')) : null,
    range('look.radius', tb.radius, 0, 20, (v, o) => setGroup('tabs', 'radius', v, o)),
    pick('look.fill', tb.fill, [['flat', 'look.fill.flat'], ['none', 'look.fill.none']], (v) => setGroup('tabs', 'fill', v)),
    h('div', { class: 'label' }, t('look.tabNormal')),
    tb.fill !== 'none' ? h('div', { class: 'ed-prop ed-row2' }, h('label', null, t('look.tabBg')), colorInput(tb.color, (v, o) => setGroup('tabs', 'color', v, o))) : null,
    h('div', { class: 'ed-prop ed-row2' }, h('label', null, t('look.tabText')), colorInput(tb.textColor, (v, o) => setGroup('tabs', 'textColor', v, o))),
    h('div', { class: 'ed-prop ed-row2' }, h('label', null, t('look.tabBorder')), colorInput(tb.borderColor, (v, o) => setGroup('tabs', 'borderColor', v, o))),
    h('div', { class: 'label' }, t('look.tabActive')),
    h('div', { class: 'ed-prop ed-row2' }, h('label', null, t('look.tabBg')), colorInput(tb.activeColor, (v, o) => setGroup('tabs', 'activeColor', v, o))),
    h('div', { class: 'ed-prop ed-row2' }, h('label', null, t('look.tabText')), colorInput(tb.activeTextColor, (v, o) => setGroup('tabs', 'activeTextColor', v, o))),
    h('div', { class: 'ed-prop ed-row2' }, h('label', null, t('look.tabBorder')), colorInput(tb.activeBorderColor, (v, o) => setGroup('tabs', 'activeBorderColor', v, o))),

    h('h2', null, t('look.layout')),
    pick('look.spacing', st.spacing, [['compact', 'look.spacing.compact'], ['normal', 'look.spacing.normal'], ['wide', 'look.spacing.wide']], (v) => setStyle((s) => { s.spacing = v; })),

    h('h2', null, t('look.text')),
    h('div', { class: 'ed-prop ed-row2' }, h('label', null, t('look.textColor')), colorInput(st.text.color, (v, o) => setGroup('text', 'color', v, o))),
    pick('look.textSize', st.text.size, [['s', 'editor.labelSize.s'], ['m', 'editor.labelSize.m'], ['l', 'editor.labelSize.l']], (v) => setGroup('text', 'size', v)),
    pick('look.font', st.text.font, [['system', 'look.font.system'], ['mono', 'look.font.mono'], ['serif', 'look.font.serif']], (v) => setGroup('text', 'font', v)),
  );
}

// The right side: the selected button's properties, or the panel's look
function renderProps() {
  const tabs = h('div', { class: 'ed-tabs' }, ['button', 'look'].map((k) => h('button', {
    class: 'ed-tab' + (S.tab === k ? ' on' : ''), onclick: () => { S.tab = k; renderProps(); },
  }, t('editor.tab.' + k))));
  const box = h('div', { class: 'ed-props-body' });
  fill($('props'), tabs, box);
  if (S.tab === 'look') renderLook(box); else renderButtonProps(box);
}

function renderButtonProps(box) {
  const b = selected();
  // A macro editor or picker stays open only while its action's button is the one shown
  if (S.picker && !(b && actionsOfButton(b).includes(S.picker.action))) { S.picker = null; stopCaptureIfMacro(); }
  if (!b) {
    fill(box,
      h('h2', null, t('editor.button')),
      h('p', { class: 'hint' }, t('editor.selectHint')),
      h('h2', null, t('editor.keysTitle')),
      keysSummary(),
      h('h2', null, t('editor.actionsTitle')),
      actionsSummary());
    return;
  }
  const option = (ty) => h('option', { value: ty, selected: ty === b.type }, t('editor.type.' + ty));
  const typeSelect = h('select', { onchange: (e) => setType(b, e.target.value) },
    (b.type === 'none' ? ['none', ...TYPES] : TYPES).map(option),
    h('optgroup', { label: t('editor.widgets') }, WIDGETS.map(option)));
  const action = [];
  if (KEYED.includes(b.type)) {
    action.push(actionFields(b.action, (id) => { b.action = id; }, 'key', false, b.type));
    if (b.type === 'press') {
      action.push(h('h3', null, t('editor.gestures')), h('div', { class: 'hint small' }, t('editor.gesturesHint')));
      action.push(h('h3', null, t('editor.longPress')), actionFields(b.longAction, (id) => { if (id) b.longAction = id; else delete b.longAction; }, 'long', true));
      action.push(h('h3', null, t('editor.doubleTap')), actionFields(b.doubleAction, (id) => { if (id) b.doubleAction = id; else delete b.doubleAction; }, 'double', true));
    }
    if (b.type === 'repeat') {
      action.push(field('editor.repeatEvery', h('input', {
        type: 'number', class: 'ed-num', min: '50', max: '1000', step: '10', value: String(b.repeat || 100),
        onchange: (e) => change(() => { b.repeat = Math.max(50, Math.min(1000, Math.round(Number(e.target.value)) || 100)); }),
      })));
    }
  } else if (b.type === 'slider') {
    action.push(actionFields(b.action, (id) => { b.action = id; }, 'value', false, 'slider'));
  } else if (b.type === 'toggle') {
    action.push(h('h3', null, t('editor.toggleKey1')), actionFields(b.actions[0], (id) => { b.actions = [id, b.actions[1]]; }, 'key1'));
    action.push(h('h3', null, t('editor.toggleKey2')), actionFields(b.actions[1], (id) => { b.actions = [b.actions[0], id]; }, 'key2'));
  } else if (b.type === 'page') {
    action.push(field('editor.pageTarget', h('select', { onchange: (e) => change(() => { b.page = e.target.value; }) },
      h('option', { value: '', selected: !b.page }, '—'),
      S.panel.pages.map((p) => h('option', { value: p.id, selected: b.page === p.id }, p.name)),
      ['back', 'next', 'prev'].map((v) => h('option', { value: v, selected: b.page === v }, t('editor.page.' + v))))));
  } else if (WIDGETS.includes(b.type)) action.push(widgetFields(b));
  if (b.type === 'press' || b.type === 'toggle') action.push(stateFields(b));
  // Its own sound on tap: the shard's (set on the PC), none, or a built-in one
  if (KEYED.includes(b.type) || b.type === 'toggle') {
    action.push(field('editor.tapSound', h('select', { onchange: (e) => change(() => { if (e.target.value) b.tapSound = e.target.value; else delete b.tapSound; }) },
      ['', 'none', 'tap', 'click', 'soft'].map((v) => h('option', { value: v, selected: (b.tapSound || '') === v }, t('editor.tapSound.' + (v || 'shard'))))),
    t('editor.tapSoundHint')));
  }
  const typeHint = t('editor.typeHint.' + b.type) + (WIDGETS.includes(b.type) ? ' ' + t('editor.widgetHint') : '');
  fill(box,
    h('div', { class: 'ed-props-head' },
      h('h2', null, t('editor.button')),
      h('button', { class: 'btn small', onclick: duplicateButton, title: 'Ctrl+D' }, t('editor.duplicate')),
      h('button', { class: 'btn small danger', onclick: deleteButton, title: t('editor.deleteKey') }, t('editor.delete'))),
    b.note ? h('div', { class: 'warnbox warn' }, b.note) : null,
    field('editor.type', typeSelect, typeHint),
    action,
    h('h2', null, b.type === 'toggle' ? t('editor.look1') : t('editor.look')),
    lookFields(b, ''),
    h('div', { class: 'ed-prop ed-pair' },
      h('label', null, t('editor.labelPos')),
      h('select', { onchange: (e) => change(() => { if (e.target.value) b.labelPos = e.target.value; else delete b.labelPos; }) },
        ['', 'top', 'middle', 'bottom'].map((v) => h('option', { value: v, selected: (b.labelPos || '') === v }, t('editor.labelPos.' + (v || 'auto'))))),
      h('label', null, t('editor.labelSize')),
      h('select', { onchange: (e) => change(() => { if (e.target.value !== 'm') b.labelSize = e.target.value; else delete b.labelSize; }) },
        ['s', 'm', 'l'].map((v) => h('option', { value: v, selected: (b.labelSize || 'm') === v }, t('editor.labelSize.' + v))))),
    b.type === 'toggle' ? [h('h2', null, t('editor.look2')), lookFields(b.alt, 'alt-')] : null,
    h('h2', null, t('editor.sizeTitle')),
    h('div', { class: 'ed-prop ed-pair' },
      h('label', null, t('editor.width')),
      h('input', { type: 'number', class: 'ed-num', min: '1', max: String(S.panel.grid.cols), value: String(b.w), onchange: (e) => resize(b, Number(e.target.value), b.h) }),
      h('label', null, t('editor.height')),
      h('input', { type: 'number', class: 'ed-num', min: '1', max: String(S.panel.grid.rows), value: String(b.h), onchange: (e) => resize(b, b.w, Number(e.target.value)) })),
  );
}

// "Lights up when": a state a connector publishes (true, or equal to a value) that a press button
// lights up for and a toggle follows. The values offered come from the connector's lists as they
// were last read.
function stateFields(b) {
  const keys = S.connectors.flatMap((c) => (c.manifest.state || []).filter((s) => s.type !== 'list').map((s) => ({ c, s })));
  // Its own action's state (0.8.2): offered when that action goes to one of the PC's targets with one
  const first = actionById(b.action || (b.actions && b.actions[0]));
  const ownState = !!(first && first.default && STATEFUL.includes(first.default.builtin)) || !!(b.state && b.state.action);
  if (!keys.length && !b.state && !ownState) return null;
  const valueOf = (c, s) => c.id + '|' + s.id;
  const cur = b.state ? (b.state.action ? 'action' : b.state.connector + '|' + b.state.key) : '';
  const known = keys.find(({ c, s }) => valueOf(c, s) === cur);
  const type = known ? known.s.type : b.state && b.state.is === undefined ? 'boolean' : 'string';
  const select = h('select', {
    onchange: (e) => change(() => {
      if (!e.target.value) { delete b.state; return; }
      if (e.target.value === 'action') { b.state = { action: true }; return; }
      const [connector, key] = e.target.value.split('|');
      b.state = { connector, key };
    }),
  },
  h('option', { value: '', selected: !b.state }, t('editor.stateNone')),
  ownState ? h('option', { value: 'action', selected: cur === 'action' }, t('editor.stateAction')) : null,
  keys.map(({ c, s }) => h('option', { value: valueOf(c, s), selected: valueOf(c, s) === cur }, `${c.name}: ${s.label}`)),
  b.state && !b.state.action && !known ? h('option', { value: cur, selected: true }, `${b.state.connector}: ${b.state.key}`) : null);
  const out = [field('editor.stateFollows', select, t(b.type === 'toggle' ? 'editor.stateHintToggle' : 'editor.stateHintPress'))];
  if (b.state && !b.state.action && type !== 'boolean') {
    // Suggestions: every value of the connector's lists (its scenes…), read once
    if (!S.connLists[b.state.connector] && connectorById(b.state.connector)) {
      S.connLists[b.state.connector] = {};
      api.connectorState(b.state.connector).then((r) => { if (r && r.ok) { S.connLists[b.state.connector] = r.state || {}; renderProps(); } }).catch(() => {});
    }
    const lists = S.connLists[b.state.connector] || {};
    const options = [...new Set(Object.values(lists).filter(Array.isArray).flat().filter((x) => typeof x === 'string'))];
    const listId = 'state-values-' + b.id;
    out.push(field('editor.stateIs', [
      h('input', {
        type: 'text', maxlength: '200', list: listId, value: b.state.is === undefined ? '' : String(b.state.is),
        onchange: (e) => change(() => {
          const v = e.target.value.trim();
          if (!v) delete b.state.is;
          else b.state.is = type === 'number' && Number.isFinite(Number(v)) ? Number(v) : v;
        }),
      }),
      h('datalist', { id: listId }, options.map((x) => h('option', { value: x })))], t('editor.stateIsHint')));
  }
  return out;
}

// A widget's settings: the clock's hours and seconds, the timer's duration, the counter's step and
// what its long press does
function widgetFields(b) {
  const out = [];
  const num = (value, min, max, set) => h('input', {
    type: 'number', class: 'ed-num', min: String(min), max: String(max), value: String(value),
    onchange: (e) => change(() => set(Math.max(min, Math.min(max, Math.round(Number(e.target.value)) || 0)))),
  });
  if (b.type === 'clock') {
    out.push(field('editor.clockHours', h('select', { onchange: (e) => change(() => { if (e.target.value === '12') b.hours = 12; else delete b.hours; }) },
      ['24', '12'].map((v) => h('option', { value: v, selected: String(b.hours || 24) === v }, t('editor.clock' + v))))));
    out.push(h('label', { class: 'ed-check' },
      h('input', { type: 'checkbox', checked: !!b.seconds, onchange: (e) => change(() => { if (e.target.checked) b.seconds = true; else delete b.seconds; }) }),
      ' ', t('editor.clockSeconds')));
  } else if (b.type === 'timer') {
    // Minutes and seconds; at least one second, at most 24 hours
    const d = b.duration || 300;
    const setDuration = (min, sec) => { b.duration = Math.max(1, Math.min(init.limits.duration[1], min * 60 + sec)); };
    out.push(h('div', { class: 'ed-prop ed-pair' },
      h('label', null, t('editor.minutes')), num(Math.floor(d / 60), 0, init.limits.duration[1] / 60, (m) => setDuration(m, (b.duration || 300) % 60)),
      h('label', null, t('editor.seconds')), num(d % 60, 0, 59, (sec) => setDuration(Math.floor((b.duration || 300) / 60), sec))));
  } else if (b.type === 'counter') {
    out.push(field('editor.counterStep', num(b.step || 1, ...init.limits.step, (v) => { b.step = v; })));
    out.push(field('editor.counterLong', h('select', { onchange: (e) => change(() => { if (e.target.value === 'reset') b.onLong = 'reset'; else delete b.onLong; }) },
      ['subtract', 'reset'].map((v) => h('option', { value: v, selected: (b.onLong || 'subtract') === v }, t('editor.counterLong.' + v))))));
  }
  return out;
}

// The action a button runs, as fields: which one (one of the panel's, or a new one), its name in
// the PC's Actions window, and what it does: keys, a macro, something to open or a sound. `set(id)`
// points the button at another action (null: none, for an `optional` one, a gesture); `slot` tells
// apart the key fields of one button's actions.
// `type`: the button's (fitsType): hold and repeat buttons, where only keys make sense (a held or
// repeated app or sound doesn't), offer only actions that press keys, and sliders only value actions.
function actionFields(id, set, slot, optional = false, type = 'press') {
  const keysOnly = type === 'hold' || type === 'repeat';
  const slider = type === 'slider';
  const a = id ? actionById(id) : null;
  if (!a && !optional) return null;
  const others = a ? usersOf(a.id).length - 1 : 0;
  const pick = h('select', {
    'aria-label': t('editor.action'),
    onchange: (e) => change(() => set(e.target.value === '-' ? null : e.target.value === '' ? newAction(slider ? VOLUME : undefined) : e.target.value)),
  },
  optional ? h('option', { value: '-', selected: !a }, t('editor.noAction')) : null,
  S.panel.actions.filter((x) => fitsType(x, type) || (a && x.id === a.id)).map((x) => {
    const name = actionName(x);
    const does = actionDoes(x);
    return h('option', { value: x.id, selected: !!a && x.id === a.id }, name === does ? name : `${name} · ${does}`);
  }),
  h('option', { value: '' }, t('editor.newAction')));
  if (!a) return h('div', { class: 'ed-action off' }, field('editor.action', pick));
  const custom = S.custom[a.id];
  const kind = kindOf(a);
  const picking = S.picker && S.picker.action === a.id ? S.picker : null;
  const offered = ['keys', 'macro', 'open', 'sound', 'system', 'midi', ...(S.connectors.length || kind === 'connector' ? ['connector'] : [])];
  const kinds = h('div', { class: 'ed-seg', role: 'group', 'aria-label': t('editor.actionKind') }, offered.map((k) => h('button', {
    class: 'btn small' + ((picking ? picking.kind : kind) === k ? ' on' : ''), 'aria-pressed': String((picking ? picking.kind : kind) === k),
    onclick: () => setKind(a, k),
  }, t('editor.kind.' + k))));
  // A choice made on the PC (Actions window) that no longer matches what the action is set to here
  // goes when saving; one that still matches is what the action does
  const customNote = custom && !(kind === 'open' && custom.open) && !(kind === 'sound' && custom.sound) && !((kind === 'value' || kind === 'system') && custom.builtin)
    && !((kind === 'connector' || kind === 'value') && custom.connector) && !((kind === 'midi' || kind === 'value') && custom.midi)
    ? h('div', { class: 'hint small' }, t(custom.none ? 'editor.actionCustomNone' : 'editor.actionCustom', { value: customLabel(custom) })) : null;
  return h('div', { class: 'ed-action' },
    field('editor.action', pick, others ? t('editor.actionShared', { count: others }) : null),
    field('editor.actionName', h('input', {
      type: 'text', maxlength: '60', value: a.label || '', placeholder: autoName(a) || t('editor.actionUnnamed'),
      oninput: (e) => change(() => { if (e.target.value.trim()) a.label = e.target.value; else delete a.label; }, { coalesce: 'action-name:' + a.id, props: false }),
      // Typing doesn't redraw the properties; leaving the field does, so the list shows the new name
      onchange: (e) => { change(() => { const v = e.target.value.replace(/\s+/g, ' ').trim(); if (v) a.label = v; else delete a.label; }); renderProps(); },
    }), t('editor.actionNameHint')),
    keysOnly || slider ? null : field('editor.actionKind', kinds),
    actionBody(a, kind, picking, slot),
    customNote);
}

// What an action does, by kind: the key field, the macro (its summary, or the shared macro editor),
// or what it opens or plays (with the shared pickers)
function actionBody(a, kind, picking, slot) {
  const ui = { h, t, platform: init.platform, locale: init.locale, keyLabel: (c) => K.label(c, init.platform), redraw: renderProps };
  const close = () => { S.picker = null; stopCaptureIfMacro(); renderProps(); };
  if (picking && picking.kind === 'macro') {
    return P.macroEditor(ui, picking.macro, {
      danger: (combo) => !!S.check && S.check.risk.dangerous.includes(combo),
      capture: {
        on: (i) => !!S.capture && S.capture.field === 'macro:' + i,
        preview: () => S.capture && S.capture.preview,
        start: (i) => startCapture('macro:' + i, (combo) => { if (picking.macro.steps[i]) picking.macro.steps[i].keys = combo; }),
        stop: stopCapture,
      },
      save: (steps) => { S.picker = null; change(() => { delete a.kind; a.default = { macro: steps }; }); },
      cancel: close,
    });
  }
  if (picking && picking.kind === 'connector') {
    return P.connectorPicker(ui, picking.conn, {
      connectors: S.connectors,
      action: { kind: a.kind === 'value' ? 'value' : 'keys' },
      loadLists: () => loadConnectorState(picking),
      use: (binding) => { S.picker = null; change(() => { if (a.kind !== 'value') delete a.kind; a.default = binding; followByDefault(a, binding); }); },
      cancel: close,
    });
  }
  // The PC's own targets (0.8.2): the shared "System" picker, with what the PC has now
  if (picking && picking.kind === 'system') {
    return P.systemPicker(ui, picking.sys, {
      action: { kind: a.kind === 'value' ? 'value' : 'keys' },
      current: a.default,
      load: () => loadSystemLists(picking),
      use: (binding) => { S.picker = null; change(() => { if (a.kind !== 'value') delete a.kind; a.default = binding; lightByDefault(a, binding); }); },
      cancel: close,
    });
  }
  // MIDI (0.8.2): a note, a CC or a program change; the port is the PC's
  if (picking && picking.kind === 'midi') {
    return P.midiPicker(ui, picking.midi, {
      action: { kind: a.kind === 'value' ? 'value' : 'keys' },
      port: picking.port,
      use: (binding) => { S.picker = null; change(() => { if (a.kind !== 'value') delete a.kind; a.default = binding; }); },
      cancel: close,
    });
  }
  // What a slider sets: the master volume, a program's volume, a MIDI CC, or a connector's value action (an input's volume)
  if (kind === 'value') {
    const conn = !!(a.default && a.default.connector);
    const app = !!(a.default && a.default.builtin === 'app-volume');
    const midi = !!(a.default && a.default.midi);
    const canConnect = conn || S.connectors.some((c) => c.manifest.actions.some((ca) => P.connectorServes({ kind: 'value' }, ca)));
    const pickTo = (v) => (v === 'connector' ? openPicker(a, 'connector') : v === 'app' ? openPicker(a, 'system') : v === 'midi' ? openPicker(a, 'midi') : change(() => { a.default = { builtin: v }; }));
    return [field('editor.sliderSets', h('select', { onchange: (e) => pickTo(e.target.value) },
      h('option', { value: 'volume', selected: !!a.default && a.default.builtin === 'volume' }, t('builtin.volume')),
      h('option', { value: 'app', selected: app }, t('editor.sliderApp')),
      h('option', { value: 'midi', selected: midi }, t('editor.sliderMidi')),
      canConnect ? h('option', { value: 'connector', selected: conn }, t('editor.kind.connector')) : null),
    t('editor.sliderHint')),
    conn ? connectorChip(a) : app ? systemChip(a) : midi ? midiChip(a) : null];
  }
  if (kind === 'connector') return connectorChip(a);
  if (kind === 'system') return systemChip(a);
  if (kind === 'midi') return midiChip(a);
  if (kind === 'keys') return keyField(typeof a.default === 'string' ? a.default : '', (v) => change(() => { a.default = v; }), 'editor.key', slot);
  if (kind === 'macro') {
    return h('div', { class: 'ed-prop' },
      h('div', { class: 'hint small macro-sum' }, M.summary(a.default.macro, t, ui.keyLabel)),
      h('div', { class: 'row' }, h('button', { class: 'btn small', onclick: () => openPicker(a, 'macro') }, t('editor.editMacro'))));
  }
  if (picking && picking.kind === 'open') {
    return P.opener(ui, picking.opener, {
      loadApps: () => loadApps(picking),
      pick: async (k) => { const r = await api.openPick(k); return r && r.ok ? r.open || null : null; },
      use: (open) => { S.picker = null; change(() => { S.targets[a.id] = { open }; }); },
      cancel: close,
    });
  }
  if (picking && picking.kind === 'sound') {
    const target = targetOf(a);
    return P.soundPicker(ui, {
      list: S.sounds,
      current: target && target.id,
      play: async (soundId) => { const r = await api.playSound(soundId).catch(() => null); if (!r || !r.ok) toast(t(r && r.reason === 'missing' ? 'sound.missing' : 'sound.playFailed'), true); },
      add: async () => {
        const r = await api.addSounds();
        if (!r || r.ok === false) return null;
        if (r.refused.length) toast(r.refused.map((x) => t('sound.refused.' + x.reason, { name: x.name })).join('\n'), true);
        await loadSounds();
        return r.added.length === 1 ? r.added[0] : null;
      },
      use: (soundId) => { S.picker = null; change(() => { S.targets[a.id] = { sound: soundId }; }); },
      cancel: close,
    });
  }
  const target = targetOf(a);
  return h('div', { class: 'ed-prop' },
    h('div', { class: 'ed-keyrow' },
      h('span', { class: 'key' + (target && !target.none ? '' : ' empty') }, target ? (kind === 'open' ? '↗ ' : '♪ ') + target.name : t('actions.noneOpen')),
      h('button', { class: 'btn small', onclick: () => openPicker(a, kind) }, t(kind === 'open' ? 'actions.open' : 'actions.sound')),
      // Saving without one, to pick it later in the Actions window
      target && target.none ? null : h('button', { class: 'btn small', onclick: () => change(() => { S.targets[a.id] = { none: true }; }) }, t('import.leave'))),
    target && target.detail ? h('div', { class: 'hint small macro-sum' }, target.detail) : null,
    h('div', { class: 'hint small' }, t('editor.targetHint')));
}

// A connector action, as set: what it does, "Change", and a word when its connector is off or gone
function connectorChip(a) {
  const c = connectorById(a.default.connector);
  return h('div', { class: 'ed-prop' },
    h('div', { class: 'ed-keyrow' },
      h('span', { class: 'key text' }, connectorDoes(a.default)),
      h('button', { class: 'btn small', onclick: () => openPicker(a, 'connector') }, t('actions.change'))),
    !c ? h('div', { class: 'hint small warn-text' }, t('actions.connectorMissing', { name: a.default.connector }))
      : !c.enabled ? h('div', { class: 'hint small warn-text' }, t('actions.connectorOff', { name: c.name })) : null,
    a.default.params ? h('div', { class: 'hint small' }, t('editor.connectorParamsHint')) : null);
}
// One of the PC's own targets, as set: what it does and "Change"; a program or an output is this
// PC's, picked again on another
function systemChip(a) {
  return h('div', { class: 'ed-prop' },
    h('div', { class: 'ed-keyrow' },
      h('span', { class: 'key text' }, builtinDoes(a.default)),
      h('button', { class: 'btn small', onclick: () => openPicker(a, 'system') }, t('actions.change'))),
    a.default.app || a.default.device ? h('div', { class: 'hint small' }, t('editor.systemHereHint')) : null);
}
// A MIDI message, as set: what it sends and "Change"
function midiChip(a) {
  return h('div', { class: 'ed-prop' },
    h('div', { class: 'ed-keyrow' },
      h('span', { class: 'key text' }, P.midiLabel(t, a.default.midi)),
      h('button', { class: 'btn small', onclick: () => openPicker(a, 'midi') }, t('actions.change'))));
}
// The PC's MIDI port, for the picker's hint: { choosesPort, name }
async function loadMidiPort(picker) {
  const r = await api.midiPorts().catch(() => null);
  if (S.picker !== picker || !r) return;
  picker.port = { choosesPort: !!r.choosesPort, name: r.port || '' };
  renderProps();
}
// The programs with sound and the outputs the PC has now, for the "System" picker
async function loadSystemLists(picker) {
  const p = picker && picker.sys;
  if (!p) return;
  p.apps = null; p.outputs = null;
  renderProps();
  const [apps, outputs] = await Promise.all([api.audioApps().catch(() => []), api.audioOutputs().catch(() => [])]);
  if (S.picker !== picker) return;
  p.apps = Array.isArray(apps) ? apps : [];
  p.outputs = Array.isArray(outputs) ? outputs : [];
  renderProps();
}
// A button set to mute the microphone or switch the output lights up while that holds, unless it
// already follows something
function lightByDefault(a, d) {
  if (!STATEFUL.includes(d.builtin) || a.kind === 'value') return;
  for (const b of allButtons()) if ((b.type === 'press' || b.type === 'toggle') && (b.action === a.id || (b.actions && b.actions[0] === a.id)) && !b.state) b.state = { action: true };
}

// A button that sets a value a connector also publishes (a scene) lights up while it's that one,
// unless it already follows something
function followByDefault(a, d) {
  const c = connectorById(d.connector);
  if (d.value === undefined || !c || !(c.manifest.state || []).some((s) => s.id === d.action && (s.type === 'string' || s.type === 'number'))) return;
  for (const b of allButtons()) if (b.type === 'press' && b.action === a.id && !b.state) b.state = { connector: c.id, key: d.action, is: d.value };
}

// Switches what an action does. Keys and "open" or "sound" change the action at once; a macro
// or a connector's action opens its picker (a macro starting from its keys) and changes it only
// when used there.
function setKind(a, kind) {
  if (kind === kindOf(a) && kind !== 'macro') { if (kind === 'open' || kind === 'sound' || kind === 'connector' || kind === 'system' || kind === 'midi') openPicker(a, kind); return; }
  if (kind === 'macro' || kind === 'connector' || kind === 'system' || kind === 'midi') { openPicker(a, kind); return; }
  S.picker = null;
  stopCaptureIfMacro();
  if (kind === 'keys') {
    const first = a.default && a.default.macro ? (a.default.macro.find((st) => st.keys) || {}).keys : '';
    change(() => { delete a.kind; a.default = typeof a.default === 'string' ? a.default : first || ''; });
    return;
  }
  // "open" and "sound": nothing picked yet, so the picker opens right away
  S.picker = pickerFor(a, kind);
  change(() => { a.kind = kind; delete a.default; });
  if (kind === 'open') loadApps(S.picker);
}
function pickerFor(a, kind) {
  if (kind === 'macro') {
    const steps = a.default && a.default.macro ? a.default.macro.map((st) => ({ ...st })) : [{ keys: typeof a.default === 'string' ? a.default : '' }];
    return { action: a.id, kind, macro: { steps, chooser: null } };
  }
  if (kind === 'open') {
    const picked = S.targets[a.id] && S.targets[a.id].open;
    return { action: a.id, kind, opener: P.openerState(picked) };
  }
  if (kind === 'connector') {
    // From what the action does now, or the first connector with an action that fits
    const d = a.default && a.default.connector ? a.default : null;
    const want = { kind: a.kind === 'value' ? 'value' : 'keys' };
    const first = S.connectors.find((c) => c.manifest.actions.some((ca) => P.connectorServes(want, ca)));
    return { action: a.id, kind, conn: { connector: d ? d.connector : first && first.id, act: d ? d.action : null, params: d && d.params ? { ...d.params } : {}, value: d ? d.value : undefined, lists: null } };
  }
  if (kind === 'system') return { action: a.id, kind, sys: { apps: null, outputs: null } };
  if (kind === 'midi') return { action: a.id, kind, midi: P.midiState(a, a.default), port: { choosesPort: init.platform === 'win32', name: '' } };
  return { action: a.id, kind };
}
function openPicker(a, kind) {
  S.picker = pickerFor(a, kind);
  stopCaptureIfMacro();
  renderProps();
  if (kind === 'open') loadApps(S.picker);
  if (kind === 'connector') loadConnectorState(S.picker);
  if (kind === 'system') loadSystemLists(S.picker);
  if (kind === 'midi') loadMidiPort(S.picker);
}
// What the picker's connector publishes now: its lists for params and values
async function loadConnectorState(picker) {
  const p = picker && picker.conn;
  if (!p || !p.connector) return;
  const id = p.connector;
  const r = await api.connectorState(id).catch(() => null);
  if (r && r.ok) S.connLists[id] = r.state || {};
  if (S.picker !== picker || p.connector !== id) return;
  p.lists = S.connLists[id] || {};
  renderProps();
}
// A capture for a macro step ends with its editor
function stopCaptureIfMacro() { if (S.capture && String(S.capture.field).startsWith('macro:')) S.capture = null; }
// Read each time the list is shown: it takes a moment, so the picker draws first
async function loadApps(picker) {
  const o = picker && picker.opener;
  if (!o || o.apps !== null || o.loading) return;
  o.loading = true;
  const r = await api.openApps().catch(() => null);
  o.loading = false;
  o.apps = r && r.ok ? r.apps : [];
  if (S.picker === picker) renderProps();
}
async function loadSounds() {
  const r = await api.sounds().catch(() => null);
  if (r && r.ok) S.sounds = r.list;
}

// What the user chose on this PC for an action, short
const customLabel = (v) => (v.keys !== undefined ? K.label(v.keys, init.platform) : v.open ? '↗ ' + v.open : v.http ? '⇄ ' + v.http : v.sound ? '♪ ' + (soundName(v.sound) || '') : v.builtin ? t('builtin.' + v.builtin, { name: v.name || (v.app || v.device || {}).name })
  : v.connector ? `${v.connector.name}: ${v.connector.action}` : v.midi ? P.midiLabel(t, v.midi) : v.none ? '' : 'Macro');

function resize(b, w, h2) {
  w = Math.max(1, Math.round(w) || 1);
  h2 = Math.max(1, Math.round(h2) || 1);
  if (!fits(b.col, b.row, w, h2, b.id)) { toast(t('editor.noRoom'), true); renderProps(); return; }
  change(() => { b.w = w; b.h = h2; });
}

/* ---------- Warnings ---------- */

let checkTimer = null;
function scheduleCheck() {
  clearTimeout(checkTimer);
  checkTimer = setTimeout(async () => {
    const r = await api.check(keysInUse(), S.panel.actions.some((a) => a.default && a.default.macro && a.default.macro.some((st) => st.text !== undefined)));
    if (r && r.ok) { S.check = r; renderWarnings(); if (!selected()) renderProps(); }
  }, 150);
}

function keysSummary() {
  const keys = keysInUse();
  if (!keys.length) return h('p', { class: 'hint small' }, t('editor.noKeysYet'));
  const dangerous = new Set(S.check ? S.check.risk.dangerous : []);
  return h('div', { class: 'keys' }, keys.map((k) => h('span', { class: 'key' + (dangerous.has(k) ? ' danger' : '') }, K.label(k, init.platform))));
}

// The panel's actions as the PC's Actions window will list them
function actionsSummary() {
  if (!S.panel.actions.length) return h('p', { class: 'hint small' }, t('editor.noActionsYet'));
  return h('ul', { class: 'ed-actions' }, S.panel.actions.map((a) => h('li', null,
    h('span', null, actionName(a)), ' ', h('span', { class: 'key' + (ready(a) ? '' : ' empty') }, actionDoes(a)))));
}

function renderWarnings() {
  const out = [];
  if (S.copyOf) out.push(copyNotice());
  if (S.imported) out.push(importSummary());
  const missing = allButtons().filter(incomplete).length;
  if (missing) out.push(h('div', { class: 'warnbox warn' }, t('editor.incomplete', { count: missing })));
  const risk = S.check && S.check.risk;
  if (risk) {
    if (risk.warning) out.push(h('div', { class: 'warnbox danger' }, t('risk.warning')));
    else {
      if (risk.dangerous.length) out.push(h('div', { class: 'warnbox warn' }, t('risk.system')));
      if (risk.canType) out.push(h('div', { class: 'warnbox warn' }, t('risk.canType')));
    }
  }
  if (S.check && S.check.unavailable.length) out.push(h('div', { class: 'warnbox warn' }, t('editor.unavailable', { keys: S.check.unavailable.join(', ') })));
  const actionCount = S.panel.actions.length;
  if (actionCount > init.limits.actions) out.push(h('div', { class: 'warnbox danger' }, t('editor.tooManyActions', { count: actionCount, max: init.limits.actions })));
  const contrast = lowContrast();
  if (contrast) out.push(h('div', { class: 'warnbox warn' }, t('look.contrast', { ratio: contrast.toFixed(1) })));
  if (S.small.length) out.push(h('div', { class: 'warnbox warn' }, t('editor.small', { count: S.small.length })));
  if (S.loadWarnings.length) out.push(h('div', { class: 'warnbox warn' }, t('editor.loadWarnings', { details: S.loadWarnings.slice(0, 3).join('; ') })));
  fill($('warnings'), out);
}

/* ---------- Someone else's panel ---------- */

// Shown from the moment the panel opens, above every other warning: the user learns before changing
// anything that the panel on their tablet stays as it is and that their changes become a new shard
function copyNotice() {
  const c = S.copyOf;
  const from = t('editor.copyFrom.' + (['gallery', 'url', 'file'].includes(c.kind) ? c.kind : 'file'));
  return h('div', { class: 'warnbox copy' },
    h('p', null, t('editor.copyNotice', { name: c.name, version: c.version || '?', from })),
    h('p', null, t('editor.copyNoticeSave')));
}

/* ---------- Imported from a Stream Deck profile ---------- */

// Marks on the canvas: ✕ on buttons left without an action (while they still have none), ? on the
// ones to check (a Mac shortcut adapted, a key the profile wasn't sure about, a Key Logic button)
function importMarks() {
  if (!S.imported) return {};
  const out = {};
  for (const b of allButtons()) {
    const m = S.imported.marks[b.id];
    if (!m) continue;
    if (m.kind === 'none' && b.type === 'none') out[b.id] = 'none';
    else if (m.kind === 'check') out[b.id] = 'check';
  }
  return out;
}

// "4 × a key LibreShard can't press, 1 × Stop"
const reasonList = (counts) => Object.entries(counts).map(([r, n]) => `${n} × ${t('import.short.' + r)}`).join(', ');

function importSummary() {
  const r = S.imported.report;
  const lines = [t('import.summary', { imported: r.imported, total: r.buttons })];
  const opens = importTargets();
  if (Object.keys(r.notImported).length) lines.push(t('import.notImported', { list: reasonList(r.notImported) }));
  const check = { ...r.adapted };
  if (r.review) check.review = r.review;
  if (Object.keys(check).length) lines.push(t('import.toCheck', { list: reasonList(check) }));
  if (r.dials) lines.push(t('import.dials', { count: r.dials }));
  if (r.missingPages) lines.push(t('import.missingPages', { count: r.missingPages }));
  return h('div', { class: 'warnbox import' }, lines.map((l) => h('p', null, l)), opens);
}

// What the profile's Open and Website actions open, one by one: "Use" assigns it on this PC, "Leave
// unassigned" saves the action without one (to pick in Actions later). Until then the button counts
// as incomplete. One that isn't on this PC starts unassigned.
function importTargets() {
  const list = S.panel.actions.filter((a) => a.kind === 'open' && S.imported.targets && S.imported.targets[a.id]);
  if (!list.length) return null;
  return [
    h('p', null, t('import.targets')),
    h('ul', { class: 'ed-targets' }, list.map((a) => {
      const p = S.imported.targets[a.id];
      const picked = S.targets[a.id];
      const used = !!(picked && p.open && picked.open && picked.open.target === p.open.target);
      const left = !!(picked && picked.none);
      return h('li', null,
        h('div', null, h('b', null, actionName(a)), ' ', h('span', { class: 'mono' }, p.open ? p.open.target : p.path)),
        p.open
          ? h('div', { class: 'row' },
            h('button', { class: 'btn small' + (used ? ' primary' : ''), 'aria-pressed': String(used), onclick: () => change(() => { S.targets[a.id] = { open: p.open }; }) }, t('import.use')),
            h('button', { class: 'btn small' + (left ? ' primary' : ''), 'aria-pressed': String(left), onclick: () => change(() => { S.targets[a.id] = { none: true }; }) }, t('import.leave')))
          : h('div', { class: 'hint small' }, t('import.missing.' + p.missing)));
    })),
  ];
}

/* ---------- Saving and closing ---------- */

async function save() {
  if (!S.meta.name.trim()) { toast(t('editor.nameRequired'), true); $('name').focus(); return; }
  for (const [i, p] of S.panel.pages.entries()) {
    const b = p.buttons.find(incomplete);
    if (b) {
      S.page = i;
      S.sel = b.id;
      render();
      toast(t('editor.incompleteSave'), true);
      return;
    }
  }
  // What "open" and "sound" actions were set to here, for actions still of that kind
  const targets = {};
  for (const a of S.panel.actions) {
    const b = S.targets[a.id];
    if (b && ((a.kind === 'open' && (b.open || b.none)) || (a.kind === 'sound' && (b.sound || b.none)))) targets[a.id] = b;
  }
  const r = await api.save(S.panel, S.meta, targets);
  if (!r || r.ok === false) { toast(((r && r.errors) || [t('error.generic')]).join('\n'), true); return; }
  S.custom = r.custom || {};
  S.targets = {};
  const first = !S.id;
  const copied = r.copied === true && S.copyOf;
  S.id = r.id;
  if (typeof r.name === 'string') S.meta.name = r.name;
  S.saved = snapshot();
  S.loadWarnings = [];
  S.imported = null;
  S.copyOf = null;
  render({ props: false });
  toast(copied ? t('editor.savedCopy', { name: r.name, original: copied.name }) : first ? t('editor.savedNew') : t('editor.saved'));
}

/* ---------- Shortcuts ---------- */

function shortcut({ key, ctrl, shift }) {
  const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);
  if (ctrl && (key === 'z' || key === 'Z') && !shift) { if (!typing) undo(); return !typing; }
  if (ctrl && (key === 'y' || ((key === 'z' || key === 'Z') && shift))) { if (!typing) redo(); return !typing; }
  if (ctrl && (key === 's' || key === 'S')) { save(); return true; }
  if (typing) return false;
  if (ctrl && (key === 'd' || key === 'D')) { duplicateButton(); return true; }
  if (key === 'Delete' || key === 'Backspace') { deleteButton(); return true; }
  if (key === 'Escape') { S.sel = null; render(); return true; }
  const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  if (arrows[key] && selected()) { moveSelected(...arrows[key]); return true; }
  return false;
}
window.addEventListener('keydown', (e) => {
  if (S.capture) return;
  if (shortcut({ key: e.key, ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey })) e.preventDefault();
});

/* ---------- The canvas ---------- */

window.addEventListener('message', (e) => {
  if (e.source !== $('preview').contentWindow || !e.data) return;
  const d = e.data;
  if (d.t === 'ready') { S.previewReady = true; sendPreview(); return; }
  if (S.capture) stopCapture();
  if (d.t === 'select') {
    if (typeof d.id === 'string') S.tab = 'button';
    if (S.sel !== d.id) { S.sel = typeof d.id === 'string' ? d.id : null; S.coalesce = null; render(); } else render();
  } else if (d.t === 'create') {
    if (fits(d.col, d.row, 1, 1, null)) createButton(d.col, d.row);
  } else if (d.t === 'move') {
    const b = page().buttons.find((x) => x.id === d.id);
    if (b && fits(d.col, d.row, b.w, b.h, b.id)) change(() => { b.col = d.col; b.row = d.row; S.sel = b.id; });
  } else if (d.t === 'resize') {
    const b = page().buttons.find((x) => x.id === d.id);
    if (b && fits(b.col, b.row, d.w, d.h, b.id)) change(() => { b.w = d.w; b.h = d.h; S.sel = b.id; });
  } else if (d.t === 'page') {
    const i = S.panel.pages.findIndex((p) => p.id === d.id);
    if (i >= 0) selectPage(i);
  } else if (d.t === 'small') {
    S.small = Array.isArray(d.ids) ? d.ids : [];
    renderWarnings();
  } else if (d.t === 'key') {
    shortcut(d);
  }
});

// Nothing can be dropped on the editor
for (const type of ['dragover', 'drop']) window.addEventListener(type, (e) => e.preventDefault());

/* ---------- Start ---------- */

async function start() {
  init = await api.init();
  if (!init || init.ok === false) { document.body.textContent = (init && init.errors || ['?']).join('\n'); return; }
  document.documentElement.lang = init.locale;
  for (const el of document.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
  for (const el of document.querySelectorAll('[data-i18n-aria]')) el.setAttribute('aria-label', t(el.dataset.i18nAria));
  S.id = init.id;
  S.meta = { ...init.meta, tags: init.meta.tags || [] };
  S.panel = init.panel;
  S.images = init.images || {};
  S.loadWarnings = init.warnings || [];
  S.imported = init.imported || null;
  // An imported Open action whose target isn't on this PC starts unassigned
  if (S.imported && S.imported.targets) {
    for (const [id, p] of Object.entries(S.imported.targets)) if (!p.open) S.targets[id] = { none: true };
  }
  S.copyOf = init.copyOf || null;
  S.custom = init.custom || {};
  S.connectors = init.connectors || [];
  for (const id of Object.keys(S.custom)) S.actionIds.add(id);
  if (!Array.isArray(S.panel.actions)) S.panel.actions = [];
  // Every toggle has an object for its second state (an empty one isn't saved by the format)
  for (const b of allButtons()) if (b.type === 'toggle' && !b.alt) b.alt = {};
  // An imported panel isn't saved anywhere yet
  S.saved = S.imported ? null : snapshot();

  $('name').addEventListener('input', (e) => change(() => { S.meta.name = e.target.value; }, { coalesce: 'name', props: false }));
  $('icon').addEventListener('input', (e) => change(() => { S.meta.icon = graphemes(e.target.value.trim(), 2); }, { coalesce: 'icon', props: false }));
  $('icon').addEventListener('change', () => { $('icon').value = S.meta.icon; });
  $('cols').addEventListener('change', (e) => setGrid(Number(e.target.value), S.panel.grid.rows));
  $('rows').addEventListener('change', (e) => setGrid(S.panel.grid.cols, Number(e.target.value)));
  $('size').addEventListener('change', (e) => { S.size = e.target.value; layoutPreview(); });
  $('pageBar').addEventListener('change', (e) => change(() => { if (e.target.checked) delete S.panel.pageBar; else S.panel.pageBar = false; }));
  $('addPage').addEventListener('click', addPage);
  $('undo').addEventListener('click', undo);
  $('redo').addEventListener('click', redo);
  $('save').addEventListener('click', save);
  $('close').addEventListener('click', () => api.close());
  document.addEventListener('focusout', () => { S.coalesce = null; });

  refreshLayout();
  await loadSounds();
  new ResizeObserver(layoutPreview).observe($('stage'));
  layoutPreview();
  render();
  // The canvas may have loaded before this page listened: ask it to say it's ready again
  $('preview').contentWindow.postMessage({ t: 'hello' }, '*');
}

start();
