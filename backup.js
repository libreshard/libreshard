// Backups: settings, app rules, each shard's state and the shards the user installed, in one zip.
//
// What goes in: config.json (minus internal values such as the panel's position), app-rules.json,
// the keys the user picked for shards' actions (action-bindings.json), and per shard whether it's
// enabled, a favorite, its place in the menu, its sound on tap and its settings values, plus the
// files of every shard the user installed (not bundled ones, not development links), where each came
// from (`origins`: its source and, for a copy of someone else's panel, the shard and version it was
// made from) and the original panel.json of each copy (originals/<id>.json).
// What never goes in: paired devices (their tokens belong to that PC), key approvals (an imported
// shard always goes through the install review again), the log, and what the tablets store.
// The keys picked for actions need no approval once applied, so the import summary lists each one
// before anything is applied, and system shortcuts among them are flagged.
//
// Reading a backup trusts nothing in it: the zip goes through the installer's extraction (paths,
// links, size and file count limits) and every value is checked again before the app applies it.
const fs = require('fs');
const path = require('path');
const { extractZip } = require('./installer');
const { createZip, filesUnder } = require('./zip');
const { cleanRule, cleanSource, cleanCopiedFrom } = require('./shard-store');
const { cleanBinding, ID: ACTION_ID } = require('./actions');
const { cleanEntry: cleanSound, soundFormat, soundId, LIMITS: SOUND_LIMITS } = require('./sounds');
const MAX_SOUNDS = 2000;
const MAX_BINDINGS = 300; // per shard, as many as a shard can declare actions

const FORMAT = 1;
const ID = /^[a-z0-9-]{1,64}$/; // the manifest's id rule: also safe as a folder name
// Several shards fit in a backup, so the limits are wider than for one shard
const LIMITS = { maxBytes: 300 * 1024 * 1024, maxFiles: 20000 };
const MAX_ORIGINAL = 2 * 1024 * 1024; // an original panel.json, as ShardStore keeps it

/* ---------- Writing ---------- */

// The part of a shard's saved state that a backup keeps (never "approved")
function shardState(st = {}) {
  const out = {};
  if (st.disabled) out.disabled = true;
  if (st.favorite) out.favorite = true;
  if (typeof st.tapSound === 'string') out.tapSound = st.tapSound;
  if (Number.isInteger(st.position)) out.position = st.position;
  if (st.settings && typeof st.settings === 'object') out.settings = st.settings;
  return out;
}

// Where an installed shard came from: { source, copiedFrom }, only the parts it has
function shardOrigin(st = {}) {
  const out = {};
  const source = cleanSource(st.source);
  const copiedFrom = cleanCopiedFrom(st.copiedFrom);
  if (source) out.source = source;
  if (copiedFrom) out.copiedFrom = copiedFrom;
  return out;
}

// config: the app's settings, already without internal ones. rules: app-rules.json as an object.
// bindings: the keys picked for actions, { shardId: { actionId: binding } }.
// state: shards-state.json. shards: the store's entries. originalFile(id): where the store keeps a
// copy's original panel.json (ShardStore.originalFile). Returns the zip as a Buffer.
// sounds: the library's sounds to include, each { id, name, ext, bytes, duration, volume, file }
function createBackup({ appVersion, config, rules, bindings = {}, state, shards, originalFile = () => null, sounds = [], now = new Date() }) {
  const installed = shards.filter((e) => !e.bundled && !e.linked);
  const data = {
    format: FORMAT,
    app: 'LibreShard',
    appVersion,
    createdAt: now.toISOString(),
    config,
    appRules: rules || {},
    // Optional, so a backup from this version still opens in 0.6 (which ignores it)
    actionBindings: bindings,
    shards: Object.fromEntries(shards.map((e) => [e.id, shardState(state[e.id])]).filter(([, s]) => Object.keys(s).length)),
    installed: installed.map((e) => e.id),
    origins: Object.fromEntries(installed.map((e) => [e.id, shardOrigin(state[e.id])]).filter(([, o]) => Object.keys(o).length)),
    // Optional too: the sounds in sounds/, by hash, with their names and volumes
    sounds: sounds.map(({ id, name, ext, bytes, duration, volume }) => ({ id, name, ext, bytes, duration, volume })),
  };
  const entries = [{ name: 'backup.json', data: Buffer.from(JSON.stringify(data, null, 2) + '\n') }];
  for (const e of installed) {
    for (const rel of filesUnder(e.root)) entries.push({ name: `shards/${e.id}/${rel}`, data: fs.readFileSync(path.join(e.root, rel)) });
    const original = data.origins[e.id]?.copiedFrom && originalFile(e.id);
    if (original && fs.existsSync(original)) entries.push({ name: `originals/${e.id}.json`, data: fs.readFileSync(original) });
  }
  for (const s of sounds) entries.push({ name: `sounds/${s.id}.${s.ext}`, data: fs.readFileSync(s.file) });
  return createZip(entries);
}

/* ---------- Reading ---------- */

const plainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

