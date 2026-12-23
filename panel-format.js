// Panels: shards made with the editor, without code. panel.json holds the layout (the editor's
// source); everything else in the folder is generated from it and from the panel template.
//
// validatePanel() cleans a parsed panel.json the way validateManifest() cleans a manifest: only
// known fields survive, texts are trimmed, colors and keys are checked. Problems with one button or
// one style value drop just that (listed in `warnings`); problems with the panel as a whole make it
// invalid (`errors`). The editor's own output never has warnings, so saving treats them as errors.
//
// Format 2 (0.7.0): the panel lists its actions, and buttons name an action instead of a key, so the
// user can give each one other keys on the PC (actions.js) and a panel isn't tied to one keyboard.
//
//   "actions": [{ "id": "a1", "label": "Mute", "default": "ctrl+m" },
//               { "id": "a2", "default": { "macro": [{ "keys": "ctrl+a" }, { "text": "Hi" }] } }]
//   buttons: { "type": "press", "action": "a1" } · { "type": "toggle", "actions": ["a1", "a2"] }
//
// A press button may also run an action on a long press ("longAction") and on a double tap
// ("doubleAction"): shard-api.js ignores gestures where the finger staying down already means
// something (hold, repeat), and a toggle changes state on its own click.
//
// An action's "label" is optional: without one the manifest gets the label of the first button
// that uses it (actionLabels). "kind" is "open" or "sound" for an action whose target the user
// picks on the PC; those have no default.
//
// Widgets are buttons that work on the tablet alone and run no action: "clock" (hours 12 or 24,
// seconds true or not), "timer" (duration in seconds), "stopwatch" and "counter" (step, and onLong
// "reset" to reset instead of subtracting one step). panel.js keeps their state on the tablet.
//
// A "slider" button (0.7.2) sets a value action ("kind": "value", default { "builtin": "volume" },
// range 0–100) as the finger moves, and follows the master volume when that's what it sets. A
// button's text may show live data from the PC with {volume}, {cpu}, {ram}, {gpu} (0.8.2),
// {media.title}, {media.artist} and {app} (liveText). Panels that use either need LibreShard 0.7.2 and ask for
// those kinds of data in the manifest's permissions.state (liveKinds).
//
// Connectors (0.8): an action's default may be a connector's action, { "connector": "obs",
// "action": "scene", "value": "Gaming" } (a slider's without "value"). What that action needs
// ("params": the source to mute) is picked in the editor, on the PC: it stays in panel.json, the
// manifest gets the action without a default (another PC picks them in its Actions window) and
// saving makes it this PC's binding. A press or toggle button may follow what a connector publishes,
// "state": { "connector": "obs", "key": "recording" } (lit while it's true) or with "is": "Gaming"
// (lit while it equals that); a toggle shows its second state while lit and runs the action of the
// state it shows. A text may show it too: {obs.scene}, {obs.stats.fps}. Such panels need
// LibreShard 0.8.0 and ask in permissions.connectors for the connectors whose state they show
// (connectorsOf).
//
// The PC's own targets (0.8.2): an action's default may be { "builtin": "mic-mute" } (a button) or,
// picked in the editor like a connector's params, { "builtin": "app-volume", "app": { exe, name } }
// (a slider) or { "builtin": "audio-output", "device": { id, name } } (a button); those that name a
// program or a device stay in panel.json and become this PC's binding (the manifest has the action
// without a default). A press or toggle button with "state": { "action": true } is lit while its
// action is on (the microphone muted, the output in use, muted or deafened in Discord). An action may also send MIDI,
// { "midi": { type, channel, number, value? } } (actions.js), to the PC's port. Such panels need
// LibreShard 0.8.2.
//
// Format 1 (0.4–0.6) panels, with "key" and "keys" on the buttons, are read as format 2
// (upgradePanel) and saved as format 2.
const crypto = require('crypto');
const { parse, normalize } = require('./keys');
const { cleanMacro, ID: ACTION_ID, MAX_ACTIONS, BUILTIN_TARGETS, cleanConnector, cleanBuiltin, cleanMidi, fitsKind, isTextValue } = require('./actions');

const FORMAT = 2;
const MIN_APP_VERSION = '0.7.0';
// What a panel with a slider or live text needs
const LIVE_APP_VERSION = '0.7.2';
// What a panel that uses connectors needs
const CONNECTOR_APP_VERSION = '0.8.0';
// What a panel that uses the PC's audio targets or action states needs
const NATIVE_APP_VERSION = '0.8.2';
const LIMITS = { grid: 24, pages: 50, text: 60, note: 120, actions: MAX_ACTIONS, combo: 64, image: 288, buttonImage: 640, background: 1920, repeat: [50, 1000], duration: [1, 24 * 3600], step: [1, 1000] };
const ACTION_KINDS = ['keys', 'open', 'sound', 'value'];
// Widgets work on the tablet alone: they send nothing to the PC and need no permission
const WIDGETS = ['clock', 'timer', 'stopwatch', 'counter'];

