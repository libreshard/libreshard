// Named actions: a shard declares what its buttons do ("mute", "push to talk") with a default key,
// and the user decides on the PC which key each one presses. The tablet only names the action.
//
//   "actions": [
//     { "id": "mute", "label": { "en": "Mute", "es": "Silenciar" },
//       "default": { "windows": "ctrl+shift+f13", "linux": "ctrl+shift+f1" } },
//     { "id": "shot", "label": "Screenshot", "default": { "windows": "win+shift+s", "gnome": "print", "xfce": "shift+print" } },
//     { "id": "teams-mic", "group": "Microsoft Teams", "label": "Microphone", "default": "ctrl+shift+m" },
//     { "id": "boost", "label": "Afterburner" }
//   ]
//
// "default" is an assignment (a combo, or { "macro": [steps] }), or one per system: windows, linux,
// mac, and on Linux one per desktop (gnome, kde…), which wins over "linux". null for a system means
// "nothing there". Without a default for this system the action starts unassigned until the user
// picks something.
//
// A macro is a list of steps: { "keys": "ctrl+a" }, { "wait": 100 } (ms) or { "text": "Hello" }.
//
// "kind" (optional) says what the action is meant for: "keys" (the default), "open" or "sound". It
// only guides the PC window; the user can bind any action to anything. "open" and "sound" actions
// have no default: what they open or play is only ever chosen on the PC.
//
// "kind": "value" (0.7.2) is different: the tablet sends a number ("set"), from "min" to "max" in
// "step"s (0, 100 and 1 when left out), and the action goes to one of the PC's own targets, never to
// keys: { "builtin": "volume" } (the master volume; the range is mapped onto 0–100), or (0.8) to a
// connector's value action. With "options": true (0.8) it takes a text instead, one of a list a
// connector publishes (an OBS scene). Its default is one of those, approved like a key.
//
// Connectors (0.8): any action can go to a connector's action, { "connector": "obs", "action":
// "record.toggle" }, also as a shard's default. What the connector's action needs ("params": the
// source to mute) and a fixed value for a trigger (the scene a button picks) are part of the
// binding: chosen on the PC (or, a value, in the approved default), never sent by the tablet.
//
// The user's choices live in <userData>/action-bindings.json: { "shard-id": { "action-id": binding } },
// where a binding is { "keys": "ctrl+f13" }, { "macro": [steps] }, { "open": { kind, target, name } }
// (an app, file, folder or web page the user picked on the PC), { "sound": id } (a sound of the PC's
// library, by its hash: sounds.js), { "builtin": "volume" } (one of the PC's own targets, below) or
// { "none": true } (left unassigned on purpose), or { "connector", "action", "params"?, "value"? }.
//
// The PC's own targets (0.7.2, more in 0.8.2): { "builtin": "volume" } (the master volume) and
// { "builtin": "app-volume", "app": { exe, name } } (a program's volume) take a value action;
// { "builtin": "audio-output", "device": { id, name } } (makes that output the default) and
// { "builtin": "mic-mute" } (mutes or unmutes the microphone), { "builtin": "lock" } (locks the PC),
// { "builtin": "discord-mute" } and { "builtin": "discord-deafen" } (mute or deafen the user in
// Discord, set up in the PC's settings: live/discord.js) take a trigger. What names a program or a
// device is only picked on the PC, so a manifest's default can only be one that names nothing:
// "volume", "mic-mute", "lock", "discord-mute" or "discord-deafen".
//
// MIDI (0.8.2): { "midi": { "type": "note" | "cc" | "program", "channel": 1–16, "number": 0–127,
// "value"?: 0–127 } } sends a note (value: its velocity, 127 when left out), a control change (value:
// fixed, 127 when left out) or a program change (no value) to the MIDI port picked in the PC's
// settings. A value action takes a CC without a value: the tablet's value, mapped onto 0–127. A
// manifest may have one as its default: the port is always the PC's.
//
// "Web request" (0.8): { "http": { method, url, headers, body?, name } }, typed only on the PC, like
// what an "Open" opens: a webhook (Home Assistant, n8n, Node-RED). A header the user marked secret
// keeps no value here, only { name, secret: ref }: its value is encrypted apart (http-action.js), so
// it never reaches a backup.
const fs = require('fs');
const path = require('path');
const { parse, normalize } = require('./keys');
const { cleanLabel } = require('./shard-settings');

