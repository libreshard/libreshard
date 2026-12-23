// The installed connectors: the ones bundled with LibreShard (read-only, in the app) and the ones the
// user installed (<userData>/connectors/<id>/). Their state lives in <userData>/connectors.json:
//
//   { "obs": { "enabled": true, "settings": { "host": "127.0.0.1" }, "secrets": { "password": "…" },
//              "source": { "kind": "file" } },
//     "elite": { "files": { "journal": "C:\\Users\\…\\Elite Dangerous" } } }
//
// "files" (0.8.1) are the paths the user picked on the PC for the manifest's "files" entries. They
// stay here: the connector reads through connectors/files.js and never learns them.
//
// Secrets are kept encrypted by `secrets.encrypt` (safeStorage in the app; it may be async) and only
// decrypted for the connector itself (forConnector). They never reach the PC window: it only learns
// whether one is set.
// A connector's own data (Connector.store) goes to <userData>/connector-data/<id>.json.
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { validateConnector, mainFile } = require('./manifest');
const { resolveValues, checkValues, cleanValue } = require('../shard-settings');

const DATA_MAX = 256 * 1024;
const SOURCE_KINDS = ['file', 'url', 'gallery'];

// A plain-text "encryption", for tests and for systems where safeStorage isn't available
const plainSecrets = { encrypt: (s) => 'plain:' + Buffer.from(s, 'utf8').toString('base64'), decrypt: (s) => Buffer.from(String(s).replace(/^plain:/, ''), 'base64').toString('utf8') };

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

// Writes through a temporary file, so a crash mid-write never leaves half a file
function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

class ConnectorStore extends EventEmitter {
  // dir: where the user's connectors go; bundledDir: the app's own; stateFile: connectors.json;
  // dataDir: each connector's own data; secrets: { encrypt, decrypt }
  constructor({ dir, bundledDir = null, stateFile, dataDir, appVersion, secrets = plainSecrets }) {
    super();
    Object.assign(this, { dir, bundledDir, stateFile, dataDir, appVersion, secrets });
    this.entries = new Map();
    this.rejected = [];
    this.state = readJson(stateFile, {});
    if (!this.state || typeof this.state !== 'object' || Array.isArray(this.state)) this.state = {};
  }

  saveState() { writeJson(this.stateFile, this.state); }

  // Reads every connector folder again. A folder that doesn't validate is listed in `rejected`.
  load() {
    this.entries.clear();
    this.rejected = [];
    const scan = (base, bundled) => {
      if (!base || !fs.existsSync(base)) return;
      for (const d of fs.readdirSync(base, { withFileTypes: true })) {
        if (!d.isDirectory() || d.name.startsWith('.')) continue;
        const root = path.join(base, d.name);
        const raw = readJson(path.join(root, 'manifest.json'), null);
        const { ok, errors, manifest } = validateConnector(raw, { appVersion: this.appVersion });
        const problems = [...errors];
        if (ok && manifest.id !== d.name) problems.push(`the folder must be named like its id ("${manifest.id}")`);
        if (ok && (!mainFile(root, manifest) || !fs.existsSync(mainFile(root, manifest)))) problems.push(`"${manifest.main}" is missing`);
        if (ok && bundled === false && this.entries.get(manifest.id)?.bundled) problems.push(`the id "${manifest.id}" belongs to a connector bundled with LibreShard`);
        if (problems.length) { this.rejected.push({ folder: d.name, root, errors: problems }); continue; }
        this.entries.set(manifest.id, { id: manifest.id, root, manifest, bundled });
      }
    };
    scan(this.bundledDir, true);
    scan(this.dir, false);
    this.emit('change');
  }

  all() { return [...this.entries.values()].map((e) => this.view(e)); }

  get(id) {
    const e = this.entries.get(id);
    return e ? this.view(e) : null;
  }

  // A bundled connector starts off until the user turns it on: each one running costs a hidden page,
  // and most need setting up in the other program first (OBS's WebSocket server is off by default).
  // One the user installed starts on, since they just approved it.
  view(e) {
    const s = this.state[e.id] || {};
    return { ...e, enabled: typeof s.enabled === 'boolean' ? s.enabled : !e.bundled, source: s.source || null };
  }

  require(id) {
    const e = this.get(id);
    if (!e) throw new Error('Unknown connector');
    return e;
  }

