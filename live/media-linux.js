// What's playing on Linux: the MPRIS players on the session bus, read with busctl (systemd), which
// answers in JSON (checked on 2026-12-20: ~6 ms a reading, with Firefox on GNOME and a player on
// XFCE). A playing player wins over a paused one. The cover is taken only from a local file
// (mpris:artUrl as file://); a web address is never fetched: live data opens no connection.
const { execFile } = require('child_process');
const fs = require('fs');
const { fileURLToPath } = require('url');
const { COVER_MAX, makeCover, clip } = require('./cover');

const TIMEOUT_MS = 1500;
const MAX_PLAYERS = 8;
const PLAYER = /^org\.mpris\.MediaPlayer2\.[A-Za-z0-9_.-]{1,200}$/;

const busctl = (args) => new Promise((resolve, reject) => {
  execFile('busctl', ['--user', '--json=short', ...args], { timeout: TIMEOUT_MS }, (e, out) => (e ? reject(e) : resolve(String(out))));
});

// ListNames' answer → the MPRIS players. playerctld only repeats another player, so it's skipped.
function parsePlayers(out) {
  let names = [];
  try { names = JSON.parse(out).data[0]; } catch { return []; }
  return Array.isArray(names) ? names.filter((n) => typeof n === 'string' && PLAYER.test(n) && !n.endsWith('.playerctld')).slice(0, MAX_PLAYERS) : [];
}

const text = (v) => (v && typeof v.data === 'string' ? v.data : '');
const list = (v) => (v && Array.isArray(v.data) ? v.data.filter((x) => typeof x === 'string').join(', ') : text(v));

// get-property's answer (PlaybackStatus, then Metadata, one JSON per line) → { status, title, artist,
// album, artUrl }, or null
function parsePlayer(out) {
  const lines = String(out).split('\n').filter(Boolean);
  let status;
  let meta;
  try { status = JSON.parse(lines[0]).data; meta = JSON.parse(lines[1]).data; } catch { return null; }
  if (typeof status !== 'string' || !meta || typeof meta !== 'object') return null;
  return {
    status: status === 'Playing' ? 'playing' : status === 'Paused' ? 'paused' : 'stopped',
    title: text(meta['xesam:title']),
    artist: list(meta['xesam:artist']),
    album: text(meta['xesam:album']),
    artUrl: text(meta['mpris:artUrl']),
  };
}

// The cover from a file:// address, or null
function readCoverFile(artUrl) {
  if (!/^file:\/\//i.test(artUrl)) return null;
  try {
    const file = fileURLToPath(artUrl);
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > COVER_MAX) return null;
    return makeCover(fs.readFileSync(file));
  } catch { return null; }
}

function createLinuxMedia() {
  let artUrl = null;
  let cover = null;
  return {
    name: 'linux-mpris',
    // { title, artist, album, status, cover: hash | null }, or null when no player is open
    async read() {
      const players = parsePlayers(await busctl(['call', 'org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'ListNames']));
      const found = [];
      for (const name of players) {
        try {
          const p = parsePlayer(await busctl(['get-property', name, '/org/mpris/MediaPlayer2', 'org.mpris.MediaPlayer2.Player', 'PlaybackStatus', 'Metadata']));
          if (p) found.push(p);
        } catch { /* the player left meanwhile, or doesn't answer */ }
      }
      const p = found.find((x) => x.status === 'playing') || found.find((x) => x.status === 'paused') || found[0];
      if (!p) { artUrl = null; cover = null; return null; }
      if (p.artUrl !== artUrl) { artUrl = p.artUrl; cover = readCoverFile(p.artUrl); }
      return { title: clip(p.title), artist: clip(p.artist), album: clip(p.album), status: p.status, cover: cover ? cover.hash : null };
    },
    cover: () => cover,
  };
}

module.exports = { createLinuxMedia, parsePlayers, parsePlayer };