// Letters, digits and - _ . /, so a game shard can use the game's own action names
// ("spaceship_power/v_power_toggle"). Never starting with a dot or a slash.
const ID = /^[a-z0-9_-][a-z0-9_./-]{0,79}$/;
const MAX_ACTIONS = 300;
const MAX_COMBO = 64; // the server refuses longer combos
// Macros: steps, each wait, all waits together, and the text of all its text steps
const MACRO = { steps: 50, waitMin: 10, waitMax: 5000, waitTotal: 10000, text: 500 };
// Text steps are one line of printable text: no control characters (Enter is a keys step)
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const KINDS = ['keys', 'open', 'sound', 'value'];
// The PC's own targets: the kind of action each serves, and what it names (picked on the PC)
const BUILTIN_TARGETS = {
  volume: { kind: 'value' },
  'app-volume': { kind: 'value', names: 'app' },
  'audio-output': { kind: 'trigger', names: 'device' },
  'mic-mute': { kind: 'trigger' },
  lock: { kind: 'trigger' },
  'discord-mute': { kind: 'trigger' },
  'discord-deafen': { kind: 'trigger' },
};
const BUILTINS = Object.keys(BUILTIN_TARGETS);
// Targets with a state the tablet gets for the action (0.8.2): on/off, or a value
const STATEFUL_BUILTINS = ['app-volume', 'audio-output', 'mic-mute', 'discord-mute', 'discord-deafen'];
// What a target names: a program's executable (a file name) and a device's id, with a name to show
const BUILTIN_NAME = { exe: 260, id: 512, name: 100 };
const VALUE_LIMIT = 1e6; // min and max of a value action stay within ±this
// Connector bindings (0.8). The same shapes as connectors/manifest.js (not required here: that
// module needs manifest.js, which needs this one)
const CONNECTOR_ID = /^[a-z0-9-]{1,64}$/;
const CONNECTOR_ACTION = /^[a-z0-9_-][a-z0-9_.-]{0,63}$/;
const PARAM_ID = /^[a-z0-9_-]{1,32}$/;
const MAX_PARAMS = 5;
const MAX_TEXT_VALUE = 200; // a text value: an option of a connector's list
// A sound of the library: the first 16 hex characters of its sha256 (sounds.js)
const SOUND_ID = /^[0-9a-f]{16}$/;
// "Open": what it opens and the name the tablet sees ("Firefox", "report.pdf")
const OPEN_KINDS = ['app', 'file', 'folder', 'url'];
const MAX_TARGET = 1024;
const MAX_OPEN_NAME = 100;
// "Web request": what it sends and the name the tablet sees ("Lights on" or the host)
const HTTP = { methods: ['GET', 'POST', 'PUT'], url: 2048, headers: 10, headerValue: 1024, body: 16 * 1024, name: 100 };
const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/;
// Headers the request sets itself, and ones that could redirect or smuggle it (as connectors/net.js)
const FORBIDDEN_HEADERS = /^(host|connection|keep-alive|upgrade|content-length|transfer-encoding|te|trailer|proxy-.*|expect)$/i;
// A secret header's value, kept apart: 16 hex characters naming it
const SECRET_REF = /^[0-9a-f]{16}$/;
const SYSTEMS = ['windows', 'linux', 'mac'];
const DESKTOPS = ['gnome', 'kde', 'xfce', 'cinnamon', 'mate', 'lxqt', 'budgie'];

// A normalized combo keys.js can press, or undefined
function cleanCombo(v) {
  if (typeof v !== 'string' || !v.trim()) return undefined;
  const k = normalize(v);
  if (k.length > MAX_COMBO) return undefined;
  try { parse(k); return k; } catch { return undefined; }
}

// A macro's steps, checked against the limits. Returns { steps } or { error }.
function cleanMacro(list) {
  if (!Array.isArray(list) || !list.length) return { error: 'a macro needs a list of steps' };
  if (list.length > MACRO.steps) return { error: `a macro has more than ${MACRO.steps} steps` };
  const steps = [];
  let waits = 0;
  let text = 0;
  for (const [i, raw] of list.entries()) {
    const where = `step ${i + 1}`;
    const fields = raw && typeof raw === 'object' && !Array.isArray(raw) ? Object.keys(raw) : [];
    if (fields.length !== 1) return { error: `${where} must be { "keys" }, { "wait" } or { "text" }` };
    if (fields[0] === 'keys') {
      const k = cleanCombo(raw.keys);
      if (!k) return { error: `${where}: unknown key "${raw.keys}"` };
      steps.push({ keys: k });
    } else if (fields[0] === 'wait') {
      if (!Number.isInteger(raw.wait) || raw.wait < MACRO.waitMin || raw.wait > MACRO.waitMax) {
        return { error: `${where}: "wait" must be ${MACRO.waitMin}–${MACRO.waitMax} ms` };
      }
      waits += raw.wait;
      steps.push({ wait: raw.wait });
    } else if (fields[0] === 'text') {
      if (typeof raw.text !== 'string' || !raw.text || CONTROL.test(raw.text)) return { error: `${where}: "text" must be one line of text` };
      text += [...raw.text].length;
      steps.push({ text: raw.text });
    } else return { error: `${where} must be { "keys" }, { "wait" } or { "text" }` };
  }
  if (waits > MACRO.waitTotal) return { error: `a macro waits more than ${MACRO.waitTotal / 1000} s in all` };
  if (text > MACRO.text) return { error: `a macro types more than ${MACRO.text} characters` };
  if (!steps.some((st) => st.wait === undefined)) return { error: 'a macro needs a keys or text step' };
  return { steps };
}

