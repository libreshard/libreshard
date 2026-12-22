// The Elite Dangerous example connector (docs/connector-examples/elite-dangerous): its manifest, and
// its script run in a VM with a fake window.Connector that reads a fake journal folder through
// connectors/files.js, as the host does
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { validateConnector } = require('../connectors/manifest');
const { createFileAccess } = require('../connectors/files');
const { cleanStateValue } = require('../connectors/host');

const ROOT = path.join(__dirname, '..', 'docs', 'connector-examples', 'elite-dangerous');
const checked = validateConnector(JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8')));
const MANIFEST = checked.manifest;
const SCRIPT = fs.readFileSync(path.join(ROOT, 'connector.js'), 'utf8');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check, what, ms = 3000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return;
    await sleep(5);
  }
  assert.fail(`timed out waiting for ${what}`);
}

function run(folder) {
  const files = createFileAccess({ files: MANIFEST.files, pathOf: () => folder, limits: { watchDebounceMs: 20 } });
  const declared = Object.fromEntries(MANIFEST.state.map((s) => [s.id, s.type]));
  const c = { state: {}, status: null, message: '', logs: [], files };
  // As the preload does: a failure reaches the connector as a plain { code, message }
  const ask = (p) => p.catch((e) => { throw { code: e.code, message: e.message }; });
  const Connector = {
    setState: (values) => {
      for (const [k, v] of Object.entries(values)) {
        assert.ok(k in declared, `"${k}" is declared`);
        assert.notEqual(cleanStateValue(declared[k], v), undefined, `"${k}" has its declared type`);
        if (v === null) delete c.state[k]; else c.state[k] = v;
      }
    },
    setStatus: (status, message = '') => { c.status = status; c.message = message; },
    log: (...a) => c.logs.push(a.join(' ')),
    warn: (...a) => c.logs.push(a.join(' ')),
    files: {
      read: (id, o) => ask(files.read(id, o)),
      list: (id) => ask(files.list(id)),
      watch: (id, cb) => { try { return files.watch(id, cb); } catch (e) { cb({ error: { code: e.code, message: e.message } }); return () => {}; } },
    },
  };
  vm.runInNewContext(SCRIPT, { Connector, TextEncoder, console });
  return c;
}

const line = (e) => JSON.stringify({ timestamp: '2026-12-21T12:00:00Z', ...e }) + '\n';
const GEAR = 1 << 2;
const SHIELDS = 1 << 3;
const LIGHTS = 1 << 8;
const MASS_LOCKED = 1 << 16;
const NIGHT_VISION = 1 << 28;

test('the example manifest is valid and asks only to read one folder', () => {
  assert.equal(checked.ok, true, checked.errors.join('; '));
  assert.deepEqual(MANIFEST.files.map((f) => [f.id, f.type, f.suggest]), [['journal', 'folder', '{home}/Saved Games/Frontier Developments/Elite Dangerous']]);
  assert.deepEqual(MANIFEST.connect, []);
  assert.deepEqual(MANIFEST.actions, []);
});

test('Elite Dangerous: state from Status.json and the newest journal, as the game writes them', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'libreshard-elite-'));
  let c;
  try {
    fs.writeFileSync(path.join(dir, 'Journal.2026-12-20T200000.01.log'), line({ event: 'Fileheader' }) + line({ event: 'Location', StarSystem: 'Old', Docked: false }) + line({ event: 'Shutdown' }));
    const newest = path.join(dir, 'Journal.2026-12-21T120000.01.log');
    fs.writeFileSync(newest, line({ event: 'Fileheader' }) + line({ event: 'LoadGame' }) + line({ event: 'Location', StarSystem: 'Shinrarta Dezhra', Docked: true, StationName: 'Jameson Memorial' }));
    // The connector picks the journal written last
    fs.utimesSync(path.join(dir, 'Journal.2026-12-20T200000.01.log'), new Date('2026-12-20'), new Date('2026-12-20'));
    fs.writeFileSync(path.join(dir, 'Status.json'), JSON.stringify({ event: 'Status', Flags: GEAR | SHIELDS | (1 << 0), Flags2: 1, Fuel: { FuelMain: 31.996, FuelReservoir: 0.5 }, Cargo: 4, LegalState: 'Clean' }));
    c = run(dir);

    await until(() => c.state.system === 'Shinrarta Dezhra' && c.state.fuel !== undefined, 'the first read');
    assert.equal(c.status, 'connected');
    assert.equal(c.state.station, 'Jameson Memorial');
    assert.equal(c.state.docked, true);
    assert.equal(c.state.gear, true);
    assert.equal(c.state.shields, true);
    assert.equal(c.state.lights, false);
    assert.equal(c.state['on-foot'], true);
    assert.equal(c.state.fuel, 32);
    assert.equal(c.state.cargo, 4);
    assert.equal(c.state['legal-state'], 'Clean');

    // The game appends to the journal: only the new lines are read, a half-written one waits
    await sleep(60);
    fs.appendFileSync(newest, line({ event: 'Undocked' }) + line({ event: 'FSDJump', StarSystem: 'Sol' }) + '{"event":"Dock');
    await until(() => c.state.system === 'Sol', 'the jump');
    assert.equal(c.state.station, undefined, 'undocked');
    fs.appendFileSync(newest, 'ed","StationName":"Abraham Lincoln"}\n');
    await until(() => c.state.station === 'Abraham Lincoln', 'the line finished later');

    // The game rewrites Status.json
    fs.writeFileSync(path.join(dir, 'Status.json'), JSON.stringify({ event: 'Status', Flags: LIGHTS | MASS_LOCKED | NIGHT_VISION, Fuel: { FuelMain: 10 } }));
    await until(() => c.state.lights === true, 'the new status');
    assert.equal(c.state.gear, false);
    assert.equal(c.state['mass-locked'], true);
    assert.equal(c.state['night-vision'], true);
    assert.equal(c.state.cargo, undefined);
    // Caught mid-write: ignored until the next change
    fs.writeFileSync(path.join(dir, 'Status.json'), '{"event":"Sta');
    await sleep(80);
    assert.equal(c.state.lights, true);
    // At the main menu: no Flags, nothing on
    fs.writeFileSync(path.join(dir, 'Status.json'), JSON.stringify({ event: 'Status' }));
    await until(() => c.state.lights === false, 'the menu');

    // A new session starts a new journal; quitting says so
    fs.writeFileSync(path.join(dir, 'Journal.2026-12-21T180000.01.log'), line({ event: 'Fileheader' }) + line({ event: 'Location', StarSystem: 'Deciat', Docked: false }) + line({ event: 'Shutdown' }));
    await until(() => c.state.system === 'Deciat', 'the new journal');
    await until(() => c.status === 'disconnected', 'the shutdown');
  } finally {
    if (c) c.files.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Elite Dangerous: no folder chosen yet asks for it', async () => {
  const c = run(null);
  await until(() => c.status === 'error', 'the error');
  assert.match(c.message, /Choose the journal folder/);
});