const TYPES = ['press', 'hold', 'repeat', 'toggle', 'slider', 'page', 'label', 'none', ...WIDGETS];
const KEYED = new Set(['press', 'hold', 'repeat']);
const PAGE_TARGETS = ['back', 'next', 'prev'];
const LABEL_POS = ['top', 'middle', 'bottom'];
// A button's own sound on tap: none, or a built-in one (never a library sound: those are the PC's)
const TAP_SOUNDS = ['none', 'tap', 'click', 'soft'];
const SIZES = ['s', 'm', 'l'];
const THEMES = ['libreshard', 'light', 'contrast', 'oled', 'keys'];
const SPACING = ['compact', 'normal', 'wide'];
const FONTS = ['system', 'mono', 'serif'];
const FILLS = ['flat', 'gradient', 'none'];
const IMAGE_FITS = ['inset', 'bleed'];
const TAB_FILLS = ['flat', 'none'];
// Live data in a button's text: {token} → the kind of data it needs (permissions.state)
const LIVE_TOKENS = { volume: 'volume', cpu: 'system', ram: 'system', gpu: 'system', 'media.title': 'media', 'media.artist': 'media', app: 'app' };
const LIVE_TEXT = /\{(volume|cpu|ram|gpu|media\.title|media\.artist|app)\}/g;
// A text without its live data (and the % after it), for an action's name: nothing if only symbols
// are left
const LIVE_NAME = new RegExp(LIVE_TEXT.source + '%?', 'g');
// What a connector publishes in a button's text: {obs.scene} → connector "obs", key "scene" (keys
// may have dots: {obs.stats.fps}). "media" is live data's ({media.title}), never a connector's.
const CONNECTOR_TEXT = /\{(?!media\.)([a-z0-9-]{1,64})\.([a-z0-9_-][a-z0-9_.-]{0,63})\}/g;
const CONNECTOR_NAME = new RegExp(CONNECTOR_TEXT.source + '%?', 'g');
const STATE_KEY = /^[a-z0-9_-][a-z0-9_.-]{0,63}$/;
const CONNECTOR_ID = /^[a-z0-9-]{1,64}$/;
function withoutLive(s) {
  const out = s.replace(LIVE_NAME, ' ').replace(CONNECTOR_NAME, ' ').replace(/\s+/g, ' ').trim();
  return /[\p{L}\p{N}]/u.test(out) ? out : '';
}

const ID = /^[A-Za-z0-9_-]{1,32}$/;
const COLOR = /^#[0-9a-f]{6}$/i;
// Images are always re-encoded by the app and named after their hash, so only that shape is valid
const IMAGE = /^images\/[a-z0-9-]{1,40}\.png$/;

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const oneOf = (list, v) => (list.includes(v) ? v : undefined);
const color = (v) => (typeof v === 'string' && COLOR.test(v) ? v.toLowerCase() : undefined);
const intIn = (v, min, max) => (Number.isInteger(v) && v >= min && v <= max ? v : undefined);

// Texts keep line breaks (titles use them to place the text) but no other control characters
function text(v, max = LIMITS.text) {
  if (typeof v !== 'string') return undefined;
  const s = v.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '').trim();
  return s ? [...s].slice(0, max).join('') : undefined;
}

// At most two graphemes ("👍🏽" is one, a flag is one)
function emoji(v) {
  if (typeof v !== 'string' || !v.trim()) return undefined;
  const parts = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(v.trim())].map((s) => s.segment);
  return parts.slice(0, 2).join('').slice(0, 32);
}

// A normalized combo that keys.js can press, or undefined
function key(v) {
  if (typeof v !== 'string' || !v.trim()) return undefined;
  const k = normalize(v);
  if (k.length > LIMITS.combo) return undefined; // the server refuses longer ones
  try { parse(k); return k; } catch { return undefined; }
}

// Drops undefined fields so the cleaned panel round-trips to the same JSON
function compact(o) {
  for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k];
  return o;
}

function cleanImage(file, files) {
  if (typeof file !== 'string' || !IMAGE.test(file)) return undefined;
  if (files && !files.has(file)) return undefined;
  return file;
}

function cleanIcon(raw, files) {
  if (!isObject(raw)) return undefined;
  if (raw.kind === 'builtin') return typeof raw.name === 'string' && /^[a-z0-9-]{1,40}$/.test(raw.name) ? { kind: 'builtin', name: raw.name } : undefined;
  if (raw.kind === 'emoji') { const t = emoji(raw.text); return t ? { kind: 'emoji', text: t } : undefined; }
  if (raw.kind === 'image') {
    const file = cleanImage(raw.file, files);
    if (!file) return undefined;
    return compact({ kind: 'image', file, imported: raw.imported === 'streamdeck' ? 'streamdeck' : undefined });
  }
  return undefined;
}

