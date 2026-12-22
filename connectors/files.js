// Reading files for connectors (0.8.1). A connector's manifest asks for a file or a folder
// ("files"); the user picks it on the PC, in a dialog, and the connector reads it through here: by
// the entry's id and, for a folder, a file name inside it. It never writes, never sees where the
// file or folder is, and never reaches anything outside it.
//
// createFileAccess({ files, pathOf, limits, fsImpl }) → { read, list, watch, close }
//   files:  the manifest's entries ({ id, type })
//   pathOf: (id) => the path the user picked for that entry, or null
const fs = require('fs');
const path = require('path');

const LIMITS = {
  readBytes: 5 * 1024 * 1024, // one read
  listItems: 1000,
  name: 255,
  watchDebounceMs: 100,
};

class FileError extends Error {
  constructor(code, message) {
    super(message || code);
    this.code = code;
  }
}

// A file name inside a folder: no folders, no ".." and nothing Windows would read as a device or a
// stream ("a.json:hidden")
function cleanName(name, limits = LIMITS) {
  if (typeof name !== 'string' || !name || name.length > limits.name || name === '.' || name === '..') return null;
  if (/[\\/:*?"<>|\0-\x1f]/.test(name)) return null;
  return name;
}

function createFileAccess({ files, pathOf, limits = LIMITS, fsImpl = fs }) {
  const L = { ...LIMITS, ...limits };
  const watchers = new Set();

  // The entry and the path picked for it, or a FileError
  function entry(id) {
    const f = files.find((x) => x.id === id);
    if (!f) throw new FileError('unknownFile', `"${String(id).slice(0, 40)}" is not one of this connector's files`);
    const picked = pathOf(id);
    if (!picked) throw new FileError('notChosen', `"${f.label && typeof f.label === 'string' ? f.label : f.id}" hasn't been chosen on the PC yet`);
    return { f, picked };
  }

  // The file to read: the picked file itself, or a file by name inside the picked folder. Only a
  // plain file: a link inside the folder could point anywhere.
  async function target(id, name) {
    const { f, picked } = entry(id);
    if (f.type === 'file') {
      if (name !== undefined && name !== null && name !== '') throw new FileError('badName', 'A file entry takes no name');
      return picked;
    }
    const clean = cleanName(name, L);
    if (!clean) throw new FileError('badName', 'A file name inside the folder, without "/" or "\\"');
    const file = path.join(picked, clean);
    let st;
    try { st = await fsImpl.promises.lstat(file); } catch { throw new FileError('notFound', `"${clean}" isn't there`); }
    if (!st.isFile()) throw new FileError('notFound', `"${clean}" isn't a file`);
    return file;
  }

  // { text, size, modified } from byte `start` to the end, as UTF-8 text. `size` is the whole file's,
  // so the connector can read only what was added next time (a log that grows).
  async function read(id, { name, start = 0 } = {}) {
    if (!Number.isInteger(start) || start < 0) throw new FileError('badRequest', '"start" must be a whole number of bytes, 0 or more');
    const file = await target(id, name);
    let fh;
    try { fh = await fsImpl.promises.open(file, 'r'); } catch (e) { throw new FileError(e.code === 'ENOENT' ? 'notFound' : 'unreadable', e.code === 'ENOENT' ? 'It isn\'t there' : 'It can\'t be read'); }
    try {
      const st = await fh.stat();
      if (!st.isFile()) throw new FileError('notFound', 'It isn\'t a file');
      const from = Math.min(start, st.size);
      const length = st.size - from;
      if (length > L.readBytes) throw new FileError('tooBig', `At most ${L.readBytes / (1024 * 1024)} MB at a time: read from a later "start"`);
      const buf = Buffer.alloc(length);
      let got = 0;
      while (got < length) {
        const { bytesRead } = await fh.read(buf, got, length - got, from + got);
        if (!bytesRead) break;
        got += bytesRead;
      }
      return { text: buf.subarray(0, got).toString('utf8'), size: st.size, modified: st.mtimeMs };
    } finally {
      await fh.close();
    }
  }

  // The plain files in a folder entry: [{ name, size, modified }], by name, at most listItems
  async function list(id) {
    const { f, picked } = entry(id);
    if (f.type !== 'folder') throw new FileError('badRequest', 'Only a folder can be listed');
    let dirents;
    try { dirents = await fsImpl.promises.readdir(picked, { withFileTypes: true }); } catch { throw new FileError('notFound', 'The folder isn\'t there'); }
    const names = dirents.filter((d) => d.isFile() && cleanName(d.name, L)).map((d) => d.name).sort();
    const out = [];
    for (const name of names.slice(0, L.listItems)) {
      try {
        const st = await fsImpl.promises.lstat(path.join(picked, name));
        if (st.isFile()) out.push({ name, size: st.size, modified: st.mtimeMs });
      } catch { /* gone meanwhile */ }
    }
    return out;
  }

  // Calls cb({ name }) when a file in a folder entry changes (cb({}) for a file entry), at most once
  // per name every watchDebounceMs. Returns stop(). A folder is watched itself; a file through its
  // folder, since programs often replace a file instead of writing to it.
  function watch(id, cb) {
    const { f, picked } = entry(id);
    const dir = f.type === 'folder' ? picked : path.dirname(picked);
    const only = f.type === 'file' ? path.basename(picked) : null;
    const timers = new Map();
    let w;
    try { w = fsImpl.watch(dir, { persistent: false }); } catch { throw new FileError('notFound', 'It isn\'t there'); }
    const fire = (name) => {
      if (timers.has(name)) return;
      timers.set(name, setTimeout(() => { timers.delete(name); if (watchers.has(handle)) cb(only ? {} : { name }); }, L.watchDebounceMs));
    };
    w.on('change', (_type, filename) => {
      const name = filename ? String(filename) : null;
      if (only) {
        if (name === null || name.toLowerCase() === only.toLowerCase()) fire(only);
        return;
      }
      if (name && cleanName(name, L)) fire(name);
    });
    w.on('error', () => stop());
    const handle = { w, timers };
    watchers.add(handle);
    function stop() {
      if (!watchers.has(handle)) return;
      watchers.delete(handle);
      for (const t of timers.values()) clearTimeout(t);
      try { w.close(); } catch { /* already closed */ }
    }
    return stop;
  }

  function close() {
    for (const h of [...watchers]) {
      watchers.delete(h);
      for (const t of h.timers.values()) clearTimeout(t);
      try { h.w.close(); } catch { /* already closed */ }
    }
  }

  return { read, list, watch, close };
}

// Where a "suggest" points on this PC: {home} and the rest replaced with the system's folders
function expandSuggest(suggest, folders) {
  if (typeof suggest !== 'string') return null;
  const m = /^\{(\w+)\}(.*)$/.exec(suggest);
  if (!m || !folders[m[1]]) return null;
  return path.join(folders[m[1]], ...m[2].split('/').filter(Boolean));
}

module.exports = { createFileAccess, cleanName, expandSuggest, FileError, LIMITS };
