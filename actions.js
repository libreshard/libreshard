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
// "default" is a combo, or one per system: windows, linux, mac, and on Linux one per desktop
// (gnome, kde…), which wins over "linux". null for a system means "no key there". Without a default
// for this system the action starts unassigned until the user picks a key.
//
// The user's choices live in <userData>/action-bindings.json: { "shard-id": { "action-id": binding } },
// where a binding is { "keys": "ctrl+f13" } or { "none": true } (left unassigned on purpose).
const fs = require('fs');
const path = require('path');
const { parse, normalize } = require('./keys');
const { cleanLabel } = require('./shard-settings');

// Letters, digits and - _ . /, so a game shard can use the game's own action names
// ("spaceship_power/v_power_toggle"). Never starting with a dot or a slash.
const ID = /^[a-z0-9_-][a-z0-9_./-]{0,79}$/;
const MAX_ACTIONS = 300;
const MAX_COMBO = 64; // the server refuses longer combos
const KINDS = ['keys'];
const SYSTEMS = ['windows', 'linux', 'mac'];
const DESKTOPS = ['gnome', 'kde', 'xfce', 'cinnamon', 'mate', 'lxqt', 'budgie'];

// A normalized combo keys.js can press, or undefined
function cleanCombo(v) {
  if (typeof v !== 'string' || !v.trim()) return undefined;
  const k = normalize(v);
  if (k.length > MAX_COMBO) return undefined;
  try { parse(k); return k; } catch { return undefined; }
}

// "default": a combo, or { system: combo | null }. Returns { value } or { error }.
function cleanDefault(v) {
  if (v === undefined) return { value: undefined };
  if (typeof v === 'string') {
    const k = cleanCombo(v);
    return k ? { value: k } : { error: `unknown key "${v}"` };
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return { error: '"default" must be a combo or an object by system' };
  const out = {};
  for (const [where, combo] of Object.entries(v)) {
    if (!SYSTEMS.includes(where) && !DESKTOPS.includes(where)) return { error: `"default" has an unknown system "${where}" (use ${[...SYSTEMS, ...DESKTOPS].join(', ')})` };
    if (combo === null) { out[where] = null; continue; }
    const k = cleanCombo(combo);
    if (!k) return { error: `unknown key "${combo}" for ${where}` };
    out[where] = k;
  }
  return { value: out };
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
    const def = cleanDefault(raw.default);
    if (def.error) { errors.push(`action "${raw.id}": ${def.error}`); continue; }
    const action = { id: raw.id, label, kind };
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

// The default combo of an action on this system, or null
function resolveDefault(action, system) {
  const d = action.default;
  if (d === undefined) return null;
  if (typeof d === 'string') return d;
  if (system.desktop && Object.prototype.hasOwnProperty.call(d, system.desktop)) return d[system.desktop];
  if (Object.prototype.hasOwnProperty.call(d, system.os)) return d[system.os];
  return null;
}

// One saved binding, or null if it isn't valid
function cleanBinding(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  if (v.none === true) return { none: true };
  const keys = cleanCombo(v.keys);
  return keys ? { keys } : null;
}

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
// binding: { keys } or null (unassigned). custom: the user chose it on the PC. pending: its default
// key waits for the user's approval (only defaults can be pending: what the user picked is theirs).
// `approved` is { actionId: combo } from shards-state.json; bundled shards pass approveAll.
function resolveActions(actions, { system, bindings = new Map(), approved = {}, approveAll = false }) {
  return actions.map((a) => {
    const def = resolveDefault(a, system);
    const own = bindings.get(a.id);
    const out = { id: a.id, label: a.label, group: a.group, kind: a.kind, default: def, custom: !!own, pending: false };
    if (own) out.binding = own.none ? null : { keys: own.keys };
    else if (def) {
      out.binding = { keys: def };
      out.pending = !approveAll && approved[a.id] !== def;
    } else out.binding = null;
    return out;
  });
}

// What the tablet gets: { actionId: { keys } | null }, null when the action can't be pressed now
// (unassigned, or its default still waits for approval)
function publicActions(resolved) {
  return Object.fromEntries(resolved.map((a) => [a.id, a.binding && !a.pending ? { keys: a.binding.keys } : null]));
}

// Actions that press the same keys: [{ keys, actions: [id…] }], for the PC's warnings
function conflicts(resolved) {
  const by = new Map();
  for (const a of resolved) {
    if (!a.binding) continue;
    const list = by.get(a.binding.keys) || [];
    list.push(a.id);
    by.set(a.binding.keys, list);
  }
  return [...by].filter(([, ids]) => ids.length > 1).map(([keys, ids]) => ({ keys, actions: ids }));
}

module.exports = {
  validateActions, currentSystem, resolveDefault, cleanBinding, cleanCombo, loadBindings, saveBindings,
  resolveActions, publicActions, conflicts, ID, MAX_ACTIONS, SYSTEMS, DESKTOPS,
};