// What a button looks like (shared by a button and the second state of a toggle)
function cleanLook(raw, files) {
  return {
    label: text(raw.label),
    icon: cleanIcon(raw.icon, files),
    color: color(raw.color),
    textColor: color(raw.textColor),
    bgImage: cleanImage(raw.bgImage, files), // covers the whole button, under the icon and text
  };
}

function cleanStyle(raw, files, warn) {
  if (raw === undefined) return undefined;
  if (!isObject(raw)) { warn('"style" must be an object'); return undefined; }
  // Each value is checked on its own: a bad one is dropped with a warning, the rest stay
  const pick = (where, value, cleaned) => {
    if (value === undefined) return undefined;
    if (cleaned === undefined) warn(`style: invalid ${where}`);
    return cleaned;
  };
  const out = { theme: pick('theme', raw.theme, oneOf(THEMES, raw.theme)) };

  if (raw.background !== undefined) {
    const b = raw.background;
    let bg;
    if (isObject(b) && b.kind === 'color' && color(b.color)) bg = { kind: 'color', color: color(b.color) };
    else if (isObject(b) && b.kind === 'gradient' && Array.isArray(b.colors) && b.colors.length === 2 && b.colors.every(color)) {
      bg = { kind: 'gradient', colors: b.colors.map(color) };
    } else if (isObject(b) && b.kind === 'image' && cleanImage(b.file, files)) {
      bg = compact({ kind: 'image', file: b.file, dim: pick('background dim', b.dim, intIn(b.dim, 0, 80)) });
    }
    out.background = pick('background', b, bg);
  }

  if (raw.button !== undefined) {
    const b = raw.button;
    if (!isObject(b)) warn('style: invalid button');
    else {
      const btn = compact({
        radius: pick('button radius', b.radius, intIn(b.radius, 0, 40)),
        border: pick('button border', b.border, intIn(b.border, 0, 4)),
        borderColor: pick('button borderColor', b.borderColor, color(b.borderColor)),
        fill: pick('button fill', b.fill, oneOf(FILLS, b.fill)),
        shadow: pick('button shadow', b.shadow, typeof b.shadow === 'boolean' ? b.shadow : undefined),
        color: pick('button color', b.color, color(b.color)),
        activeColor: pick('button activeColor', b.activeColor, color(b.activeColor)),
        imageFit: pick('button imageFit', b.imageFit, oneOf(IMAGE_FITS, b.imageFit)),
      });
      if (Object.keys(btn).length) out.button = btn;
    }
  }

  out.spacing = pick('spacing', raw.spacing, oneOf(SPACING, raw.spacing));

  // The page tabs in the header: the selected one has its own colors
  if (raw.tabs !== undefined) {
    const t = raw.tabs;
    if (!isObject(t)) warn('style: invalid tabs');
    else {
      const tabs = compact({
        radius: pick('tabs radius', t.radius, intIn(t.radius, 0, 20)),
        fill: pick('tabs fill', t.fill, oneOf(TAB_FILLS, t.fill)),
        color: pick('tabs color', t.color, color(t.color)),
        textColor: pick('tabs textColor', t.textColor, color(t.textColor)),
        borderColor: pick('tabs borderColor', t.borderColor, color(t.borderColor)),
        activeColor: pick('tabs activeColor', t.activeColor, color(t.activeColor)),
        activeTextColor: pick('tabs activeTextColor', t.activeTextColor, color(t.activeTextColor)),
        activeBorderColor: pick('tabs activeBorderColor', t.activeBorderColor, color(t.activeBorderColor)),
      });
      if (Object.keys(tabs).length) out.tabs = tabs;
    }
  }

  if (raw.text !== undefined) {
    const t = raw.text;
    if (!isObject(t)) warn('style: invalid text');
    else {
      const txt = compact({
        color: pick('text color', t.color, color(t.color)),
        size: pick('text size', t.size, oneOf(SIZES, t.size)),
        font: pick('text font', t.font, oneOf(FONTS, t.font)),
      });
      if (Object.keys(txt).length) out.text = txt;
    }
  }
  compact(out);
  return Object.keys(out).length ? out : undefined;
}

