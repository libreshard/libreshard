// Connector manifests (0.8). A connector is a small program that runs on the PC, in a hidden,
// sandboxed page without Node (connectors/host.js), and talks to another program through its API:
// OBS, Home Assistant, a game. It offers actions and state to shards. It has no network of its
// own: LibreShard opens each connection for it (connectors/net.js), only to the destinations below.
//
//   {
//     "id": "obs", "type": "connector", "name": "OBS Studio", "version": "1.0.0",
//     "author": "LibreShard", "license": "Apache-2.0", "minAppVersion": "0.8.0",
//     "main": "connector.js",
//     "connect": ["ws://{host}:{port}"],
//     "settings": [
//       { "id": "host", "type": "host", "label": "Address", "default": "127.0.0.1" },
//       { "id": "port", "type": "number", "label": "Port", "default": 4455, "min": 1, "max": 65535 },
//       { "id": "password", "type": "secret", "label": "Password" }
//     ],
//     "actions": [
//       { "id": "record.toggle", "label": { "en": "Start/stop recording", "es": "Grabar/parar" } },
//       { "id": "scene", "label": "Scene", "kind": "value", "options": "scenes" },
//       { "id": "input.mute", "label": "Mute a source", "params": [{ "id": "input", "label": "Source", "from": "inputs" }] }
//     ],
//     "state": [
//       { "id": "recording", "type": "boolean", "label": "Recording" },
//       { "id": "scene", "type": "string", "label": "Active scene" },
//       { "id": "scenes", "type": "list", "label": "Scenes" },
//       { "id": "inputs", "type": "list", "label": "Sources" }
//     ]
//   }
//
// "connect": where the connector may connect, as scheme://host:port. The scheme is ws, wss, http or
// https (the path doesn't matter), or (0.8.1) tcp or udp, for a socket of bytes, which need a port
// and have no path (an audio mixer's "udp://192.168.1.20:10023"). The host and the port can name a
// setting in braces ({host} needs a "host" setting, {port} a "number" one): the user picks them on
// the PC (OBS on another PC).
//
// "actions": what the connector does when a shard's button runs it. A plain action is a trigger.
// "kind": "value" takes a number in "min"–"max" by "step", or one of the texts of a list (a "list"
// in "state", named by "options"). "params" are picked on the PC when the user assigns the action
// (the source to mute), from a list in "state"; the tablet never sends them.
//
// "state": what the connector publishes (Connector.setState) for the shards that declare it.
const path = require('path');
const { isIP } = require('net');
const { validateSchema, cleanLabel } = require('../shard-settings');
const { compareVersions, versionParts, httpsUrl, LICENSE, ID } = require('../manifest');
const { isLoopback, isPrivateAddress } = require('../net');

const LIMITS = { actions: 100, state: 100, connect: 20, params: 5, files: 200, bytes: 5 * 1024 * 1024, jsBytes: 1024 * 1024 };
// Action and state ids: letters, digits and - _ . (OBS's "record.toggle")
const KEY = /^[a-z0-9_-][a-z0-9_.-]{0,63}$/;
const MAIN = /^[a-z0-9_-]+(\/[a-z0-9_-]+)*\.m?js$/i;
// Each scheme with its default port; tcp and udp have none, so their destinations give one
const SCHEMES = { ws: 80, wss: 443, http: 80, https: 443, tcp: null, udp: null };
const STATE_TYPES = ['boolean', 'number', 'string', 'list'];
const PLACEHOLDER = /^\{([a-z0-9_-]{1,32})\}$/;
// scheme://host[:port][/path]; the host and the port may be {setting}
const DEST = /^([a-z]+):\/\/(\{[a-z0-9_-]{1,32}\}|\[[0-9a-f:.]+\]|[a-z0-9.-]{1,253})(?::(\{[a-z0-9_-]{1,32}\}|\d{1,5}))?(\/\S*)?$/i;

// What kind of place a literal host is, for the review: this PC, the user's network or the internet
function hostKind(host) {
  if (host === 'localhost' || (isIP(host) && isLoopback(host))) return 'local';
  if (isIP(host)) return isPrivateAddress(host) ? 'lan' : 'internet';
  if (host.endsWith('.local')) return 'lan';
  return 'internet';
}