// One assignment: a combo (or { keys }), or { macro: [steps] }. Returns { value: binding } or { error }.
function cleanAssignment(v) {
  if (typeof v === 'string' || (v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 1 && 'keys' in v)) {
    const combo = typeof v === 'string' ? v : v.keys;
    const k = cleanCombo(combo);
    return k ? { value: { keys: k } } : { error: `unknown key "${combo}"` };
  }
  if (v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 1 && 'macro' in v) {
    const m = cleanMacro(v.macro);
    return m.error ? m : { value: { macro: m.steps } };
  }
  return { error: 'must be a combo or { "macro": [...] }' };
}

const isAssignment = (v) => typeof v === 'string' || (v && typeof v === 'object' && !Array.isArray(v) && ('macro' in v || 'keys' in v));

// A text value (an option of a connector's list): one line, up to MAX_TEXT_VALUE characters
const isTextValue = (v) => typeof v === 'string' && v.length > 0 && v.length <= MAX_TEXT_VALUE && !CONTROL.test(v);

// A connector binding: { connector, action, params?, value? }, or null. `params` names the connector
// action's params with one text each; `value` is a text or a number, for a trigger that sets a value.
function cleanConnector(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  if (Object.keys(v).some((k) => !['connector', 'action', 'params', 'value'].includes(k))) return null;
  if (typeof v.connector !== 'string' || !CONNECTOR_ID.test(v.connector)) return null;
  if (typeof v.action !== 'string' || !CONNECTOR_ACTION.test(v.action)) return null;
  const out = { connector: v.connector, action: v.action };
  if (v.params !== undefined) {
    if (!v.params || typeof v.params !== 'object' || Array.isArray(v.params)) return null;
    const entries = Object.entries(v.params);
    if (entries.length > MAX_PARAMS || entries.some(([k, x]) => !PARAM_ID.test(k) || !isTextValue(x))) return null;
    if (entries.length) out.params = Object.fromEntries(entries);
  }
  if (v.value !== undefined) {
    if (!isTextValue(v.value) && !(typeof v.value === 'number' && Number.isFinite(v.value) && Math.abs(v.value) <= VALUE_LIMIT)) return null;
    out.value = v.value;
  }
  return out;
}

// "default": an assignment, or { system: assignment | null }. Stored as bindings ({ keys } or
// { macro }), so the rest of the code never sees a bare combo. Returns { value } or { error }.
function cleanDefault(v) {
  if (v === undefined) return { value: undefined };
  if (isAssignment(v)) return cleanAssignment(v);
  if (!v || typeof v !== 'object' || Array.isArray(v)) return { error: '"default" must be a combo, a macro or an object by system' };
  const out = {};
  for (const [where, value] of Object.entries(v)) {
    if (!SYSTEMS.includes(where) && !DESKTOPS.includes(where)) return { error: `"default" has an unknown system "${where}" (use ${[...SYSTEMS, ...DESKTOPS].join(', ')})` };
    if (value === null) { out[where] = null; continue; }
    const r = cleanAssignment(value);
    if (r.error) return { error: `${r.error} for ${where}` };
    out[where] = r.value;
  }
  return { value: { bySystem: out } };
}