// Cleans one button. Returns null to drop it (with a warning); an action that can't work (unknown
// key, missing page) turns the button into "none", which keeps its text and image.
function cleanButton(raw, ctx) {
  const { grid, files, warn, where } = ctx;
  if (!isObject(raw)) { warn(`${where}: not an object`); return null; }
  const col = intIn(raw.col, 0, grid.cols - 1);
  const row = intIn(raw.row, 0, grid.rows - 1);
  if (col === undefined || row === undefined) { warn(`${where}: outside the grid`); return null; }
  const w = raw.w === undefined ? 1 : intIn(raw.w, 1, grid.cols - col);
  const h = raw.h === undefined ? 1 : intIn(raw.h, 1, grid.rows - row);
  if (w === undefined || h === undefined) { warn(`${where}: size goes outside the grid`); return null; }

  let type = oneOf(TYPES, raw.type);
  if (!type) { warn(`${where}: unknown type`); type = 'none'; }
  const b = { id: raw.id, col, row, w, h, type };

  // Sliders set value actions; every other button runs the others
  const value = (id) => ctx.actions.get(id).kind === 'value';
  const known = (id) => typeof id === 'string' && ctx.actions.has(id) && value(id) === (type === 'slider');
  if (KEYED.has(type)) {
    if (!known(raw.action)) { warn(`${where}: unknown action`); b.type = 'none'; }
    else {
      b.action = raw.action;
      if (type === 'repeat') b.repeat = intIn(raw.repeat, ...LIMITS.repeat) ?? 100;
      if (type === 'press') {
        for (const g of ['longAction', 'doubleAction']) {
          if (raw[g] === undefined) continue;
          if (known(raw[g])) b[g] = raw[g]; else warn(`${where}: unknown action for ${g === 'longAction' ? 'the long press' : 'the double tap'}`);
        }
      }
    }
  } else if (type === 'toggle') {
    if (!Array.isArray(raw.actions) || raw.actions.length !== 2 || !raw.actions.every(known)) { warn(`${where}: a toggle needs two known actions`); b.type = 'none'; }
    else b.actions = [...raw.actions];
  } else if (type === 'slider') {
    if (!known(raw.action)) { warn(`${where}: a slider needs a known value action`); b.type = 'none'; }
    else b.action = raw.action;
  } else if (type === 'page') {
    if (PAGE_TARGETS.includes(raw.page) || (typeof raw.page === 'string' && ctx.pageIds.has(raw.page))) b.page = raw.page;
    else { warn(`${where}: the page it opens doesn't exist`); b.type = 'none'; }
  } else if (type === 'clock') {
    // 24-hour clock without seconds unless chosen otherwise
    if (raw.hours === 12) b.hours = 12;
    if (raw.seconds === true) b.seconds = true;
  } else if (type === 'timer') {
    b.duration = intIn(raw.duration, ...LIMITS.duration) ?? 300;
  } else if (type === 'counter') {
    // A long press subtracts one step unless it resets the count
    b.step = intIn(raw.step, ...LIMITS.step) ?? 1;
    if (raw.onLong === 'reset') b.onLong = 'reset';
  }

  if (KEYED.has(b.type) || b.type === 'toggle') b.tapSound = oneOf(TAP_SOUNDS, raw.tapSound);
  if ((b.type === 'press' || b.type === 'toggle') && raw.state !== undefined) {
    b.state = cleanState(raw.state);
    if (!b.state) warn(`${where}: "state" must be { "connector", "key", "is"? } or { "action": true }`);
  }
  Object.assign(b, cleanLook(raw, files));
  b.labelPos = oneOf(LABEL_POS, raw.labelPos);
  b.labelSize = oneOf(SIZES, raw.labelSize);
  b.note = text(raw.note, LIMITS.note);
  if (b.type === 'toggle' && isObject(raw.alt)) {
    const alt = compact(cleanLook(raw.alt, files));
    if (Object.keys(alt).length) b.alt = alt;
  }
  return compact(b);
}

// What a button follows: { connector, key, is? }, `is` a text or a number (lit while the state equals
// it; without one, while it's true), { action: true } (its own action's state, 0.8.2), or undefined
function cleanState(v) {
  if (isObject(v) && Object.keys(v).length === 1 && v.action === true) return { action: true };
  if (!isObject(v) || Object.keys(v).some((k) => !['connector', 'key', 'is'].includes(k))) return undefined;
  if (typeof v.connector !== 'string' || !CONNECTOR_ID.test(v.connector) || typeof v.key !== 'string' || !STATE_KEY.test(v.key)) return undefined;
  if (v.is !== undefined && !isTextValue(v.is) && !(typeof v.is === 'number' && Number.isFinite(v.is))) return undefined;
  return compact({ connector: v.connector, key: v.key, is: v.is });
}