// One "connect" entry: { scheme, host: { value } | { setting }, port: { value } | { setting }, kind, text }
// or an error message. `settings` is the clean schema, to check the placeholders.
function parseDestination(raw, settings) {
  if (typeof raw !== 'string' || raw.length > 300) return 'must be text of up to 300 characters';
  const m = DEST.exec(raw.trim());
  if (!m) return 'must look like "ws://127.0.0.1:4455" or "ws://{host}:{port}"';
  const scheme = m[1].toLowerCase();
  if (!(scheme in SCHEMES)) return `the scheme must be ${Object.keys(SCHEMES).join(', ')}`;
  const out = { scheme, text: raw.trim() };
  if (SCHEMES[scheme] === null && m[4] !== undefined) return `a ${scheme} destination has no path`;
  const hostPh = PLACEHOLDER.exec(m[2]);
  if (hostPh) {
    const s = settings.find((x) => x.id === hostPh[1]);
    if (!s || s.type !== 'host') return `{${hostPh[1]}} must name a "host" setting`;
    out.host = { setting: s.id };
    out.kind = 'user';
  } else {
    const host = m[2].toLowerCase().replace(/^\[|\]$/g, '');
    if (!isIP(host) && !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/.test(host)) return 'has an invalid host';
    out.host = { value: host };
    out.kind = hostKind(host);
  }
  if (m[3] === undefined) {
    if (SCHEMES[scheme] === null) return `a ${scheme} destination needs a port`;
    out.port = { value: SCHEMES[scheme] };
  }
  else {
    const portPh = PLACEHOLDER.exec(m[3]);
    if (portPh) {
      const s = settings.find((x) => x.id === portPh[1]);
      if (!s || s.type !== 'number') return `{${portPh[1]}} must name a "number" setting`;
      out.port = { setting: s.id };
    } else {
      const port = Number(m[3]);
      if (!Number.isInteger(port) || port < 1 || port > 65535) return 'has a port outside 1–65535';
      out.port = { value: port };
    }
  }
  return out;
}

function validateState(list, errors) {
  if (list === undefined) return [];
  if (!Array.isArray(list)) { errors.push('"state" must be a list'); return []; }
  if (list.length > LIMITS.state) { errors.push(`"state" has more than ${LIMITS.state} entries`); return []; }
  const out = [];
  for (const [i, raw] of list.entries()) {
    const where = `state ${i + 1}`;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { errors.push(`${where} must be an object`); continue; }
    if (typeof raw.id !== 'string' || !KEY.test(raw.id)) { errors.push(`${where}: "id" must use lowercase letters, digits, "-", "_" or "." (max 64)`); continue; }
    if (out.some((s) => s.id === raw.id)) { errors.push(`state "${raw.id}" is repeated`); continue; }
    if (!STATE_TYPES.includes(raw.type)) { errors.push(`state "${raw.id}": "type" must be one of ${STATE_TYPES.join(', ')}`); continue; }
    const label = cleanLabel(raw.label);
    if (!label) { errors.push(`state "${raw.id}" needs a "label"`); continue; }
    out.push({ id: raw.id, type: raw.type, label });
  }
  return out;
}

function validateActions(list, state, errors) {
  if (list === undefined) return [];
  if (!Array.isArray(list)) { errors.push('"actions" must be a list'); return []; }
  if (list.length > LIMITS.actions) { errors.push(`"actions" has more than ${LIMITS.actions} entries`); return []; }
  const isList = (name) => state.some((s) => s.id === name && s.type === 'list');
  const out = [];
  for (const [i, raw] of list.entries()) {
    const where = `action ${i + 1}`;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { errors.push(`${where} must be an object`); continue; }
    if (typeof raw.id !== 'string' || !KEY.test(raw.id)) { errors.push(`${where}: "id" must use lowercase letters, digits, "-", "_" or "." (max 64)`); continue; }
    if (out.some((a) => a.id === raw.id)) { errors.push(`action "${raw.id}" is repeated`); continue; }
    const label = cleanLabel(raw.label);
    if (!label) { errors.push(`action "${raw.id}" needs a "label"`); continue; }
    const a = { id: raw.id, label };
    if (raw.group !== undefined) {
      const group = cleanLabel(raw.group);
      if (!group) { errors.push(`action "${raw.id}": "group" must be text`); continue; }
      a.group = group;
    }
    if (raw.kind !== undefined && raw.kind !== 'value') { errors.push(`action "${raw.id}": "kind" can only be "value"`); continue; }
    if (raw.kind === 'value') {
      a.kind = 'value';
      if (raw.options !== undefined) {
        if (typeof raw.options !== 'string' || !isList(raw.options)) { errors.push(`action "${raw.id}": "options" must name a "list" in "state"`); continue; }
        a.options = raw.options;
      } else {
        const n = (k, d) => (raw[k] === undefined ? d : raw[k]);
        a.min = n('min', 0);
        a.max = n('max', 100);
        a.step = n('step', 1);
        if (![a.min, a.max, a.step].every((x) => typeof x === 'number' && Number.isFinite(x)) || a.min >= a.max || a.step <= 0) {
          errors.push(`action "${raw.id}": "min", "max" and "step" must be numbers, with min below max and a step above 0`);
          continue;
        }
      }
    } else if (['min', 'max', 'step', 'options'].some((k) => raw[k] !== undefined)) {
      errors.push(`action "${raw.id}": "min", "max", "step" and "options" need "kind": "value"`);
      continue;
    }
    if (raw.params !== undefined) {
      if (!Array.isArray(raw.params) || raw.params.length > LIMITS.params) { errors.push(`action "${raw.id}": "params" must be a list of up to ${LIMITS.params}`); continue; }
      const params = [];
      for (const p of raw.params) {
        const plabel = p && cleanLabel(p.label);
        if (!p || typeof p.id !== 'string' || !/^[a-z0-9_-]{1,32}$/.test(p.id) || !plabel || params.some((x) => x.id === p.id)) {
          errors.push(`action "${raw.id}": each param needs a unique "id" (lowercase letters, digits, "-" or "_") and a "label"`);
          break;
        }
        if (typeof p.from !== 'string' || !isList(p.from)) { errors.push(`action "${raw.id}": param "${p.id}" must take its values "from" a "list" in "state"`); break; }
        params.push({ id: p.id, label: plabel, from: p.from });
      }
      if (params.length !== raw.params.length) continue;
      if (params.length) a.params = params;
    }
    out.push(a);
  }
  return out;
}