// Checks the manifest's "actions". Returns { errors, actions } with a clean list.
function validateActions(list) {
  const errors = [];
  if (list === undefined) return { errors, actions: [] };
  if (!Array.isArray(list)) return { errors: ['"actions" must be a list'], actions: [] };
  if (list.length > MAX_ACTIONS) return { errors: [`"actions" has more than ${MAX_ACTIONS} entries`], actions: [] };
  const actions = [];
  const seen = new Set();
  for (const [i, raw] of list.entries()) {
    const where = `action ${i + 1}`;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { errors.push(`${where} must be an object`); continue; }
    if (typeof raw.id !== 'string' || !ID.test(raw.id)) { errors.push(`${where}: "id" must use lowercase letters, digits, "-", "_", "." or "/" (max 80)`); continue; }
    if (seen.has(raw.id)) { errors.push(`action "${raw.id}" is repeated`); continue; }
    seen.add(raw.id);
    const label = cleanLabel(raw.label);
    if (!label) { errors.push(`action "${raw.id}" needs a "label"`); continue; }
    const kind = raw.kind === undefined ? 'keys' : raw.kind;
    if (!KINDS.includes(kind)) { errors.push(`action "${raw.id}": "kind" must be one of ${KINDS.join(', ')}`); continue; }
    if (kind === 'open' && raw.default !== undefined) { errors.push(`action "${raw.id}": an "open" action can't have a default (the user picks what it opens)`); continue; }
    if (kind === 'sound' && raw.default !== undefined) { errors.push(`action "${raw.id}": a "sound" action can't have a default (the user picks the sound)`); continue; }
    const action = { id: raw.id, label, kind };
    if (raw.options !== undefined && (kind !== 'value' || raw.options !== true)) { errors.push(`action "${raw.id}": "options" can only be true, on a "value" action`); continue; }
    if (kind === 'value') {
      if (raw.options === true) {
        if (['min', 'max', 'step'].some((k) => raw[k] !== undefined)) { errors.push(`action "${raw.id}": an action with "options" has no "min", "max" or "step"`); continue; }
        action.options = true;
      } else {
        const range = cleanRange(raw);
        if (range.error) { errors.push(`action "${raw.id}": ${range.error}`); continue; }
        Object.assign(action, range.value);
      }
      if (raw.default !== undefined) {
        // A connector's value action, or (a number only) one of the PC's own targets or a MIDI CC
        const conn = cleanConnector(raw.default);
        const midi = isMidi(raw.default) ? cleanMidi(raw.default.midi) : null;
        const d = conn && conn.value === undefined && !conn.params ? conn
          : action.options ? null
            : midi ? (fitsKind('value', { midi }) ? { midi } : null)
              : cleanBuiltinDefault(raw.default, 'value');
        if (!d) { errors.push(`action "${raw.id}": a "value" action's default must be ${action.options ? '' : `{ "builtin": "${defaultBuiltins('value').join('" | "')}" }, { "midi": { "type": "cc", "channel", "number" } } or `}{ "connector": "…", "action": "…" }`); continue; }
        action.default = d;
      }
    }
    // A connector's action as the default (without params: those are picked on the PC)
    const connDefault = kind !== 'value' && raw.default && typeof raw.default === 'object' && !Array.isArray(raw.default) && 'connector' in raw.default;
    if (connDefault) {
      const d = cleanConnector(raw.default);
      if (!d || d.params) { errors.push(`action "${raw.id}": a connector default is { "connector": "…", "action": "…", "value"?: … } (params are picked on the PC)`); continue; }
    }
    // One of the PC's own triggers as the default (one that names nothing: mic-mute, lock, Discord's)
    const builtinDefault = kind === 'keys' && raw.default && typeof raw.default === 'object' && !Array.isArray(raw.default) && 'builtin' in raw.default;
    if (builtinDefault && !cleanBuiltinDefault(raw.default, 'trigger')) { errors.push(`action "${raw.id}": a builtin default is { "builtin": "${defaultBuiltins('trigger').join('" | "')}" }`); continue; }
    // A MIDI message as the default
    const midiDefault = kind === 'keys' && isMidi(raw.default);
    if (midiDefault && !cleanMidi(raw.default.midi)) { errors.push(`action "${raw.id}": a MIDI default is { "midi": { "type": "note" | "cc" | "program", "channel": 1–16, "number": 0–127, "value"?: 0–127 } }`); continue; }
    const def = kind === 'value' ? { value: action.default } : connDefault ? { value: cleanConnector(raw.default) }
      : midiDefault ? { value: { midi: cleanMidi(raw.default.midi) } }
      : builtinDefault ? { value: cleanBuiltinDefault(raw.default, 'trigger') } : cleanDefault(raw.default);
    if (def.error) { errors.push(`action "${raw.id}": ${def.error}`); continue; }
    if (raw.group !== undefined) {
      const group = cleanLabel(raw.group);
      if (!group) { errors.push(`action "${raw.id}": "group" must be text or an object by language`); continue; }
      action.group = group;
    }
    if (def.value !== undefined) action.default = def.value;
    actions.push(action);
  }
  return { errors, actions };
}