// One entry of "actions", or null to drop it (with a warning). A default that can't work is dropped
// alone: the action stays, unassigned, and the editor asks for keys before saving.
function cleanAction(raw, warn, where) {
  if (!isObject(raw) || typeof raw.id !== 'string' || !ACTION_ID.test(raw.id)) { warn(`${where}: needs an "id" (lowercase letters, digits, - _ . /)`); return null; }
  const kind = raw.kind === undefined ? 'keys' : oneOf(ACTION_KINDS, raw.kind);
  if (!kind) { warn(`action "${raw.id}": unknown kind`); return null; }
  // One line: it's the action's name in the PC's Actions window
  const label = text(raw.label)?.replace(/\s+/g, ' ');
  const a = { id: raw.id, label, kind: kind === 'keys' ? undefined : kind };
  const d = raw.default;
  if (d === undefined) return compact(a);
  // A connector's action (0.8), with what it needs picked in the editor
  const conn = isObject(d) && 'connector' in d ? cleanConnector(d) : null;
  // One of the PC's own targets, with the program or device picked in the editor (0.8.2)
  const own = isObject(d) && 'builtin' in d ? cleanBuiltin(d) : null;
  const ownKind = own && BUILTIN_TARGETS[own.builtin].kind;
  // A MIDI message (0.8.2): the port is the PC's
  const midi = isObject(d) && Object.keys(d).length === 1 && 'midi' in d ? cleanMidi(d.midi) : null;
  if (kind === 'value') {
    // What it sets: a built-in target, such as the master volume, or a connector's value action
    if (ownKind === 'value') a.default = own;
    else if (conn && conn.value === undefined) a.default = conn;
    else if (midi && fitsKind('value', { midi })) a.default = { midi };
    else warn(`action "${raw.id}": "default" must be { "builtin": "volume" | "app-volume", … }, { "midi": { "type": "cc", … } } or { "connector", "action", "params"? }`);
  } else if (kind !== 'keys') warn(`action "${raw.id}": an "${kind}" action has no default`);
  else if (conn) a.default = conn;
  else if (ownKind === 'trigger') a.default = own;
  else if (midi) a.default = { midi };
  else if (isObject(d) && 'midi' in d) warn(`action "${raw.id}": unknown MIDI message`);
  else if (isObject(d) && 'builtin' in d) warn(`action "${raw.id}": unknown builtin target`);
  else if (isObject(d) && 'connector' in d) warn(`action "${raw.id}": unknown connector action`);
  else if (typeof d === 'string') {
    a.default = key(d);
    if (!a.default) warn(`action "${raw.id}": unknown key`);
  } else if (isObject(d) && Object.keys(d).length === 1 && 'macro' in d) {
    const m = cleanMacro(d.macro);
    if (m.error) warn(`action "${raw.id}": ${m.error}`); else a.default = { macro: m.steps };
  } else warn(`action "${raw.id}": "default" must be a combo or { "macro": [...] }`);
  return compact(a);
}

// A format 1 panel (0.4–0.6) as format 2: each different key becomes an action, in the order the
// buttons use them, with that key as its default and no label (the button's is used). Keys that
// can't be pressed get no action, so their buttons become "none" with the same warning as before.
// Returns a new object; `raw` is left as it was.
function upgradePanel(raw) {
  const out = { ...raw, format: FORMAT, actions: [] };
  const byKey = new Map();
  const actionFor = (combo) => {
    const k = key(combo);
    if (!k) return undefined;
    if (!byKey.has(k)) {
      const id = 'a' + (byKey.size + 1);
      byKey.set(k, id);
      out.actions.push({ id, default: k });
    }
    return byKey.get(k);
  };
  if (Array.isArray(raw.pages)) {
    out.pages = raw.pages.map((p) => (!isObject(p) || !Array.isArray(p.buttons) ? p : {
      ...p,
      buttons: p.buttons.map((b) => {
        if (!isObject(b)) return b;
        const { key: k, keys, ...rest } = b;
        if (KEYED.has(b.type)) return { ...rest, action: actionFor(k) };
        if (b.type === 'toggle') return { ...rest, actions: Array.isArray(keys) ? keys.map(actionFor) : undefined };
        return rest;
      }),
    }));
  }
  return out;
}