  // Copies a connector checked by the installer into the user's folder (replacing an older version).
  // Its settings and secrets stay; it starts enabled, since the user just approved it.
  install(sourceDir, manifest, { source } = {}) {
    const existing = this.entries.get(manifest.id);
    if (existing?.bundled) throw new Error(`The id "${manifest.id}" belongs to a connector bundled with LibreShard`);
    const target = path.join(this.dir, manifest.id);
    if (fs.existsSync(target)) fs.rmSync(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    fs.mkdirSync(this.dir, { recursive: true });
    // Links inside the source are skipped: an installed connector is plain files only
    fs.cpSync(sourceDir, target, { recursive: true, filter: (src) => !fs.lstatSync(src).isSymbolicLink() });
    // From the gallery (0.8.2), the entry's id, to tell when it has a new version
    const clean = source && SOURCE_KINDS.includes(source.kind) ? {
      kind: source.kind,
      ...(typeof source.host === 'string' ? { host: source.host.slice(0, 253) } : {}),
      ...(source.kind === 'gallery' && typeof source.id === 'string' && /^[a-z0-9-]{1,64}$/.test(source.id) ? { id: source.id } : {}),
    } : null;
    this.state[manifest.id] = { ...this.state[manifest.id], enabled: true, ...(clean ? { source: clean } : {}) };
    this.saveState();
    this.load();
    return this.get(manifest.id);
  }

  // Removes a user connector with its settings, secrets and data. Bundled ones can only be disabled.
  uninstall(id) {
    const e = this.require(id);
    if (e.bundled) throw new Error('A bundled connector can only be disabled');
    fs.rmSync(e.root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    delete this.state[id];
    this.saveState();
    fs.rmSync(this.dataFile(id), { force: true });
    this.load();
  }

  setEnabled(id, on) {
    this.require(id);
    this.state[id] = { ...this.state[id], enabled: on === true };
    this.saveState();
    this.emit('change');
  }

  /* ---------- Settings and secrets ---------- */

  // The settings the PC window shows: values (no secrets) and which secrets are set
  settingsOf(id) {
    const e = this.require(id);
    const saved = this.state[id] || {};
    const secrets = {};
    for (const item of e.manifest.settings) if (item.type === 'secret') secrets[item.id] = typeof saved.secrets?.[item.id] === 'string';
    return { values: resolveValues(e.manifest.settings, saved.settings), secrets };
  }

  // Everything the connector itself gets: values and decrypted secrets ('' when not set or when it
  // can't be decrypted any more, for example after moving the profile to another PC)
  async forConnector(id) {
    const e = this.require(id);
    const { values } = this.settingsOf(id);
    const saved = this.state[id]?.secrets || {};
    for (const item of e.manifest.settings) {
      if (item.type !== 'secret') continue;
      let v = '';
      if (typeof saved[item.id] === 'string') {
        try { v = await this.secrets.decrypt(saved[item.id]); } catch { v = ''; }
        if (typeof v !== 'string') v = '';
      }
      values[item.id] = v;
    }
    return values;
  }

  // Values from the PC window. Non-secret ones are checked like a shard's; a secret is replaced when
  // a text is given, removed when it's '' and left alone when it's missing.
  async setSettings(id, values) {
    const e = this.require(id);
    if (!values || typeof values !== 'object' || Array.isArray(values)) throw new Error('Settings must be an object');
    const plain = {};
    const secretUpdates = {};
    for (const [k, v] of Object.entries(values)) {
      const item = e.manifest.settings.find((s) => s.id === k);
      if (item?.type === 'secret') {
        if (cleanValue(item, v) === undefined) throw new Error(`Invalid value for "${k}"`);
        secretUpdates[k] = v;
      } else plain[k] = v;
    }
    const clean = checkValues(e.manifest.settings, plain);
    const encrypted = {};
    for (const [k, v] of Object.entries(secretUpdates)) if (v !== '') encrypted[k] = await this.secrets.encrypt(v);
    // Read the state only now: it may have changed while encrypting
    const s = { ...this.state[id] };
    s.settings = { ...s.settings, ...clean };
    const secrets = { ...s.secrets };
    for (const [k, v] of Object.entries(secretUpdates)) {
      if (v === '') delete secrets[k];
      else secrets[k] = encrypted[k];
    }
    s.secrets = secrets;
    this.state[id] = s;
    this.saveState();
    this.emit('settings', id);
  }

  // Back to the manifest's defaults, and no secrets
  resetSettings(id) {
    this.require(id);
    this.state[id] = { ...this.state[id], settings: {}, secrets: {} };
    this.saveState();
    this.emit('settings', id);
  }

  /* ---------- Files it may read (0.8.1) ---------- */

  // { entryId: path | null } for every "files" entry of the manifest
  filesOf(id) {
    const e = this.require(id);
    const saved = this.state[id]?.files || {};
    const out = {};
    for (const f of e.manifest.files || []) out[f.id] = typeof saved[f.id] === 'string' ? saved[f.id] : null;
    return out;
  }

  fileOf(id, entryId) { return this.filesOf(id)[entryId] ?? null; }

  // The path the user picked in a dialog on the PC, or null to forget it. The connector starts
  // again with it, like with new settings.
  setFile(id, entryId, picked) {
    const e = this.require(id);
    if (!(e.manifest.files || []).some((f) => f.id === entryId)) throw new Error('Unknown file entry');
    if (picked !== null && (typeof picked !== 'string' || !path.isAbsolute(picked) || picked.length > 1024)) throw new Error('Invalid path');
    const files = { ...this.state[id]?.files };
    if (picked === null) delete files[entryId];
    else files[entryId] = picked;
    this.state[id] = { ...this.state[id], files };
    this.saveState();
    this.emit('settings', id);
  }

  /* ---------- The connector's own data (Connector.store) ---------- */

  dataFile(id) { return path.join(this.dataDir, id + '.json'); }

  data(id) {
    this.require(id);
    return readJson(this.dataFile(id), null);
  }

  setData(id, value) {
    this.require(id);
    const text = JSON.stringify(value === undefined ? null : value);
    if (Buffer.byteLength(text) > DATA_MAX) throw new Error(`A connector can keep up to ${DATA_MAX / 1024} KB`);
    fs.mkdirSync(this.dataDir, { recursive: true });
    const tmp = this.dataFile(id) + '.tmp';
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, this.dataFile(id));
  }
}

module.exports = { ConnectorStore, plainSecrets, DATA_MAX };