// A value action's range: { min, max, step }, 0, 100 and 1 when left out. Returns { value } or { error }.
function cleanRange(raw) {
  const num = (v, dflt) => (v === undefined ? dflt : typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= VALUE_LIMIT ? v : NaN);
  const min = num(raw.min, 0);
  const max = num(raw.max, 100);
  const step = num(raw.step, 1);
  if ([min, max, step].some(Number.isNaN)) return { error: '"min", "max" and "step" must be numbers' };
  if (!(min < max)) return { error: '"min" must be less than "max"' };
  if (!(step > 0) || step > max - min) return { error: '"step" must be more than 0 and fit between "min" and "max"' };
  return { value: { min, max, step } };
}

// A MIDI message: { type, channel, number, value? } (above), or null
const MIDI_TYPES = ['note', 'cc', 'program'];
const MIDI_RANGE = { min: 0, max: 127, step: 1 };
const midiByte = (n) => Number.isInteger(n) && n >= 0 && n <= 127;
function cleanMidi(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  if (Object.keys(v).some((k) => !['type', 'channel', 'number', 'value'].includes(k))) return null;
  if (!MIDI_TYPES.includes(v.type) || !Number.isInteger(v.channel) || v.channel < 1 || v.channel > 16 || !midiByte(v.number)) return null;
  if (v.value !== undefined && (v.type === 'program' || !midiByte(v.value))) return null;
  return { type: v.type, channel: v.channel, number: v.number, ...(v.value !== undefined ? { value: v.value } : {}) };
}
const isMidi = (v) => !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 1 && 'midi' in v;

// A name to show: one line, cut to its limit
const cleanName = (v) => (typeof v === 'string' ? v.replace(CONTROL, '').trim().slice(0, BUILTIN_NAME.name) : '');

// One of the PC's targets, with what it names: { builtin }, { builtin, app: { exe, name } } or
// { builtin, device: { id, name } }, or null. A program is its executable's file name, never a path.
function cleanBuiltin(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v) || !BUILTINS.includes(v.builtin)) return null;
  const names = BUILTIN_TARGETS[v.builtin].names;
  if (Object.keys(v).length !== (names ? 2 : 1)) return null;
  if (!names) return { builtin: v.builtin };
  const t = v[names];
  if (!t || typeof t !== 'object' || Array.isArray(t) || Object.keys(t).some((k) => !['exe', 'id', 'name'].includes(k))) return null;
  if (names === 'app') {
    const { exe } = t;
    if (typeof exe !== 'string' || !exe || exe.length > BUILTIN_NAME.exe || CONTROL.test(exe) || /[\\/]/.test(exe) || t.id !== undefined) return null;
    return { builtin: v.builtin, app: { exe, name: cleanName(t.name) || exe.replace(/\.exe$/i, '') } };
  }
  const { id } = t;
  if (typeof id !== 'string' || !id || id.length > BUILTIN_NAME.id || CONTROL.test(id) || t.exe !== undefined) return null;
  return { builtin: v.builtin, device: { id, name: cleanName(t.name) || id } };
}

// The targets a shard's default may name: those of that kind that name nothing
const defaultBuiltins = (kind) => BUILTINS.filter((b) => BUILTIN_TARGETS[b].kind === kind && !BUILTIN_TARGETS[b].names);
const cleanBuiltinDefault = (v, kind) => {
  const b = cleanBuiltin(v);
  return b && defaultBuiltins(kind).includes(b.builtin) ? b : null;
};

// Whether a value is one a value action takes: a number in its range, on one of its steps (with
// room for floating point), or a text for an action with options (whether it's in the connector's
// list is the connector host's check)
function valueFits(action, v) {
  if (action.options) return isTextValue(v);
  if (typeof v !== 'number' || !Number.isFinite(v) || v < action.min || v > action.max) return false;
  const steps = (v - action.min) / action.step;
  return Math.abs(steps - Math.round(steps)) < 1e-6 || v === action.max;
}

// A value of the action's range on the 0–100 scale of a builtin target
const toPercent = (action, v) => Math.max(0, Math.min(100, ((v - action.min) / (action.max - action.min)) * 100));

