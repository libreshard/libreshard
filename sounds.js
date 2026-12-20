// The PC's sound library, for "sound" actions: <userData>/sounds/, with an index in sounds.json.
//
// A sound is copied in when the user adds it (in the PC window, or from a backup) and named by its
// hash, so a binding ({ "sound": id }) never points at a file outside this folder, and adding the
// same file again finds the same sound. Each file is checked when it's added: mp3, wav or ogg by
// its first bytes (never by its name), up to 5 MB, and decoded by the hidden player window, which
// gives its length (up to 30 s). The whole library is capped at 100 MB.
//
// Playing happens in that window (desktop/sound.html); this module only keeps the files.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');

const LIMITS = { fileBytes: 5 * 1024 * 1024, seconds: 30, totalBytes: 100 * 1024 * 1024 };
const MAX_NAME = 60;
const ID = /^[0-9a-f]{16}$/;
const EXTS = ['mp3', 'wav', 'ogg'];
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;

// The id of a sound: the first 16 hex characters of its sha256
const soundId = (buf) => crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);

// 'mp3' | 'wav' | 'ogg' from the first bytes, or null
function soundFormat(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WAVE') return 'wav';
  if (buf.toString('latin1', 0, 4) === 'OggS') return 'ogg';
  if (buf.toString('latin1', 0, 3) === 'ID3') return 'mp3';
  // An MPEG audio frame: 11 sync bits, then a layer other than "reserved" (AAC's ADTS has 00 there)
  if (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0 && (buf[1] & 0x06) !== 0) return 'mp3';
  return null;
}

// A name for the list: one line, at most 60 characters
function cleanName(v, fallback = 'Sound') {
  const name = typeof v === 'string' ? v.replace(CONTROL, '').trim().slice(0, MAX_NAME) : '';
  return name || fallback;
}

const cleanVolume = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(Math.min(1, Math.max(0, v)) * 100) / 100 : 1);

// One entry of the index, or null
function cleanEntry(v) {
  if (!v || typeof v !== 'object' || !ID.test(v.id) || !EXTS.includes(v.ext)) return null;
  if (!Number.isInteger(v.bytes) || v.bytes <= 0 || v.bytes > LIMITS.fileBytes) return null;
  if (typeof v.duration !== 'number' || !(v.duration > 0) || v.duration > LIMITS.seconds) return null;
  return { id: v.id, name: cleanName(v.name), ext: v.ext, bytes: v.bytes, duration: Math.round(v.duration * 100) / 100, volume: cleanVolume(v.volume) };
}

// Whether a file may become a sound before it's decoded: { ok, format } or { ok: false, reason }
function checkFile(buf, limits = LIMITS) {
  if (!Buffer.isBuffer(buf) || !buf.length) return { ok: false, reason: 'format' };
  if (buf.length > limits.fileBytes) return { ok: false, reason: 'too-big' };
  const format = soundFormat(buf);
  return format ? { ok: true, format } : { ok: false, reason: 'format' };
}

class SoundLibrary extends EventEmitter {
  // dir: the library's folder; limits: LIMITS (smaller in tests)
  constructor({ dir, limits = LIMITS }) {
    super();
    this.dir = dir;
    this.limits = limits;
    this.indexFile = path.join(dir, 'sounds.json');
    this.sounds = new Map();
    this.load();
  }

  // Reads the index; entries whose file is gone or has another size are dropped
  load() {
    this.sounds.clear();
    let raw = null;
    try { raw = JSON.parse(fs.readFileSync(this.indexFile, 'utf8')); } catch { /* none yet, or unreadable: empty */ }
    for (const v of Array.isArray(raw?.sounds) ? raw.sounds : []) {
      const e = cleanEntry(v);
      if (!e || this.sounds.has(e.id)) continue;
      try { if (fs.statSync(this.file(e)).size !== e.bytes) continue; } catch { continue; }
      this.sounds.set(e.id, e);
    }
  }

  save() {
    fs.mkdirSync(this.dir, { recursive: true });
    const tmp = this.indexFile + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ format: 1, sounds: [...this.sounds.values()] }, null, 2) + '\n');
    fs.renameSync(tmp, this.indexFile);
  }

  file(e) { return path.join(this.dir, `${e.id}.${e.ext}`); }
  list() { return [...this.sounds.values()].sort((a, b) => a.name.localeCompare(b.name)); }
  get(id) { return this.sounds.get(id) || null; }
  has(id) { return this.sounds.has(id); }
  totalBytes() { let n = 0; for (const e of this.sounds.values()) n += e.bytes; return n; }
  read(id) { const e = this.get(id); return e ? fs.readFileSync(this.file(e)) : null; }

  // Adds a checked, decoded file. duration: seconds, from the player window.
  // Returns { ok, sound, existed } or { ok: false, reason: 'format' | 'too-big' | 'too-long' | 'full' }.
  add(buf, { name, duration }) {
    const c = checkFile(buf, this.limits);
    if (!c.ok) return c;
    const id = soundId(buf);
    if (this.sounds.has(id)) return { ok: true, sound: this.sounds.get(id), existed: true };
    if (typeof duration !== 'number' || !(duration > 0)) return { ok: false, reason: 'format' };
    if (duration > this.limits.seconds) return { ok: false, reason: 'too-long' };
    if (this.totalBytes() + buf.length > this.limits.totalBytes) return { ok: false, reason: 'full' };
    const e = { id, name: cleanName(name), ext: c.format, bytes: buf.length, duration: Math.round(duration * 100) / 100, volume: 1 };
    fs.mkdirSync(this.dir, { recursive: true });
    fs.writeFileSync(this.file(e), buf);
    this.sounds.set(id, e);
    this.save();
    this.emit('change');
    return { ok: true, sound: e, existed: false };
  }

  remove(id) {
    const e = this.get(id);
    if (!e) return false;
    this.sounds.delete(id);
    this.save();
    fs.rmSync(this.file(e), { force: true });
    this.emit('change');
    return true;
  }

  setVolume(id, volume) {
    const e = this.get(id);
    if (!e || typeof volume !== 'number' || !Number.isFinite(volume)) return false;
    e.volume = cleanVolume(volume);
    this.save();
    this.emit('change');
    return true;
  }
}

module.exports = { SoundLibrary, soundFormat, soundId, checkFile, cleanName, cleanEntry, LIMITS, ID, EXTS };