// Checks a parsed backup.json. settings: the app's SETTINGS (each { valid, internal }).
// Returns { ok, errors, data } with only valid values kept.
function checkBackup(raw, settings) {
  if (!plainObject(raw) || raw.app !== 'LibreShard' || !Number.isInteger(raw.format)) return { ok: false, errors: ['This is not a LibreShard backup'] };
  if (raw.format > FORMAT) return { ok: false, errors: ['This backup comes from a newer LibreShard; update this one first'] };
  const config = {};
  for (const [k, v] of Object.entries(plainObject(raw.config) ? raw.config : {})) {
    if (Object.hasOwn(settings, k) && !settings[k].internal && !settings[k].local && settings[k].valid(v)) config[k] = v;
  }
  const appRules = {};
  for (const [id, v] of Object.entries(plainObject(raw.appRules) ? raw.appRules : {})) {
    const rule = ID.test(id) ? cleanRule(v) : null;
    if (rule) appRules[id] = rule.mode === 'any' ? { mode: 'any' } : { mode: 'only', apps: rule.apps };
  }
  const shards = {};
  for (const [id, v] of Object.entries(plainObject(raw.shards) ? raw.shards : {})) {
    if (!ID.test(id) || !plainObject(v)) continue;
    const s = {};
    if (v.disabled === true) s.disabled = true;
    if (v.favorite === true) s.favorite = true;
    if (typeof v.tapSound === 'string' && v.tapSound.length <= 16) s.tapSound = v.tapSound; // checked when applied
    if (Number.isInteger(v.position) && v.position >= 0 && v.position < 10000) s.position = v.position;
    if (plainObject(v.settings)) s.settings = v.settings; // checked against the manifest when applied
    shards[id] = s;
  }
  // { shardId: { actionId: binding } }: each binding checked; which actions exist is checked when applied
  const actionBindings = {};
  for (const [id, v] of Object.entries(plainObject(raw.actionBindings) ? raw.actionBindings : {})) {
    if (!ID.test(id) || !plainObject(v)) continue;
    const out = {};
    for (const [action, b] of Object.entries(v).slice(0, MAX_BINDINGS)) {
      const clean = ACTION_ID.test(action) ? cleanBinding(b) : null;
      if (clean) out[action] = clean;
    }
    if (Object.keys(out).length) actionBindings[id] = out;
  }
  const installed = Array.isArray(raw.installed) ? [...new Set(raw.installed.filter((id) => typeof id === 'string' && ID.test(id)))] : [];
  const origins = {};
  for (const [id, v] of Object.entries(plainObject(raw.origins) ? raw.origins : {})) {
    const o = ID.test(id) && plainObject(v) ? shardOrigin(v) : {};
    if (Object.keys(o).length) origins[id] = o;
  }
  // Each sound's entry checked like the library's index; the file itself when it's read
  const sounds = [];
  for (const v of Array.isArray(raw.sounds) ? raw.sounds.slice(0, MAX_SOUNDS) : []) {
    const e = cleanSound(v);
    if (e && !sounds.some((x) => x.id === e.id)) sounds.push(e);
  }
  return {
    ok: true,
    errors: [],
    data: {
      appVersion: typeof raw.appVersion === 'string' ? raw.appVersion.slice(0, 40) : '',
      createdAt: typeof raw.createdAt === 'string' && !Number.isNaN(Date.parse(raw.createdAt)) ? raw.createdAt : null,
      config, appRules, actionBindings, shards, installed, origins, sounds,
    },
  };
}

// Extracts a backup into a temporary folder and checks it. Resolves with
// { ok, errors, data, dir, shardDir(id), originalOf(id), soundOf(id), cleanup() }; shards listed as
// installed but missing from the zip are left out. originalOf(id): the copy's original panel.json (a
// Buffer), or null. soundOf(id): a sound's file (a Buffer) if it's there, of its size and format, and
// its hash is its name; sounds without such a file are left out of data.sounds. The player window
// still decodes each one before it joins the library.
async function readBackup(file, { settings, limits = LIMITS }) {
  const dir = await extractZip(file, limits);
  const cleanup = () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(path.join(dir, 'backup.json'), 'utf8'));
  } catch {
    cleanup();
    return { ok: false, errors: ['This is not a LibreShard backup'] };
  }
  const r = checkBackup(raw, settings);
  if (!r.ok) { cleanup(); return r; }
  const shardDir = (id) => path.join(dir, 'shards', id);
  r.data.installed = r.data.installed.filter((id) => fs.existsSync(path.join(shardDir(id), 'manifest.json')));
  const originalOf = (id) => {
    if (!ID.test(id)) return null;
    const file = path.join(dir, 'originals', id + '.json');
    try {
      const st = fs.lstatSync(file);
      return st.isFile() && st.size > 0 && st.size <= MAX_ORIGINAL ? fs.readFileSync(file) : null;
    } catch { return null; }
  };
  const soundOf = (id) => {
    const e = r.data.sounds.find((x) => x.id === id);
    if (!e) return null;
    const file = path.join(dir, 'sounds', `${e.id}.${e.ext}`);
    try {
      const st = fs.lstatSync(file);
      if (!st.isFile() || st.size !== e.bytes || st.size > SOUND_LIMITS.fileBytes) return null;
      const buf = fs.readFileSync(file);
      return soundId(buf) === e.id && soundFormat(buf) === e.ext ? buf : null;
    } catch { return null; }
  };
  r.data.sounds = r.data.sounds.filter((e) => soundOf(e.id));
  return { ...r, dir, shardDir, originalOf, soundOf, cleanup };
}

module.exports = { createBackup, readBackup, checkBackup, FORMAT, LIMITS };