// A value of `from`'s range on `to`'s (a slider onto a connector's value action), on one of `to`'s steps
function mapRange(from, to, v) {
  const frac = Math.max(0, Math.min(1, (v - from.min) / (from.max - from.min)));
  const steps = Math.round((frac * (to.max - to.min)) / to.step);
  return Math.min(to.max, Number((to.min + steps * to.step).toPrecision(12))); // no 0.30000000000000004
}

// Whether a binding can serve an action of this kind: a value action only goes to a builtin value
// target (a number), a MIDI CC without a fixed value, or a connector's action (taking the tablet's value, so without a fixed one; a
// trigger may fix one); a builtin target serves its own kind only. Whether the connector's action
// itself fits is checked against its manifest (main.js, connectorFits). `options`: the action takes texts.
const fitsKind = (kind, b, options = false) => (b && b.builtin
  ? (BUILTIN_TARGETS[b.builtin]?.kind === 'value' ? kind === 'value' && !options : !!BUILTIN_TARGETS[b.builtin] && kind !== 'value')
  : b && b.connector ? kind !== 'value' || b.value === undefined
    : b && b.midi ? kind !== 'value' || (b.midi.type === 'cc' && b.midi.value === undefined && !options) : kind !== 'value');

// Whether a connector binding fits the connector's action (its manifest's, connectors/manifest.js):
// the action exists; its params are all given and nothing else; a value action of the shard goes to
// a value action of the same sort (texts to options, numbers to a range); a trigger goes to a
// trigger, or to a value action with a fixed value of its sort, in range.
function connectorFits(action, b, connectorAction) {
  const ca = connectorAction;
  if (!ca || !b || !b.connector) return false;
  const declared = (ca.params || []).map((p) => p.id);
  const given = Object.keys(b.params || {});
  if (given.length !== declared.length || declared.some((id) => !given.includes(id))) return false;
  if (action.kind === 'value') return ca.kind === 'value' && b.value === undefined && !!action.options === !!ca.options;
  if (ca.kind !== 'value') return b.value === undefined;
  if (ca.options) return isTextValue(b.value);
  return typeof b.value === 'number' && b.value >= ca.min && b.value <= ca.max;
}

// This PC's system and, on Linux, its desktop: { os: 'windows' | 'linux' | 'mac' | other, desktop }.
// XDG_CURRENT_DESKTOP is a list ("ubuntu:GNOME", "Budgie:GNOME", "X-Cinnamon"); its first known
// desktop wins. An unknown desktop is null, and the "linux" default applies.
function currentSystem({ platform = process.platform, env = process.env } = {}) {
  const os = { win32: 'windows', linux: 'linux', darwin: 'mac' }[platform] || platform;
  let desktop = null;
  if (os === 'linux') {
    for (const part of String(env.XDG_CURRENT_DESKTOP || '').toLowerCase().split(':')) {
      const name = part.trim().replace(/^x-/, '');
      if (DESKTOPS.includes(name)) { desktop = name; break; }
    }
  }
  return { os, desktop };
}

// The default of an action on this system, as a binding ({ keys } or { macro }), or null
function resolveDefault(action, system) {
  const d = action.default;
  if (!d) return null;
  if (!d.bySystem) return d;
  const has = (k) => Object.prototype.hasOwnProperty.call(d.bySystem, k);
  if (system.desktop && has(system.desktop)) return d.bySystem[system.desktop];
  if (has(system.os)) return d.bySystem[system.os];
  return null;
}

// What an "open" binding opens: { kind, target, name }, or null. Only the shape is checked here (a
// backup may come from another system); main.js checks the target again before opening it.
function cleanOpen(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v) || !OPEN_KINDS.includes(v.kind)) return null;
  const { target } = v;
  if (typeof target !== 'string' || !target || target.length > MAX_TARGET || CONTROL.test(target)) return null;
  if (v.kind === 'url') {
    let u;
    try { u = new URL(target); } catch { return null; }
    if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) return null;
  } else if (!/^(?:[a-zA-Z]:[\\/]|\/)/.test(target)) return null; // an absolute path, Windows or POSIX
  const name = typeof v.name === 'string' ? v.name.replace(CONTROL, '').trim().slice(0, MAX_OPEN_NAME) : '';
  const fallback = v.kind === 'url' ? new URL(target).hostname : target.split(/[\\/]/).filter(Boolean).pop();
  return { kind: v.kind, target, name: name || fallback || target };
}