// Checks a parsed panel.json. `files` (a Set of "images/…" paths present in the folder) makes
// missing images count as invalid; without it only their names are checked.
// Returns { ok, errors, warnings, panel }.
function validatePanel(raw, { files } = {}) {
  const errors = [];
  const warnings = [];
  const warn = (m) => warnings.push(m);
  const fail = (m) => ({ ok: false, errors: [m], warnings, panel: null });
  if (!isObject(raw)) return fail('panel.json must be a JSON object');
  if (raw.format === 1) raw = upgradePanel(raw);
  if (raw.format !== FORMAT) return fail(raw.format > FORMAT ? 'this panel needs a newer version of LibreShard' : '"format" must be 2');

  const cols = intIn(raw.grid?.cols, 1, LIMITS.grid);
  const rows = intIn(raw.grid?.rows, 1, LIMITS.grid);
  if (!cols || !rows) return fail(`"grid" must have "cols" and "rows" from 1 to ${LIMITS.grid}`);
  const grid = { cols, rows };

  if (!Array.isArray(raw.pages) || raw.pages.length === 0) return fail('"pages" must be a non-empty list');
  if (raw.pages.length > LIMITS.pages) return fail(`more than ${LIMITS.pages} pages`);

  // Page ids first: buttons may open any page, including later ones
  const pageIds = new Set();
  for (const [n, p] of raw.pages.entries()) {
    if (!isObject(p)) return fail(`page ${n + 1} is not an object`);
    if ((p.layout ?? 'grid') !== 'grid') return fail('this panel needs a newer version of LibreShard (unknown page layout)');
    if (typeof p.id !== 'string' || !ID.test(p.id) || pageIds.has(p.id)) return fail(`page ${n + 1} needs a unique "id" (letters, digits, - and _)`);
    pageIds.add(p.id);
  }

  // Actions before buttons, which name them
  if (raw.actions !== undefined && !Array.isArray(raw.actions)) return fail('"actions" must be a list');
  const actions = new Map();
  for (const [n, ra] of (raw.actions || []).entries()) {
    const a = cleanAction(ra, warn, `action ${n + 1}`);
    if (!a) continue;
    if (actions.has(a.id)) { warn(`action "${a.id}" is repeated`); continue; }
    actions.set(a.id, a);
  }

  const buttonIds = new Set();
  const usedIds = new Set();
  for (const p of raw.pages) for (const b of Array.isArray(p.buttons) ? p.buttons : []) if (isObject(b) && typeof b.id === 'string') usedIds.add(b.id);
  let next = 1;
  const freshId = () => { while (usedIds.has('b' + next) || buttonIds.has('b' + next)) next++; return 'b' + next++; };

  const pages = raw.pages.map((p, n) => {
    const page = { id: p.id, name: text(p.name) || `${n + 1}`, layout: 'grid', buttons: [] };
    if (p.buttons !== undefined && !Array.isArray(p.buttons)) warn(`page "${p.id}": "buttons" must be a list`);
    const taken = new Set();
    for (const [i, rb] of (Array.isArray(p.buttons) ? p.buttons : []).entries()) {
      const where = `page "${p.id}", button ${i + 1}`;
      const b = cleanButton(rb, { grid, files, warn, where, pageIds, actions });
      if (!b) continue;
      const cells = [];
      for (let c = b.col; c < b.col + b.w; c++) for (let r = b.row; r < b.row + b.h; r++) cells.push(c + ',' + r);
      if (cells.some((c) => taken.has(c))) { warn(`${where}: overlaps another button`); continue; }
      cells.forEach((c) => taken.add(c));
      // Ids are kept when valid and unique across the panel (a toggle's state is saved by id)
      if (typeof b.id !== 'string' || !ID.test(b.id) || buttonIds.has(b.id)) b.id = freshId();
      buttonIds.add(b.id);
      page.buttons.push(b);
    }
    return page;
  });

  // Only the actions some button uses stay (in the order they were listed)
  const used = new Set(pages.flatMap((p) => p.buttons.flatMap(actionsOfButton)));
  const panel = compact({
    format: FORMAT,
    grid,
    pageBar: typeof raw.pageBar === 'boolean' ? raw.pageBar : undefined,
    style: cleanStyle(raw.style, files, warn),
    actions: [...actions.values()].filter((a) => used.has(a.id)),
    pages,
  });
  if (panel.actions.length > LIMITS.actions) errors.push(`the panel has ${panel.actions.length} actions; the limit is ${LIMITS.actions}`);
  return { ok: errors.length === 0, errors, warnings, panel: errors.length ? null : panel };
}

// The actions one button runs, with what runs each: [{ id, role }], role "tap", "second" (a
// toggle's second tap), "long" or "double"
function usesOf(b) {
  const out = [];
  if (b.action) out.push({ id: b.action, role: 'tap' });
  if (b.actions) b.actions.forEach((id, i) => out.push({ id, role: i ? 'second' : 'tap' }));
  if (b.longAction) out.push({ id: b.longAction, role: 'long' });
  if (b.doubleAction) out.push({ id: b.doubleAction, role: 'double' });
  return out;
}
const actionsOfButton = (b) => usesOf(b).map((u) => u.id);

// Every key the actions of a (validated) panel press by default, without repeats (macro steps too)
function keysOf(panel) {
  const keys = new Set();
  for (const a of panel.actions) {
    if (typeof a.default === 'string') keys.add(a.default);
    else if (a.default?.macro) a.default.macro.forEach((st) => st.keys && keys.add(st.keys));
  }
  return [...keys];
}

// How actions without a name of their own are named; main passes the user's language
const NAMES = {
  key: (combo) => combo, macro: 'Macro', open: 'Open', sound: 'Sound', value: 'Slider', connector: (d) => `${d.connector}: ${d.action}`,
  builtin: (d) => (d.app || d.device ? `${d.builtin}: ${(d.app || d.device).name}` : d.builtin),
  midi: (m) => `MIDI ${m.type} ${m.number} · ch ${m.channel}`,
  long: (label) => `${label} (long press)`, double: (label) => `${label} (double tap)`,
};

