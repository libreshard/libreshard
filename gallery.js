// The gallery: shards reviewed in the libreshard/shards repository, listed by libreshard.com in
// gallery/index.json. The app reads that index only when the user opens the gallery (and, later,
// with the daily check for new versions); it never trusts it blindly: every entry is checked like
// a manifest, and a file is only installed if its sha256 and size match the entry, then goes
// through the usual review like any other shard.
//
// Connectors (0.8.2) come in the same index, under "connectors" (older versions ignore it). Their
// code was read by a reviewer, so an entry also names its author's GitHub account (the one that
// publishes it), where its code is, where it connects (its manifest's "connect") and how many files
// or folders it reads; never keys or apps. They're always free, and install through the connector
// review.
const fs = require('fs');
const crypto = require('crypto');
const { normalize } = require('./keys');
const { httpsUrl, compareVersions, TAGS, cleanTags } = require('./manifest');

const INDEX_URL = 'https://libreshard.com/gallery/index.json';
const FORMAT = 1;
const ID = /^[a-z0-9-]{1,64}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const VERSION = /^\d+(\.\d+){0,2}([-+][0-9A-Za-z.-]+)?$/;
const LICENSE = /^(?=.*[A-Za-z0-9])[A-Za-z0-9.+\-() ]{1,64}$/;
const MAX_ENTRIES = 2000;
const MAX_BYTES = 50 * 1024 * 1024;
// A GitHub login: letters, digits and single hyphens, not at either end, up to 39
const GITHUB = /^[A-Za-z\d](?:[A-Za-z\d]|-(?=[A-Za-z\d])){0,38}$/;
const MAX_CONNECT = 20; // connectors/manifest.js LIMITS.connect
const MAX_FILES = 5; // its LIMITS.reads
// Versions typed by hand in a manifest may not parse: then they count as equal
const newer = (a, b) => { try { return compareVersions(a, b) > 0; } catch { return false; } };

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v, max) => (typeof v === 'string' && v.trim() && !/[\u0000-\u001f\u007f]/.test(v) ? [...v.trim()].slice(0, max).join('') : undefined);

// What shard and connector entries share, or null
function baseEntry(e) {
  if (!isObject(e) || typeof e.id !== 'string' || !ID.test(e.id)) return null;
  const name = text(e.name, 60);
  const author = text(e.author, 60);
  const description = text(e.description, 160);
  if (!name || !author || !description) return null;
  if (typeof e.version !== 'string' || !VERSION.test(e.version)) return null;
  if (typeof e.license !== 'string' || !LICENSE.test(e.license)) return null;
  return {
    id: e.id, name, author, description,
    icon: text(e.icon, 16),
    version: e.version,
    minAppVersion: typeof e.minAppVersion === 'string' && VERSION.test(e.minAppVersion) ? e.minAppVersion : undefined,
    license: e.license,
    url: httpsUrl(e.url) || undefined,
    tags: Array.isArray(e.tags) ? cleanTags(e.tags) : [],
  };
}
// An entry's file: { url, sha256, size }, or null
function cleanDownload(d) {
  if (!isObject(d) || !httpsUrl(d.url) || typeof d.sha256 !== 'string' || !SHA256.test(d.sha256) || !Number.isInteger(d.size) || d.size <= 0 || d.size > MAX_BYTES) return null;
  return { url: httpsUrl(d.url), sha256: d.sha256, size: d.size };
}
const compact = (out) => { for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k]; return out; };

// One entry, or null to leave it out (a bad entry never hides the others)
function cleanEntry(e) {
  const base = baseEntry(e);
  if (!base) return null;
  if (!Array.isArray(e.keys) || !e.keys.length || e.keys.length > 300 || e.keys.some((k) => typeof k !== 'string' || k.length > 64)) return null;
  const out = {
    ...base,
    keys: [...new Set(e.keys.map(normalize))],
    apps: Array.isArray(e.apps) ? e.apps.map((a) => text(a, 100)).filter(Boolean).slice(0, 20) : [],
    paid: e.paid === true,
  };
  if (out.paid) {
    out.price = text(e.price, 40);
    out.buyUrl = httpsUrl(e.buyUrl) || undefined;
    if (!out.price || !out.buyUrl) return null;
  } else {
    out.download = cleanDownload(e.download);
    if (!out.download) return null;
  }
  return compact(out);
}

