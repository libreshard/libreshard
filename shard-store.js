// The shard registry: loads and validates shard folders, applies the user's approvals, enabled state
// and app rules, installs and uninstalls, and reloads when the user's shard folder changes.
//
// Approvals (<userData>/shards-state.json): a user shard may only type the keys the user approved.
// Bundled shards ship with the app and are approved as they are. If a manifest gains keys (edited by
// hand, or a shard under development), the new keys stay blocked until approved again.
// Named actions (actions.js) work the same way: approving a shard approves each action's default key
// on this system ("approvedActions"), and a new action or a changed default waits for approval. A key
// the user picks on the PC (<userData>/action-bindings.json) needs no approval: the user chose it.
// Live data (permissions.state) too: approving approves the kinds the manifest asks for
// ("approvedState"), and a kind an update adds waits, read by no one, until approved again.
// The mouse (permissions.pointer) as well ("approvedPointer"): a shard that asks for it in an update
// can't use it until approved again. And the state of connectors (permissions.connectors, 0.8,
// "approvedConnectors"): a connector an update adds is read by no one until approved again.
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { validateManifest } = require('./manifest');
const { normalizeApp, appLabel, exeKey } = require('./focus/apps');
const { resolveValues, checkValues, cleanValue } = require('./shard-settings');
const { currentSystem, resolveActions, resolveDefault, publicActions, cleanBinding, loadBindings, saveBindings, bindingKey, fitsKind } = require('./actions');
const { nullLog } = require('./log');
const { NAMES: TAP_NAMES } = require('./viewer/tap-sounds');

// Where a user shard came from, as saved in shards-state.json: { kind: 'editor' } (saved by the panel
// editor on this PC), { kind: 'file' } (installed from a file or folder), { kind: 'url', host } or
// { kind: 'gallery', id }. The state file (and a backup) can be edited by hand, so only those shapes
// are trusted: anything else is null.
function cleanSource(s) {
  if (!s || typeof s !== 'object') return null;
  if (s.kind === 'editor' || s.kind === 'file') return { kind: s.kind };
  if (s.kind === 'url' && typeof s.host === 'string' && /^[a-z0-9.:[\]-]{1,253}$/i.test(s.host)) return { kind: 'url', host: s.host };
  if (s.kind === 'gallery' && typeof s.id === 'string' && /^[a-z0-9-]{1,64}$/.test(s.id)) return { kind: 'gallery', id: s.id };
  return null;
}

// The shard and version a copy of someone else's panel was made from: { id, version }, or null.
// version is null when the original's manifest had none.
function cleanCopiedFrom(c) {
  if (!c || typeof c !== 'object') return null;
  if (typeof c.id !== 'string' || !/^[a-z0-9-]{1,64}$/.test(c.id)) return null;
  if (c.version !== null && (typeof c.version !== 'string' || !/^[^\u0000-\u001f\u007f]{1,20}$/.test(c.version))) return null;
  return { id: c.id, version: c.version };
}

// A shard's own sound on tap, as saved in shards-state.json: 'none', a built-in sound or a library
// sound's id (16 hex digits; whether it's still in the library is checked when it plays). Anything
// else is null: the general sound.
function cleanTapSound(v) {
  return v === 'none' || TAP_NAMES.includes(v) || (typeof v === 'string' && /^[0-9a-f]{16}$/.test(v)) ? v : null;
}

// The original panel.json a copy was made from is kept as it was, up to this size
const MAX_ORIGINAL = 2 * 1024 * 1024;

// Clean list of app entries (see focus/apps.js), at most 20
function cleanApps(v) {
  if (typeof v === 'string') v = [v];
  if (!Array.isArray(v)) return null;
  return v.map(normalizeApp).filter(Boolean).slice(0, 20);
}

// One user rule: { mode: 'any' } or { mode: 'only', apps: [...] }. "only" with no usable apps means any.
function cleanRule(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  if (v.mode === 'any') return { mode: 'any', apps: [] };
  if (v.mode === 'only') {
    const apps = cleanApps(v.apps) || [];
    return apps.length ? { mode: 'only', apps } : { mode: 'any', apps: [] };
  }
  return null;
}