// Checks a parsed manifest.json of a connector. Returns { ok, errors, manifest }, keeping only the
// known fields, cleaned up. `appVersion`: LibreShard's own, for "minAppVersion".
function validateConnector(m, { appVersion } = {}) {
  const errors = [];
  if (!m || typeof m !== 'object' || Array.isArray(m)) return { ok: false, errors: ['manifest must be a JSON object'], manifest: null };
  if (m.type !== 'connector') errors.push('"type" must be "connector"');
  if (typeof m.id !== 'string' || !ID.test(m.id)) errors.push('"id" must use only lowercase letters, digits and hyphens (max 64)');
  const text = (field, max) => {
    if (m[field] === undefined) return undefined;
    if (typeof m[field] !== 'string') { errors.push(`"${field}" must be text`); return undefined; }
    return m[field].trim().slice(0, max) || undefined;
  };
  const out = {
    id: m.id,
    type: 'connector',
    name: text('name', 60),
    author: text('author', 60),
    version: text('version', 20),
    icon: text('icon', 16),
    description: text('description', 300),
  };
  if (m.license !== undefined) {
    if (typeof m.license !== 'string' || !LICENSE.test(m.license.trim())) errors.push('"license" must be an SPDX license identifier, such as "MIT"');
    else out.license = m.license.trim();
  }
  if (m.url !== undefined) {
    const url = httpsUrl(m.url);
    if (!url) errors.push('"url" must be an https:// address of up to 300 characters');
    else out.url = url;
  }

  const main = m.main === undefined ? 'connector.js' : m.main;
  if (typeof main !== 'string' || main.length > 100 || !MAIN.test(main)) errors.push('"main" must be the path of a .js or .mjs file inside the connector, such as "connector.js"');
  else out.main = main;

  const settings = validateSchema(m.settings, { connector: true });
  errors.push(...settings.errors);
  out.settings = settings.schema;

  out.connect = [];
  if (m.connect !== undefined) {
    if (!Array.isArray(m.connect)) errors.push('"connect" must be a list');
    else if (m.connect.length > LIMITS.connect) errors.push(`"connect" has more than ${LIMITS.connect} entries`);
    else {
      for (const raw of m.connect) {
        const d = parseDestination(raw, out.settings);
        if (typeof d === 'string') errors.push(`"connect" entry ${JSON.stringify(String(raw).slice(0, 60))} ${d}`);
        else out.connect.push(d);
      }
    }
  }

  out.state = validateState(m.state, errors);
  out.actions = validateActions(m.actions, out.state, errors);

  if (m.minAppVersion !== undefined) {
    if (!versionParts(m.minAppVersion)) errors.push('"minAppVersion" must look like "1.2.3"');
    else {
      out.minAppVersion = m.minAppVersion.trim();
      if (appVersion && compareVersions(appVersion, out.minAppVersion) < 0) errors.push(`needs LibreShard ${out.minAppVersion} or newer (this is ${appVersion})`);
    }
  }
  return { ok: errors.length === 0, errors, manifest: out };
}

// The main file inside a connector's folder, or null if it would be outside or isn't there
function mainFile(root, manifest) {
  const file = path.resolve(root, manifest.main);
  return file.startsWith(path.resolve(root) + path.sep) ? file : null;
}

// What an update adds, for the review: destinations, actions, state and secrets the installed
// version didn't have
function diff(before, after) {
  const has = (list, x, key) => list.some((y) => key(y) === key(x));
  const dest = (d) => d.text;
  const id = (x) => x.id;
  return {
    fromVersion: before.version || null,
    addedConnect: after.connect.filter((d) => !has(before.connect, d, dest)).map(dest),
    addedActions: after.actions.filter((a) => !has(before.actions, a, id)).map(id),
    addedState: after.state.filter((s) => !has(before.state, s, id)).map(id),
    addedSecrets: after.settings.filter((s) => s.type === 'secret' && !before.settings.some((b) => b.id === s.id && b.type === 'secret')).map(id),
  };
}

module.exports = { validateConnector, parseDestination, hostKind, mainFile, diff, LIMITS, KEY, SCHEMES };