// What a "Web request" binding sends: { method, url, headers: [{ name, value } | { name, secret }],
// body?, name }, or null. `secret` is the reference to a value kept encrypted apart; the PC window
// sends { name, value, secret: true } for a new one, which main.js replaces before saving.
function cleanHttp(v, { newSecrets = false } = {}) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  if (Object.keys(v).some((k) => !['method', 'url', 'headers', 'body', 'name'].includes(k))) return null;
  if (!HTTP.methods.includes(v.method)) return null;
  if (typeof v.url !== 'string' || !v.url || v.url.length > HTTP.url || CONTROL.test(v.url)) return null;
  let u;
  try { u = new URL(v.url); } catch { return null; }
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) return null;
  const list = v.headers === undefined ? [] : v.headers;
  if (!Array.isArray(list) || list.length > HTTP.headers) return null;
  const headers = [];
  for (const h of list) {
    if (!h || typeof h !== 'object' || Array.isArray(h) || typeof h.name !== 'string' || !HEADER_NAME.test(h.name) || FORBIDDEN_HEADERS.test(h.name)) return null;
    if (headers.some((x) => x.name.toLowerCase() === h.name.toLowerCase())) return null;
    const value = (x) => typeof x === 'string' && x.length <= HTTP.headerValue && !CONTROL.test(x);
    if (typeof h.secret === 'string' && SECRET_REF.test(h.secret) && h.value === undefined && Object.keys(h).length === 2) headers.push({ name: h.name, secret: h.secret });
    else if (newSecrets && h.secret === true && value(h.value) && h.value && Object.keys(h).length === 3) headers.push({ name: h.name, value: h.value, secret: true });
    else if (h.secret === undefined && value(h.value) && Object.keys(h).length === 2) headers.push({ name: h.name, value: h.value });
    else return null;
  }
  const out = { method: v.method, url: u.href, headers };
  if (v.body !== undefined && v.body !== '') {
    if (v.method === 'GET' || typeof v.body !== 'string' || Buffer.byteLength(v.body) > HTTP.body) return null;
    out.body = v.body;
  }
  const name = typeof v.name === 'string' ? v.name.replace(CONTROL, '').trim().slice(0, HTTP.name) : '';
  out.name = name || u.hostname;
  return out;
}

// One saved binding, or null if it isn't valid
function cleanBinding(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  if (v.none === true && Object.keys(v).length === 1) return { none: true };
  if (Object.keys(v).length === 1 && 'open' in v) {
    const open = cleanOpen(v.open);
    return open ? { open } : null;
  }
  if (Object.keys(v).length === 1 && 'http' in v) {
    const http = cleanHttp(v.http);
    return http ? { http } : null;
  }
  if (isMidi(v)) {
    const midi = cleanMidi(v.midi);
    return midi ? { midi } : null;
  }
  if (Object.keys(v).length === 1 && 'sound' in v) return typeof v.sound === 'string' && SOUND_ID.test(v.sound) ? { sound: v.sound } : null;
  if ('builtin' in v) return cleanBuiltin(v);
  if ('connector' in v) return cleanConnector(v);
  const r = cleanAssignment(v);
  return r.error ? null : r.value;
}

// A binding as one string, to compare and to keep as approved: the combo itself for keys (so what
// was approved before macros existed still matches), "macro:" and its steps for a macro
const bindingKey = (b) => (!b ? null : b.keys !== undefined ? b.keys : b.open ? 'open:' + JSON.stringify(b.open) : b.http ? 'http:' + JSON.stringify(b.http)
  : b.sound ? 'sound:' + b.sound : b.builtin ? 'builtin:' + b.builtin + (b.app ? ':' + b.app.exe.toLowerCase() : b.device ? ':' + b.device.id : '')
    : b.connector ? 'connector:' + JSON.stringify([b.connector, b.action, b.params || null, b.value === undefined ? null : b.value])
      : b.midi ? 'midi:' + JSON.stringify([b.midi.type, b.midi.channel, b.midi.number, b.midi.value === undefined ? null : b.midi.value])
      : 'macro:' + JSON.stringify(b.macro));

// Every combo a binding presses, and whether it types text
const bindingKeys = (b) => (!b ? [] : b.keys !== undefined ? [b.keys] : (b.macro || []).filter((st) => st.keys).map((st) => st.keys));
const isOpen = (b) => !!(b && b.open);
const bindingTypes = (b) => !!(b && b.macro && b.macro.some((st) => st.text !== undefined));