// The name of each action in the PC's Actions window: { id: label }. Its own label, else the text
// of the first button that runs it (a toggle's second action takes the second state's text; a long
// press or double tap, names.long() or names.double() of it), else its key as names.key() writes
// it, else names.macro, names.open, names.sound or names.value (the editor shows the same names).
// Live data ({volume}…) is left out of a button's text.
function actionLabels(panel, names = {}) {
  const n = { ...NAMES, ...names };
  const out = {};
  for (const p of panel.pages) {
    for (const b of p.buttons) {
      for (const { id, role } of usesOf(b)) {
        if (out[id]) continue;
        const text = role === 'second' ? b.alt?.label || b.label : b.label;
        const label = text && withoutLive(text);
        if (label) out[id] = role === 'long' ? n.long(label) : role === 'double' ? n.double(label) : label;
      }
    }
  }
  for (const a of panel.actions) {
    if (a.label) out[a.id] = a.label;
    else if (!out[a.id]) {
      out[a.id] = a.default?.connector ? n.connector(a.default) : a.default?.builtin && a.kind !== 'value' ? n.builtin(a.default)
        : a.default?.midi ? n.midi(a.default.midi) : a.kind === 'value' ? n.value : typeof a.default === 'string' ? n.key(a.default) : a.default ? n.macro
        : a.kind === 'open' ? n.open : a.kind === 'sound' ? n.sound : a.id;
    }
  }
  return out;
}

// The live data a (validated) panel shows, as manifest permissions.state kinds in the usual order:
// what the tokens in its buttons' texts need, and "volume" for a slider that sets it (it follows
// the volume set some other way)
function liveKinds(panel) {
  const kinds = new Set();
  const byId = new Map(panel.actions.map((a) => [a.id, a]));
  for (const p of panel.pages) {
    for (const b of p.buttons) {
      for (const text of [b.label, b.alt?.label]) for (const m of (text || '').matchAll(LIVE_TEXT)) kinds.add(LIVE_TOKENS[m[1]]);
      if (b.type === 'slider' && byId.get(b.action)?.default?.builtin === 'volume') kinds.add('volume');
    }
  }
  return ['volume', 'media', 'system', 'app'].filter((k) => kinds.has(k));
}
const usesLive = (panel) => liveKinds(panel).length > 0 || panel.pages.some((p) => p.buttons.some((b) => b.type === 'slider'));

// The connectors whose state a (validated) panel shows, in order of first use: what buttons follow
// and what their texts show (manifest permissions.connectors). Running a connector's action needs no
// permission: it's the action's default, approved like a key.
function connectorsOf(panel) {
  const ids = new Set();
  for (const p of panel.pages) {
    for (const b of p.buttons) {
      if (b.state && b.state.connector) ids.add(b.state.connector);
      for (const text of [b.label, b.alt?.label]) for (const m of (text || '').matchAll(CONNECTOR_TEXT)) ids.add(m[1]);
    }
  }
  return [...ids];
}
const usesConnectors = (panel) => connectorsOf(panel).length > 0 || panel.actions.some((a) => a.default?.connector);
// The PC's own targets beyond the master volume, MIDI, a button following its action, or the
// GPU's use in a text (0.8.2)
const usesNative = (panel) => panel.actions.some((a) => (a.default?.builtin && a.default.builtin !== 'volume') || a.default?.midi)
  || panel.pages.some((p) => p.buttons.some((b) => b.state?.action || [b.label, b.alt?.label].some((x) => (x || '').includes('{gpu}'))));
// A default with something picked on this PC (a connector's params, a program, a device): the
// manifest has the action without it, and saving makes it this PC's binding
const pickedHere = (d) => !!(d && (d.params || d.app || d.device));

// Every image a panel uses (icons and backgrounds of buttons and toggle second states, and the panel background)
function imagesOf(panel) {
  const files = new Set();
  const icon = (i) => { if (i?.kind === 'image') files.add(i.file); };
  const bg = (f) => { if (f) files.add(f); };
  for (const p of panel.pages) {
    for (const b of p.buttons) { icon(b.icon); icon(b.alt?.icon); bg(b.bgImage); bg(b.alt?.bgImage); }
  }
  if (panel.style?.background?.kind === 'image') files.add(panel.style.background.file);
  return [...files];
}

// "Diseño de sonido" → "panel-diseno-de-sonido-3fa9"; never longer than 64 characters
function panelId(name, random = crypto.randomBytes(2).toString('hex')) {
  const slug = String(name || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64 - 'panel--'.length - random.length).replace(/-+$/, '');
  return `panel-${slug || 'panel'}-${random}`;
}

// The images that came from someone else's file (a Stream Deck profile): exporting the panel warns
function importedImages(panel) {
  const files = new Set();
  const icon = (i) => { if (i?.kind === 'image' && i.imported) files.add(i.file); };
  for (const p of panel.pages) for (const b of p.buttons) { icon(b.icon); icon(b.alt?.icon); }
  return [...files];
}

