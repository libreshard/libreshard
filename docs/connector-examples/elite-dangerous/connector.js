// SPDX-License-Identifier: MIT-0
// Elite Dangerous for LibreShard: an example of a connector that only reads files.
//
// The game writes what's happening to a folder (Saved Games\Frontier Developments\Elite Dangerous):
// - Status.json, rewritten whenever the ship's state changes: landing gear, lights, fuel… as bits of
//   "Flags" (https://elite-journal.readthedocs.io/en/latest/Status%20File/)
// - Journal.<date>.01.log, one per game session, one JSON event per line, only ever added to
//
// The user picks that folder on the PC ("files" in manifest.json). The connector reads it through
// Connector.files by name, never knowing where it is, and publishes what it finds as state, which
// lights a shard's buttons ("state": { "connector": "elite-dangerous", "key": "gear" }).
const FOLDER = 'journal';
const READ_MAX = 5 * 1024 * 1024; // the most LibreShard reads at once

// Status.json "Flags" and "Flags2": state key → bit
const FLAGS = {
  docked: 0, landed: 1, gear: 2, shields: 3, supercruise: 4, 'flight-assist-off': 5, hardpoints: 6,
  'in-wing': 7, lights: 8, 'cargo-scoop': 9, 'silent-running': 10, 'scooping-fuel': 11,
  'mass-locked': 16, 'fsd-charging': 17, 'fsd-cooldown': 18, 'low-fuel': 19, overheating: 20,
  'in-danger': 22, interdicted: 23, 'in-srv': 26, 'analysis-mode': 27, 'night-vision': 28,
};
const FLAGS2 = { 'on-foot': 0 };

const JOURNAL = /^Journal\..+\.log$/;
const bit = (flags, i) => typeof flags === 'number' && ((flags >>> i) & 1) === 1;
const bytes = (text) => new TextEncoder().encode(text).length;

// Only what changed is sent
const sent = {};
function publish(values) {
  const changed = {};
  for (const [key, value] of Object.entries(values)) {
    if (sent[key] !== value) { sent[key] = value; changed[key] = value; }
  }
  if (Object.keys(changed).length) Connector.setState(changed);
}

/* ---------- Status.json ---------- */

async function readStatus() {
  let file;
  try {
    file = await Connector.files.read(FOLDER, { name: 'Status.json' });
  } catch (e) {
    if (e.code === 'notFound') return; // the game hasn't run yet
    throw e;
  }
  let s;
  try { s = JSON.parse(file.text); } catch { return; } // caught mid-write: the next change reads it whole
  if (!s || typeof s !== 'object') return;
  const values = {};
  // At the main menu the file has no "Flags": nothing is on
  for (const [key, i] of Object.entries(FLAGS)) values[key] = bit(s.Flags, i);
  for (const [key, i] of Object.entries(FLAGS2)) values[key] = bit(s.Flags2, i);
  values.fuel = s.Fuel && typeof s.Fuel.FuelMain === 'number' ? Math.round(s.Fuel.FuelMain * 100) / 100 : null;
  values.cargo = typeof s.Cargo === 'number' ? s.Cargo : null;
  values['legal-state'] = typeof s.LegalState === 'string' ? s.LegalState : null;
  publish(values);
}

/* ---------- The journal ---------- */

let journal = null; // { name, offset }: the newest journal and how far it's been read

function onEvent(e) {
  switch (e.event) {
    case 'Fileheader':
    case 'LoadGame':
      Connector.setStatus('connected', 'Elite Dangerous is running');
      break;
    case 'Location':
    case 'FSDJump':
    case 'CarrierJump':
      publish({ system: typeof e.StarSystem === 'string' ? e.StarSystem : null, station: e.Docked && typeof e.StationName === 'string' ? e.StationName : null });
      break;
    case 'Docked':
      publish({ station: typeof e.StationName === 'string' ? e.StationName : null });
      break;
    case 'Undocked':
      publish({ station: null });
      break;
    case 'Shutdown':
      Connector.setStatus('disconnected', 'Elite Dangerous is closed');
      break;
    default:
  }
}

async function readJournal() {
  const logs = (await Connector.files.list(FOLDER)).filter((f) => JOURNAL.test(f.name));
  if (!logs.length) {
    Connector.setStatus('disconnected', 'No journal yet: start Elite Dangerous');
    return;
  }
  logs.sort((a, b) => a.modified - b.modified || (a.name < b.name ? -1 : 1));
  const newest = logs[logs.length - 1];
  // A new session: from the start (or the last 5 MB of a huge journal; a cut first line is skipped)
  if (!journal || journal.name !== newest.name) journal = { name: newest.name, offset: Math.max(0, newest.size - READ_MAX) };
  if (newest.size < journal.offset) journal.offset = 0;
  const file = await Connector.files.read(FOLDER, { name: journal.name, start: journal.offset });
  // Whole lines only: a line still being written is read next time
  const end = file.text.lastIndexOf('\n');
  if (end < 0) return;
  const lines = file.text.slice(0, end + 1);
  journal.offset += bytes(lines);
  for (const line of lines.split('\n')) {
    if (!line.trim()) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (e && typeof e.event === 'string') onEvent(e);
  }
}

/* ---------- Reading as the game writes ---------- */

// One read at a time; a read asked for again while it waits runs once
let chain = Promise.resolve();
const queued = new Set();
function queue(read) {
  if (queued.has(read)) return;
  queued.add(read);
  chain = chain.then(() => { queued.delete(read); return read(); }).catch(failed);
}

function failed(e) {
  // A failed read is { code, message }
  if (e.code === 'notChosen') Connector.setStatus('error', 'Choose the journal folder in this connector\'s settings');
  else Connector.warn(e.message);
}

Connector.setStatus('connecting', 'Reading the journal folder');
queue(readJournal);
queue(readStatus);
chain.then(() => {
  Connector.files.watch(FOLDER, (change) => {
    if (change.error) return failed(change.error);
    if (change.name === 'Status.json') queue(readStatus);
    else if (JOURNAL.test(change.name || '')) queue(readJournal);
  });
});