// Reads action-bindings.json: Map shard id → Map action id → binding. Invalid entries are skipped;
// invalid JSON throws, so the caller can keep what it had.
function loadBindings(file) {
  const out = new Map();
  if (!file || !fs.existsSync(file)) return out;
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('must be an object');
  for (const [shard, actions] of Object.entries(raw)) {
    if (!actions || typeof actions !== 'object' || Array.isArray(actions)) continue;
    const map = new Map();
    for (const [id, b] of Object.entries(actions)) {
      const clean = typeof id === 'string' && ID.test(id) ? cleanBinding(b) : null;
      if (clean) map.set(id, clean);
    }
    if (map.size) out.set(shard, map);
  }
  return out;
}

// Writes the bindings back, every shard's, through a temporary file so a crash never leaves half a file
function saveBindings(file, bindings) {
  const raw = {};
  for (const [shard, map] of bindings) if (map.size) raw[shard] = Object.fromEntries(map);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(raw, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

// The effective state of each action of a shard:
//   { id, label, group, kind, default, binding, custom, pending }
// default and binding: { keys }, { macro } or null (unassigned). custom: the user chose it on the PC.
// pending: its default waits for the user's approval (only defaults can be pending: what the user
// picked is theirs). `approved` is { actionId: bindingKey } from shards-state.json; bundled shards
// pass approveAll. `hasConnector(id)`: whether that connector is installed and enabled; an action
// bound to one that isn't gets `unavailable` (it does nothing, and the PC says which one it needs).
function resolveActions(actions, { system, bindings = new Map(), approved = {}, approveAll = false, hasConnector = () => false }) {
  return actions.map((a) => {
    const def = resolveDefault(a, system);
    const own = bindings.get(a.id);
    const out = { id: a.id, label: a.label, group: a.group, kind: a.kind, default: def, custom: !!own, pending: false };
    if (a.kind === 'value') Object.assign(out, a.options ? { options: true } : { min: a.min, max: a.max, step: a.step });
    // A binding saved for another kind (the shard changed the action's kind) doesn't apply
    if (own) out.binding = own.none || !fitsKind(a.kind, own, a.options) ? null : own;
    else if (def) {
      out.binding = def;
      out.pending = !approveAll && approved[a.id] !== bindingKey(def);
    } else out.binding = null;
    out.unavailable = !!(out.binding && out.binding.connector && !hasConnector(out.binding.connector));
    return out;
  });
}

// What the tablet gets: { actionId: { keys } | { macro: true } | { open: name } | { http: name } | { sound: true } |
// { builtin, name? } | { connector: id } | { midi: true } | null }, null when the action can't run now. A target
// that names a program or a device gives its name only (never a device's id)
// (unassigned, its default still waits for approval, or its connector isn't there). A macro's steps,
// what an action opens (its path or address), a web request (its address, headers and body) and a
// connector action's params stay on the PC: the
// tablet only gets a name to show.
function publicActions(resolved) {
  const pub = (b) => (b.keys !== undefined ? { keys: b.keys } : b.open ? { open: b.open.name } : b.http ? { http: b.http.name } : b.sound ? { sound: true }
    : b.builtin ? { builtin: b.builtin, ...(b.app || b.device ? { name: (b.app || b.device).name } : {}) } : b.connector ? { connector: b.connector } : b.midi ? { midi: true } : { macro: true });
  return Object.fromEntries(resolved.map((a) => [a.id, a.binding && !a.pending && !a.unavailable ? pub(a.binding) : null]));
}

// Actions that press the same keys: [{ keys, actions: [id…] }], for the PC's warnings
function conflicts(resolved) {
  const by = new Map();
  for (const a of resolved) {
    if (!a.binding || a.binding.keys === undefined) continue;
    const list = by.get(a.binding.keys) || [];
    list.push(a.id);
    by.set(a.binding.keys, list);
  }
  return [...by].filter(([, ids]) => ids.length > 1).map(([keys, ids]) => ({ keys, actions: ids }));
}

module.exports = {
  validateActions, currentSystem, resolveDefault, cleanBinding, cleanCombo, cleanMacro, cleanOpen, loadBindings, saveBindings,
  resolveActions, publicActions, conflicts, bindingKey, bindingKeys, bindingTypes, isOpen, valueFits, toPercent, fitsKind,
  cleanConnector, connectorFits, mapRange, isTextValue, cleanHttp, cleanMidi, MIDI_RANGE,
  ID, MAX_ACTIONS, HTTP, SECRET_REF, MACRO, OPEN_KINDS, SOUND_ID, SYSTEMS, DESKTOPS, BUILTINS, BUILTIN_TARGETS, STATEFUL_BUILTINS, MAX_TEXT_VALUE,
  cleanBuiltin, cleanBuiltinDefault, defaultBuiltins,
};