// User rules (<userData>/app-rules.json): { "shard-id": rule }. They replace the manifest's apps.
function loadRules(file) {
  const rules = new Map();
  if (!file || !fs.existsSync(file)) return rules;
  const raw = JSON.parse(fs.readFileSync(file, 'utf8')); // throws on invalid JSON
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('must be an object');
  for (const [id, v] of Object.entries(raw)) {
    const rule = cleanRule(v);
    if (rule) rules.set(id, rule);
  }
  return rules;
}

// The shard's effective app entries. An empty result means "no restriction".
function resolveApps(manifest, rules) {
  const rule = rules.get(manifest.id);
  if (rule) return rule.mode === 'any' ? [] : rule.apps;
  if (Array.isArray(manifest.apps) && manifest.apps.includes('*')) return [];
  return cleanApps(manifest.apps) || [];
}

// Removes a shard folder. A link (symlink or Windows junction) is removed on its own, never followed,
// so uninstalling a shard that points at a development folder leaves that folder untouched.
function removeShardFolder(root) {
  if (fs.lstatSync(root).isSymbolicLink()) {
    try { fs.unlinkSync(root); } catch { fs.rmdirSync(root); }
  } else {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

class ShardStore extends EventEmitter {
  // dirs: [{ dir, bundled }] in priority order (with a repeated id, the first one wins).
  // installDir: where install() copies shards (the user's folder).
  // originalsDir: where the original panel.json of each copy is kept (<userData>/panel-originals),
  // outside the shard folders, which are served to the tablets.
  // bindingsFile: the user's keys for named actions. system: { os, desktop } (actions.js
  // currentSystem), which picks each action's default key. hasConnector(id): whether a connector is
  // installed and enabled (actions bound to one that isn't do nothing); after it changes, call
  // connectorsChanged().
  constructor({ dirs, installDir, stateFile, rulesFile, bindingsFile, originalsDir, appVersion, system = currentSystem(), hasConnector = () => false, watch = false, log = nullLog }) {
    super();
    Object.assign(this, { dirs, installDir, stateFile, rulesFile, bindingsFile, originalsDir, appVersion, system, hasConnector, log });
    this.loggedRejections = new Set();
    this.state = this.readState();
    this.bindings = new Map();
    this.readBindings();
    this.rules = new Map();
    this.entries = new Map();
    this.rejected = [];
    this.readRules();
    this.load();
    if (watch) this.watch();
  }

  readState() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
      return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    } catch { return {}; }
  }

  saveState() {
    if (!this.stateFile) return;
    fs.mkdirSync(path.dirname(this.stateFile), { recursive: true });
    fs.writeFileSync(this.stateFile, JSON.stringify(this.state, null, 2) + '\n');
  }

  // Keeps the previous bindings if the file has invalid JSON (`bindingsUnread` says so until a read works)
  readBindings() {
    try {
      this.bindings = loadBindings(this.bindingsFile);
      this.bindingsUnread = false;
    } catch (e) {
      this.bindingsUnread = true;
      this.log.warn('action-bindings-invalid', { error: e });
    }
  }

  // Each action's state on this system (see actions.js resolveActions), and the ones that wait for
  // approval. Called on load and whenever the user changes a key.
  resolveActionsOf(e) {
    const st = this.state[e.id] || {};
    e.actions = resolveActions(e.manifest.actions, {
      system: this.system,
      bindings: this.bindings.get(e.id) || new Map(),
      approved: st.approvedActions && typeof st.approvedActions === 'object' ? st.approvedActions : {},
      approveAll: e.bundled,
      hasConnector: this.hasConnector,
    });
    e.actionMap = new Map(e.actions.map((a) => [a.id, a]));
    e.pendingActions = e.actions.filter((a) => a.pending).map((a) => a.id);
  }

  // What approving a manifest approves for its actions: each default on this system (bindingKey)
  approvedDefaults(manifest) {
    const out = {};
    for (const a of manifest.actions || []) {
      const def = resolveDefault(a, this.system);
      if (def) out[a.id] = bindingKey(def);
    }
    return out;
  }

  // What approving a manifest saves: its keys, its actions' defaults, its live data, the mouse and
  // the connectors it reads
  approvals(manifest) {
    return {
      approved: [...manifest.keys], approvedActions: this.approvedDefaults(manifest), approvedState: [...(manifest.state || [])],
      approvedPointer: manifest.pointer === true, approvedConnectors: [...(manifest.connectors || [])],
    };
  }

  // Connectors were installed, removed, turned on or off: actions bound to them follow
  connectorsChanged() {
    for (const e of this.entries.values()) {
      const before = JSON.stringify(publicActions(e.actions));
      this.resolveActionsOf(e);
      const now = publicActions(e.actions);
      if (JSON.stringify(now) !== before) this.emit('actions', e.id, now);
    }
  }

  // Keeps the previous rules if the file has invalid JSON
  readRules() {
    try { this.rules = loadRules(this.rulesFile); } catch (e) {
      this.log.warn('app-rules-invalid', { error: e });
    }
  }

  load() {
    const entries = new Map();
    const rejected = [];
    for (const { dir, bundled } of this.dirs) {
      if (!dir || !fs.existsSync(dir)) continue;
      for (const name of fs.readdirSync(dir)) {
        const root = path.join(dir, name);
        const manifestFile = path.join(root, 'manifest.json');
        if (!fs.existsSync(manifestFile)) continue;
        let raw;
        try { raw = JSON.parse(fs.readFileSync(manifestFile, 'utf8')); } catch (e) {
          rejected.push({ root, errors: ['manifest.json is not valid JSON: ' + e.message] });
          continue;
        }
        const { ok, errors, manifest } = validateManifest(raw, { appVersion: this.appVersion });
        if (!ok) { rejected.push({ root, id: raw?.id, errors }); continue; }
        if (entries.has(manifest.id)) {
          rejected.push({ root, id: manifest.id, errors: [`id "${manifest.id}" is already used by ${entries.get(manifest.id).root}`] });
          continue;
        }
        const st = this.state[manifest.id] || {};
        const approved = new Set(bundled ? manifest.keys : (Array.isArray(st.approved) ? st.approved : []));
        const approvedState = new Set(Array.isArray(st.approvedState) ? st.approvedState : []);
        const approvedConnectors = new Set(Array.isArray(st.approvedConnectors) ? st.approvedConnectors : []);
        const entry = {
          id: manifest.id,
          manifest,
          root,
          realRoot: fs.realpathSync(root),
          bundled: !!bundled,
          linked: fs.lstatSync(root).isSymbolicLink(),
          // Made with the editor: panel.json is its source (bundled and linked shards are never edited)
          panel: !bundled && !fs.lstatSync(root).isSymbolicLink() && fs.existsSync(path.join(root, 'panel.json')),
          enabled: !st.disabled,
          allowed: new Set(manifest.keys.filter((k) => approved.has(k))),
          pendingKeys: manifest.keys.filter((k) => !approved.has(k)),
          // The live data it may read now, and what waits for approval
          liveKinds: manifest.state.filter((k) => bundled || approvedState.has(k)),
          pendingState: manifest.state.filter((k) => !bundled && !approvedState.has(k)),
          // Whether it may move the mouse now, and whether that waits for approval
          pointer: manifest.pointer && (bundled || st.approvedPointer === true),
          pendingPointer: manifest.pointer && !bundled && st.approvedPointer !== true,
          // The connectors whose state it may read now, and those that wait for approval
          connectors: manifest.connectors.filter((k) => bundled || approvedConnectors.has(k)),
          pendingConnectors: manifest.connectors.filter((k) => !bundled && !approvedConnectors.has(k)),
          apps: resolveApps(manifest, this.rules),
          customApps: this.rules.has(manifest.id),
          suggestedApps: cleanApps(manifest.apps) || [],
          settings: resolveValues(manifest.settings, st.settings),
        };
        this.resolveActionsOf(entry);
        entries.set(manifest.id, entry);
      }
    }
    this.entries = entries;
    this.rejected = rejected;
    this.logRejections();
    if (this.watching) this.watchLinked();
    this.emit('change');
  }

  // Each rejected folder is logged once per distinct set of errors (load() runs again on every change)
  logRejections() {
    const now = new Set();
    for (const r of this.rejected) {
      const key = r.root + '\n' + r.errors.join('\n');
      now.add(key);
      if (!this.loggedRejections.has(key)) this.log.warn('shard-rejected', { folder: path.basename(r.root), errors: r.errors.join('; ') });
    }
    this.loggedRejections = now;
  }

  // Menu order, shared by the PC window and the tablet: favorites first, then the order the user
  // chose (shards-state.json "position"), then by name
  all() {
    const st = (e) => this.state[e.id] || {};
    const name = (e) => String(e.manifest.name || e.id).toLowerCase();
    return [...this.entries.values()].sort((a, b) =>
      (st(b).favorite === true) - (st(a).favorite === true)
      || (st(a).position ?? Infinity) - (st(b).position ?? Infinity)
      || name(a).localeCompare(name(b)));
  }

  isFavorite(id) { return this.state[id]?.favorite === true; }

  // Only enabled shards are served to the tablet
  get(id) {
    const e = this.entries.get(id);
    return e && e.enabled ? e : null;
  }

  publicList() {
    return this.all().filter((e) => e.enabled).map((e) => ({
      id: e.id, name: e.manifest.name, author: e.manifest.author, icon: e.manifest.icon,
      description: e.manifest.description, tags: e.manifest.tags || [], apps: e.apps.map(appLabel),
      pending: e.pendingKeys.length > 0 || e.pendingActions.length > 0 || e.pendingState.length > 0 || e.pendingPointer || e.pendingConnectors.length > 0,
      state: e.liveKinds, connectors: e.connectors, pointer: e.pointer, settings: e.settings, actions: publicActions(e.actions), favorite: this.isFavorite(e.id),
      // Tablets only play built-in sounds: a library sound here means the general one there
      ...(TAP_NAMES.includes(this.tapSoundOf(e.id)) || this.tapSoundOf(e.id) === 'none' ? { tapSound: this.tapSoundOf(e.id) } : {}),
    }));
  }

  mustGet(id) {
    const e = this.entries.get(id);
    if (!e) throw new Error(`Unknown shard "${id}"`);
    return e;
  }

  // Approves every key the shard's manifest declares right now, its actions' default keys and its live data
  approve(id) {
    const e = this.mustGet(id);
    if (e.bundled) return;
    this.state[id] = { ...this.state[id], ...this.approvals(e.manifest) };
    this.saveState();
    this.load();
  }

  setEnabled(id, enabled) {
    this.mustGet(id);
    const st = { ...this.state[id] };
    if (enabled) delete st.disabled; else st.disabled = true;
    this.state[id] = st;
    this.saveState();
    this.load();
  }

  setFavorite(id, on) {
    this.mustGet(id);
    const st = { ...this.state[id] };
    if (on) st.favorite = true; else delete st.favorite;
    this.state[id] = st;
    this.saveState();
    this.load();
  }

  // The shard's own sound on tap ('none', a built-in name or a library sound's id), or null for the
  // general one. Set on the PC (the Actions window); tablets hear of it through shards-changed.
  tapSoundOf(id) { return cleanTapSound(this.state[id]?.tapSound); }
  setTapSound(id, value) {
    this.mustGet(id);
    if (value !== null && !cleanTapSound(value)) throw new Error('Invalid sound on tap');
    const st = { ...this.state[id] };
    if (value === null) delete st.tapSound; else st.tapSound = value;
    this.state[id] = st;
    this.saveState();
    this.load();
  }

  // Moves a shard one place up (-1) or down (+1) among the shards of its group (favorites or the
  // rest), and saves the resulting order for every shard
  move(id, direction) {
    this.mustGet(id);
    if (direction !== -1 && direction !== 1) throw new Error('Direction must be -1 or 1');
    const ids = this.all().map((e) => e.id);
    const i = ids.indexOf(id);
    const j = i + direction;
    if (j < 0 || j >= ids.length || this.isFavorite(ids[j]) !== this.isFavorite(id)) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    ids.forEach((x, n) => { this.state[x] = { ...this.state[x], position: n }; });
    this.saveState();
    this.load();
  }

  uninstall(id) {
    const e = this.mustGet(id);
    if (e.bundled) throw new Error('Bundled shards can be disabled, not uninstalled');
    removeShardFolder(e.root);
    delete this.state[id];
    this.saveState();
    const original = this.originalFile(id);
    if (original) fs.rmSync(original, { force: true });
    this.load();
  }

  // Where a user shard came from (see cleanSource), or null: bundled shards, development links and
  // shards installed before 0.5.1 have none
  sourceOf(id) { return cleanSource(this.state[id]?.source); }

  // The shard and version a copy was made from ({ id, version }), or null if it isn't a copy
  copiedFromOf(id) { return cleanCopiedFrom(this.state[id]?.copiedFrom); }

  // Where the original panel.json of the copy `id` is (or would be) kept; null without originalsDir
  originalFile(id) {
    return this.originalsDir && /^[a-z0-9-]{1,64}$/.test(id) ? path.join(this.originalsDir, id + '.json') : null;
  }

  // Marks `id` as a copy of copiedFrom ({ id, version }) and keeps the original's panel.json (the
  // file as it was, a Buffer or a string). Nothing reads it yet: a future version will use it to show
  // what changed when the original gets a new version.
  setCopiedFrom(id, copiedFrom, original) {
    this.mustGet(id);
    const clean = cleanCopiedFrom(copiedFrom);
    if (!clean) throw new Error('Invalid copiedFrom');
    const data = Buffer.from(original);
    if (!data.length || data.length > MAX_ORIGINAL) throw new Error('Invalid original panel.json');
    const file = this.originalFile(id);
    if (!file) throw new Error('No folder for original panels');
    fs.mkdirSync(this.originalsDir, { recursive: true });
    fs.writeFileSync(file, data);
    this.state[id] = { ...this.state[id], copiedFrom: clean };
    this.saveState();
  }

  // Restores where a shard installed from a backup came from: { source, copiedFrom } as the backup
  // saved it, and the copy's original panel.json (copiedFrom is only kept with it). Anything that
  // doesn't check out is left out.
  restoreOrigin(id, { source, copiedFrom } = {}, original = null) {
    this.mustGet(id);
    const clean = cleanSource(source);
    if (clean) {
      this.state[id] = { ...this.state[id], source: clean };
      this.saveState();
    }
    if (cleanCopiedFrom(copiedFrom) && original) {
      try { this.setCopiedFrom(id, copiedFrom, original); } catch (e) {
        this.log.warn('copy-origin-not-restored', { shard: id, error: e });
      }
    }
  }

  // Copies a validated shard folder into installDir/<id> and approves its keys. Replaces an
  // installed copy of the same shard; refuses to touch bundled or linked (development) shards.
  // `source`: where the files came from (see cleanSource); without it, the previous one stays.
  install(sourceDir, manifest, { source } = {}) {
    const existing = this.entries.get(manifest.id);
    if (existing?.bundled) throw new Error(`The id "${manifest.id}" belongs to a bundled shard`);
    if (existing?.linked) throw new Error(`"${manifest.id}" is linked to a development folder; remove the link first`);
    if (existing && path.dirname(existing.root) !== path.resolve(this.installDir)) {
      throw new Error(`"${manifest.id}" is already installed somewhere else: ${existing.root}`);
    }
    const target = path.join(this.installDir, manifest.id);
    if (fs.existsSync(target)) removeShardFolder(target);
    fs.mkdirSync(this.installDir, { recursive: true });
    // Links inside the source are skipped: an installed shard is plain files only
    fs.cpSync(sourceDir, target, { recursive: true, filter: (src) => !fs.lstatSync(src).isSymbolicLink() });
    // Only the approval changes: favorite, menu position, disabled and settings stay (saving a panel
    // or updating a shard shouldn't reset them)
    const clean = cleanSource(source);
    if (source && !clean) throw new Error('Invalid source');
    this.state[manifest.id] = {
      ...this.state[manifest.id], ...this.approvals(manifest), ...(clean ? { source: clean } : {}),
    };
    this.saveState();
    this.load();
    return this.entries.get(manifest.id);
  }

  // Changes app-rules.json through `mutate(raw)`, keeping every other shard's rule as it was. A file
  // with invalid JSON is never overwritten: the user may be in the middle of editing it.
  writeRules(mutate) {
    if (!this.rulesFile) throw new Error('No rules file');
    let raw = {};
    if (fs.existsSync(this.rulesFile)) {
      try { raw = JSON.parse(fs.readFileSync(this.rulesFile, 'utf8')); } catch {
        throw new Error('app-rules.json has invalid JSON; fix it or delete it first');
      }
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('app-rules.json must be an object');
    }
    mutate(raw);
    fs.mkdirSync(path.dirname(this.rulesFile), { recursive: true });
    fs.writeFileSync(this.rulesFile, JSON.stringify(raw, null, 2) + '\n');
    this.readRules();
    this.applyRules();
  }

  applyRules() {
    for (const e of this.entries.values()) {
      e.apps = resolveApps(e.manifest, this.rules);
      e.customApps = this.rules.has(e.id);
    }
    this.emit('change');
  }

  // Sets where a shard may act: { mode: 'any' } or { mode: 'only', apps: [...] }
  setRule(id, rule) {
    this.mustGet(id);
    const clean = cleanRule(rule);
    if (!clean) throw new Error('Invalid app rule');
    this.writeRules((raw) => {
      raw[id] = clean.mode === 'any' ? { mode: 'any' } : { mode: 'only', apps: clean.apps };
    });
  }

  // Back to the apps the shard's author suggested in the manifest
  resetRule(id) {
    this.mustGet(id);
    this.writeRules((raw) => { delete raw[id]; });
  }

  // Adds one program (by executable) to a shard's current apps. Used by "allow here too" from the
  // tablet, with the program the PC itself detected.
  addApp(id, app) {
    const e = this.mustGet(id);
    const entry = normalizeApp(app);
    if (!entry || !entry.exe) throw new Error('Only a detected program can be added');
    if (!e.apps.length) return; // already allowed everywhere
    if (e.apps.some((a) => a.exe && exeKey(a.exe) === exeKey(entry.exe))) return;
    this.setRule(id, { mode: 'only', apps: [...e.apps, entry] });
  }

  // What the user picked for one action ({ keys }, { macro }, { open }, { sound }, { builtin } or
  // { none: true }), or null to go back to the
  // shard's default. Emits 'actions' with the shard id and what the tablet should now get.
  setBinding(id, actionId, binding) {
    const e = this.mustGet(id);
    if (!e.actionMap.has(actionId)) throw new Error(`Unknown action "${actionId}"`);
    if (!this.bindingsFile) throw new Error('No bindings file');
    let clean = null;
    if (binding !== null) {
      clean = cleanBinding(binding);
      if (!clean) throw new Error('Invalid key');
      // A value action only goes to one of the PC's targets or a connector's, and a target serves nothing else
      const action = e.manifest.actions.find((a) => a.id === actionId);
      if (!clean.none && !fitsKind(action.kind, clean, action.options)) throw new Error('This action can\'t do that');
    }
    // Read again first: never lose what's on disk because of an older copy in memory
    this.readBindings();
    const map = new Map(this.bindings.get(id) || []);
    if (clean) map.set(actionId, clean); else map.delete(actionId);
    const next = new Map(this.bindings);
    if (map.size) next.set(id, map); else next.delete(id);
    saveBindings(this.bindingsFile, next);
    this.bindings = next;
    this.resolveActionsOf(e);
    this.emit('actions', id, publicActions(e.actions));
  }

  // Every action of a shard back to the shard's defaults
  resetBindings(id) {
    const e = this.mustGet(id);
    if (!this.bindingsFile) throw new Error('No bindings file');
    this.readBindings();
    if (!this.bindings.has(id)) return;
    const next = new Map(this.bindings);
    next.delete(id);
    saveBindings(this.bindingsFile, next);
    this.bindings = next;
    this.resolveActionsOf(e);
    this.emit('actions', id, publicActions(e.actions));
  }

  // Drops what the user chose for actions the shard no longer has. Only for panels saved in the
  // editor, whose action ids may be used again for new actions; other shards keep them, in case an
  // update brings the action back.
  pruneBindings(id) {
    const e = this.mustGet(id);
    if (!this.bindingsFile) return;
    this.readBindings();
    const map = this.bindings.get(id);
    if (!map) return;
    const kept = new Map([...map].filter(([actionId]) => e.actionMap.has(actionId)));
    if (kept.size === map.size) return;
    const next = new Map(this.bindings);
    if (kept.size) next.set(id, kept); else next.delete(id);
    saveBindings(this.bindingsFile, next);
    this.bindings = next;
    this.resolveActionsOf(e);
  }

  // The user's own keys for a shard's actions, as saved: { actionId: binding }
  bindingsOf(id) { return Object.fromEntries(this.bindings.get(id) || []); }

  // Every shard's own keys, for a backup: { shardId: { actionId: binding } }
  allBindings() { return Object.fromEntries([...this.bindings].map(([id, map]) => [id, Object.fromEntries(map)])); }

  // Puts back the keys a backup saved for a shard (replacing the ones here). Bindings for actions
  // the shard doesn't have (another version) or that don't check out are dropped one by one.
  restoreBindings(id, saved) {
    const e = this.mustGet(id);
    if (!this.bindingsFile) throw new Error('No bindings file');
    const map = new Map();
    for (const [actionId, b] of Object.entries(saved && typeof saved === 'object' ? saved : {})) {
      const clean = e.actionMap.has(actionId) ? cleanBinding(b) : null;
      if (clean) map.set(actionId, clean);
    }
    this.readBindings();
    const next = new Map(this.bindings);
    if (map.size) next.set(id, map); else next.delete(id);
    saveBindings(this.bindingsFile, next);
    this.bindings = next;
    this.resolveActionsOf(e);
    this.emit('actions', id, publicActions(e.actions));
  }

  // Saves the user's values for a shard's settings (each checked against the manifest) and emits
  // 'settings' with the shard id and its full set of values
  setSettings(id, values) {
    const e = this.mustGet(id);
    const clean = checkValues(e.manifest.settings, values);
    this.state[id] = { ...this.state[id], settings: { ...(this.state[id]?.settings || {}), ...clean } };
    this.saveState();
    e.settings = resolveValues(e.manifest.settings, this.state[id].settings);
    this.emit('settings', id, e.settings);
  }

  // Restores what a backup saved for a shard: enabled, favorite, its place in the menu, its sound on
  // tap and its settings values. Values that don't fit the shard's manifest (another version, a hand-edited file) are
  // dropped one by one instead of failing the whole shard. Never touches key approvals.
  restoreState(id, { disabled, favorite, position, settings, tapSound } = {}) {
    const e = this.mustGet(id);
    const st = { ...this.state[id] };
    if (disabled === true) st.disabled = true; else delete st.disabled;
    if (favorite === true) st.favorite = true; else delete st.favorite;
    if (cleanTapSound(tapSound)) st.tapSound = tapSound; else delete st.tapSound;
    if (Number.isInteger(position) && position >= 0) st.position = position;
    if (settings && typeof settings === 'object' && !Array.isArray(settings)) {
      const clean = {};
      for (const [key, v] of Object.entries(settings)) {
        const item = e.manifest.settings.find((x) => x.id === key);
        const value = item ? cleanValue(item, v) : undefined;
        if (value !== undefined) clean[key] = value;
      }
      st.settings = clean;
    }
    this.state[id] = st;
    this.saveState();
    this.load();
    this.emit('settings', id, this.entries.get(id).settings);
  }

  resetSettings(id) {
    const e = this.mustGet(id);
    const st = { ...this.state[id] };
    delete st.settings;
    this.state[id] = st;
    this.saveState();
    e.settings = resolveValues(e.manifest.settings, {});
    this.emit('settings', id, e.settings);
  }

  // Development mode: links a folder into installDir instead of copying it (a junction on Windows,
  // a symlink elsewhere) and approves the reviewed keys. While watching, edits in that folder are
  // reported at once (see watchLinked).
  link(sourceDir, manifest) {
    if (this.entries.has(manifest.id)) throw new Error(`A shard with the id "${manifest.id}" already exists`);
    const target = path.join(this.installDir, manifest.id);
    if (fs.existsSync(target)) throw new Error(`${target} already exists`);
    fs.mkdirSync(this.installDir, { recursive: true });
    fs.symlinkSync(path.resolve(sourceDir), target, process.platform === 'win32' ? 'junction' : 'dir');
    this.state[manifest.id] = this.approvals(manifest);
    this.saveState();
    this.load();
    return this.entries.get(manifest.id);
  }

  // Watches the real folder of every linked shard (the user folder's watcher doesn't follow links).
  // A manifest change reloads everything (keys may need approval again); any other change emits
  // 'files' with the shard id, so tablets showing it can reload it.
  watchLinked() {
    for (const w of this.linkWatchers || []) w.close();
    this.linkWatchers = [];
    for (const e of this.entries.values()) {
      if (!e.linked) continue;
      let timer = null;
      const onChange = (_event, name) => {
        if (String(name || '').split(/[\\/]/).pop() === 'manifest.json') return this.scheduleLoad();
        clearTimeout(timer);
        timer = setTimeout(() => this.emit('files', e.id), 150);
      };
      try { this.linkWatchers.push(fs.watch(e.realRoot, { recursive: true }, onChange)); } catch {
        try { this.linkWatchers.push(fs.watch(e.realRoot, onChange)); } catch { /* folder gone */ }
      }
    }
  }

  scheduleLoad() {
    clearTimeout(this.loadTimer);
    this.loadTimer = setTimeout(() => this.load(), 300);
  }

  // Reloads (debounced) when shard folders change, and re-applies app rules when the rules file changes
  watch() {
    const reload = () => this.scheduleLoad();
    this.watching = true;
    this.watchLinked();
    this.watchers = [];
    for (const { dir, bundled } of this.dirs) {
      if (bundled || !dir || !fs.existsSync(dir)) continue;
      // Watch the real path: on macOS, FSEvents reports real paths and Node drops the events of a
      // folder watched through a link (os.tmpdir() is under /var, a link to /private/var)
      const real = fs.realpathSync(dir);
      try { this.watchers.push(fs.watch(real, { recursive: true }, reload)); } catch {
        this.watchers.push(fs.watch(real, reload)); // recursive isn't supported everywhere
      }
    }
    if (this.rulesFile) {
      this.onRules = () => {
        this.readRules();
        this.applyRules();
      };
      fs.watchFile(this.rulesFile, { interval: 1000 }, this.onRules);
    }
  }

  close() {
    this.watching = false;
    clearTimeout(this.loadTimer);
    for (const w of [...(this.watchers || []), ...(this.linkWatchers || [])]) w.close();
    if (this.onRules) fs.unwatchFile(this.rulesFile, this.onRules);
  }
}

module.exports = { ShardStore, loadRules, resolveApps, cleanApps, cleanRule, cleanSource, cleanCopiedFrom, removeShardFolder };