// One connector entry, or null: its author's GitHub account, its code, where it connects (as its
// manifest says: "ws://{host}:{port}") and how many files or folders it reads
function cleanConnectorEntry(e) {
  const base = baseEntry(e);
  if (!base) return null;
  if (typeof e.github !== 'string' || !GITHUB.test(e.github)) return null;
  const source = httpsUrl(e.source);
  if (!source) return null;
  if (!Array.isArray(e.connect) || e.connect.length > MAX_CONNECT) return null;
  const connect = e.connect.map((c) => text(c, 300));
  if (connect.some((c) => !c)) return null;
  const files = e.files === undefined ? 0 : e.files;
  if (!Number.isInteger(files) || files < 0 || files > MAX_FILES) return null;
  const download = cleanDownload(e.download);
  if (!download) return null;
  return compact({ ...base, github: e.github, source, connect: [...new Set(connect)], files, download });
}

// The parsed index → its entries, sorted by name (ids are unique: the first one wins). Throws if
// it isn't an index this version understands.
function cleanIndex(raw) {
  if (!isObject(raw) || !Array.isArray(raw.shards)) throw new Error('not a gallery index');
  if (raw.format !== FORMAT) throw new Error(raw.format > FORMAT ? 'newer gallery format' : 'unknown gallery format');
  const seen = new Set();
  const entries = [];
  for (const e of raw.shards.slice(0, MAX_ENTRIES)) {
    const c = cleanEntry(e);
    if (!c || seen.has(c.id)) continue;
    seen.add(c.id);
    entries.push(c);
  }
  return entries.sort((a, b) => a.name.localeCompare(b.name));
}

// The index's connectors, sorted by name; none in an index from before 0.8.2. cleanIndex() checks
// the index itself.
function cleanConnectors(raw) {
  if (!isObject(raw) || !Array.isArray(raw.connectors)) return [];
  const seen = new Set();
  const entries = [];
  for (const e of raw.connectors.slice(0, MAX_ENTRIES)) {
    const c = cleanConnectorEntry(e);
    if (!c || seen.has(c.id)) continue;
    seen.add(c.id);
    entries.push(c);
  }
  return entries.sort((a, b) => a.name.localeCompare(b.name));
}

// Whether a downloaded file is the one the entry pins
function matchesEntry(file, entry) {
  const st = fs.statSync(file);
  if (st.size !== entry.download.size) return false;
  const sha = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  return sha === entry.download.sha256;
}

// The entry an installed shard corresponds to: the one it was installed from, or one with the same
// id and author (a shard bought and installed from its file, for example). A shard saved by the
// editor on this PC (a copy of a gallery panel included) is the user's own, never a gallery entry.
function entryFor(entries, shard) {
  if (shard.source?.kind === 'editor') return null;
  const e = entries.find((x) => x.id === shard.id);
  if (!e) return null;
  if (shard.source?.kind === 'gallery' && shard.source.id === e.id) return e;
  return shard.author && shard.author === e.author ? e : null;
}

// For the gallery view and the shard cards: per entry, whether it's installed, whether the entry
// is newer, and whether this LibreShard is too old for it. `installed`: [{ id, version, author,
// source, bundled }]
function annotate(entries, installed, appVersion) {
  return entries.map((e) => {
    const shard = installed.find((s) => s.id === e.id);
    const mine = shard && !shard.bundled && entryFor([e], shard) ? shard : null;
    return {
      ...e,
      installed: shard ? { version: shard.version || null, same: !!mine } : null,
      update: !!(mine && mine.version && newer(e.version, mine.version)),
      needsApp: !!(e.minAppVersion && newer(e.minAppVersion, appVersion)),
    };
  });
}

// The same for connectors. `installed`: [{ id, version, author, source, bundled }]. A connector
// bundled with LibreShard is never a gallery entry's, so one with its id shows as taken.
function annotateConnectors(entries, installed, appVersion) {
  return entries.map((e) => {
    const c = installed.find((x) => x.id === e.id);
    const mine = c && !c.bundled && ((c.source?.kind === 'gallery' && c.source.id === e.id) || (c.author && c.author === e.author)) ? c : null;
    return {
      ...e,
      installed: c ? { version: c.version || null, same: !!mine } : null,
      update: !!(mine && mine.version && newer(e.version, mine.version)),
      needsApp: !!(e.minAppVersion && newer(e.minAppVersion, appVersion)),
    };
  });
}

module.exports = {
  INDEX_URL, FORMAT, TAGS, cleanIndex, cleanEntry, cleanConnectors, cleanConnectorEntry, matchesEntry, entryFor, annotate, annotateConnectors,
};