// The name an image gets in a panel: 12 hex characters of the sha256 of its PNG bytes, so the same
// image added twice is stored once
const imageFile = (png) => 'images/' + crypto.createHash('sha256').update(png).digest('hex').slice(0, 12) + '.png';

// "1.0.4" → "1.0.5"; anything else starts at "1.0.0"
function nextVersion(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(v || '').trim());
  return m ? `${m[1]}.${m[2]}.${Number(m[3]) + 1}` : '1.0.0';
}

// JSON that can sit inside a <script> and a JS string: no "</script>", no line separators
const scriptJson = (v) => JSON.stringify(v).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

// The files of a panel's shard folder, except its images: manifest.json, panel.json and layout.js,
// plus the template files (index.html, libreshard.css, …) given as { name: content }.
// `meta` is what the manifest says besides its actions: { id?, name, icon, description, author, apps,
// version, license, url } (license and url are kept as they were; the install check validates them). Without an id it's a new panel; the version goes up on every save.
// Panels made on this PC: saved by the editor here, or installed before 0.5.1, when no source was
// recorded. Panels from the gallery, a web address or a file belong to someone else, and the editor
// saves its changes to them as a copy (see copyOfPanel).
function isOwnPanel(source) { return !source || source.kind === 'editor'; }

// The copy's name: format(name) is the localized "<name> (copy)". The name is shortened so the whole
// fits the 60-character limit; the suffix never is, so the copy never looks like the original.
function copyName(name, format = (n) => `${n} (copy)`) {
  const room = Math.max(1, LIMITS.text - [...format('')].length);
  const base = text(name) || 'Panel';
  return format([...base].slice(0, room).join('').trim());
}

// Opening someone else's panel in the editor: what the copy starts with, and where it comes from.
// `id` and `meta` are the original's (manifest details, version included; a manifest may have none). The copy has no id yet,
// so saving it builds a new shard (panelId(), 1.0.0); author, license, url, apps and description
// stay, so the copy keeps the original's license notice and a link to it.
function copyOfPanel({ id, meta, format }) {
  const { version, ...rest } = meta;
  return { meta: { ...rest, name: copyName(meta.name, format) }, copiedFrom: { id, version: version || null } };
}

// The manifest's "actions": every action with a label (actionLabels) and its default
function manifestActions(panel, names) {
  const labels = actionLabels(panel, names);
  // A connector action that needs params, or a program's volume or an output, has no default in the
  // manifest: what they name is this PC's
  return panel.actions.map((a) => compact({ id: a.id, label: labels[a.id], kind: a.kind, default: pickedHere(a.default) ? undefined : a.default }));
}

// `names` (see actionLabels) names the actions that have no name of their own
function buildShard({ panel, meta = {}, template = {}, names }) {
  const state = liveKinds(panel);
  const connectors = connectorsOf(panel);
  const manifest = compact({
    id: meta.id || panelId(meta.name),
    name: text(meta.name) || 'Panel',
    author: text(meta.author),
    version: meta.id ? nextVersion(meta.version) : '1.0.0',
    icon: typeof meta.icon === 'string' && meta.icon.trim() ? meta.icon.trim().slice(0, 16) : undefined,
    description: text(meta.description, 300),
    license: typeof meta.license === 'string' ? meta.license : undefined,
    url: typeof meta.url === 'string' ? meta.url : undefined,
    minAppVersion: usesNative(panel) ? NATIVE_APP_VERSION : usesConnectors(panel) ? CONNECTOR_APP_VERSION : usesLive(panel) ? LIVE_APP_VERSION : MIN_APP_VERSION,
    apps: Array.isArray(meta.apps) && meta.apps.length ? meta.apps : undefined,
    tags: Array.isArray(meta.tags) && meta.tags.length ? meta.tags : undefined,
    actions: manifestActions(panel, names),
    permissions: state.length || connectors.length ? compact({ state: state.length ? state : undefined, connectors: connectors.length ? connectors : undefined }) : undefined,
  });
  const layout = '// Generated by LibreShard from panel.json: edit the panel in the editor instead.\n' +
    `window.LS_PANEL = ${scriptJson(panel)};\nwindow.LS_PANEL_NAME = ${scriptJson(manifest.name)};\n`;
  return {
    manifest,
    files: {
      ...template,
      'manifest.json': JSON.stringify(manifest, null, 2) + '\n',
      'panel.json': JSON.stringify(panel, null, 2) + '\n',
      'layout.js': layout,
    },
  };
}

module.exports = { WIDGETS, LIVE_TOKENS, validatePanel, liveKinds, connectorsOf, upgradePanel, keysOf, actionLabels, actionsOfButton, usesOf, imagesOf, importedImages, imageFile, buildShard, panelId, nextVersion, isOwnPanel, copyName, copyOfPanel, pickedHere, FORMAT, LIMITS, MIN_APP_VERSION };
