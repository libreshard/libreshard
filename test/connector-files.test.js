// Reading files for connectors (0.8.1): "files" in the manifest, the paths the user picks on the PC
// (connectors/store.js), reading only inside them (connectors/files.js) and the host's "files.*"
// messages.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { validateConnector, diff } = require('../connectors/manifest');
const { createFileAccess, cleanName, expandSuggest } = require('../connectors/files');
const { ConnectorStore } = require('../connectors/store');
const { createConnectorHost } = require('../connectors/host');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(cond, ms = 3000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await sleep(5);
  }
}

function tempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'libreshard-files-'));
  return { dir, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

const FILES = [
  { id: 'journal', type: 'folder', label: 'Journal folder', suggest: '{home}/Saved Games/Frontier Developments/Elite Dangerous' },
  { id: 'config', type: 'file', label: 'Config', extensions: ['json'] },
];

/* ---------- Manifest ---------- */

test('manifest: file entries are checked, and an update lists what it newly wants to read', () => {
  const check = (files) => validateConnector({ id: 'x', type: 'connector', files });
  const ok = check([...FILES, { id: 'notes', type: 'file', label: 'Notes', description: 'Any text file' }]);
  assert.equal(ok.ok, true, ok.errors.join('; '));
  assert.deepEqual(ok.manifest.files[0], FILES[0]);
  assert.deepEqual(ok.manifest.files[2], { id: 'notes', type: 'file', label: 'Notes', description: 'Any text file' });
  assert.deepEqual(check(undefined).manifest.files, []);

  const bad = (entry, re) => assert.match(check([entry]).errors.join(' '), re);
  bad({ id: 'Bad Id', type: 'file', label: 'x' }, /"id"/);
  bad({ id: 'a', type: 'link', label: 'x' }, /"type"/);
  bad({ id: 'a', type: 'file' }, /"label"/);
  bad({ id: 'a', type: 'folder', label: 'x', suggest: 'C:/Users/me' }, /"suggest"/);
  bad({ id: 'a', type: 'folder', label: 'x', suggest: '{home}/../other' }, /"suggest"/);
  bad({ id: 'a', type: 'folder', label: 'x', suggest: '{system}/x' }, /"suggest"/);
  bad({ id: 'a', type: 'folder', label: 'x', extensions: ['json'] }, /"extensions"/);
  bad({ id: 'a', type: 'file', label: 'x', extensions: ['.json'] }, /"extensions"/);
  assert.match(check([FILES[1], FILES[1]]).errors.join(' '), /repeated/);
  assert.match(check(new Array(6).fill(0).map((_, i) => ({ id: 'f' + i, type: 'file', label: 'x' }))).errors.join(' '), /more than 5/);
  assert.match(check('x').errors.join(' '), /must be a list/);

  const before = check([FILES[1]]).manifest;
  const after = check([{ ...FILES[1], type: 'folder', extensions: undefined }, FILES[0]]).manifest;
  assert.deepEqual(diff(before, after).addedFiles, ['config', 'journal'], 'a changed type counts as new');
  assert.deepEqual(diff(after, after).addedFiles, []);
});

test('names and suggestions: no way out of the picked folder', () => {
  for (const name of ['', '.', '..', '../x', 'a/b', 'a\\b', 'C:x', 'a.json:hidden', 'a\u0001', 'x'.repeat(256), 5, null]) {
    assert.equal(cleanName(name), null, JSON.stringify(name));
  }
  assert.equal(cleanName('Journal.2026-12-21T120000.01.log'), 'Journal.2026-12-21T120000.01.log');
  assert.equal(expandSuggest('{home}/Saved Games/X', { home: path.join('C:', 'Users', 'me') }), path.join('C:', 'Users', 'me', 'Saved Games', 'X'));
  assert.equal(expandSuggest('{documents}', { home: '/h' }), null);
  assert.equal(expandSuggest(undefined, { home: '/h' }), null);
});

/* ---------- Reading ---------- */

test('read: the picked file, or a file by name in the picked folder, from a byte on', async () => {
  const t = tempDir();
  try {
    const folder = path.join(t.dir, 'journal');
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, 'Status.json'), '{"Flags":16}');
    fs.writeFileSync(path.join(folder, 'Journal.01.log'), 'línea 1\nline 2\n');
    fs.writeFileSync(path.join(t.dir, 'outside.txt'), 'secret');
    fs.mkdirSync(path.join(folder, 'sub'));
    const config = path.join(t.dir, 'config.json');
    fs.writeFileSync(config, '{"a":1}');
    const picked = { journal: folder, config };
    const files = createFileAccess({ files: FILES, pathOf: (id) => picked[id] || null, limits: { readBytes: 64 } });

    const status = await files.read('journal', { name: 'Status.json' });
    assert.equal(status.text, '{"Flags":16}');
    assert.equal(status.size, 12);
    assert.equal(typeof status.modified, 'number');
    const log = await files.read('journal', { name: 'Journal.01.log' });
    const tail = await files.read('journal', { name: 'Journal.01.log', start: Buffer.byteLength('línea 1\n') });
    assert.equal(tail.text, 'line 2\n');
    assert.equal(tail.size, log.size);
    assert.equal((await files.read('journal', { name: 'Journal.01.log', start: 1000 })).text, '', 'past the end reads nothing');
    assert.equal((await files.read('config')).text, '{"a":1}');

    const fails = (p, code) => assert.rejects(p, { code });
    await fails(files.read('journal', { name: '../outside.txt' }), 'badName');
    await fails(files.read('journal', { name: '..' }), 'badName');
    await fails(files.read('journal'), 'badName');
    await fails(files.read('journal', { name: 'sub' }), 'notFound');
    await fails(files.read('journal', { name: 'missing.json' }), 'notFound');
    await fails(files.read('config', { name: 'other.json' }), 'badName');
    await fails(files.read('config', { start: -1 }), 'badRequest');
    await fails(files.read('config', { start: 1.5 }), 'badRequest');
    await fails(files.read('nope'), 'unknownFile');
    fs.writeFileSync(path.join(folder, 'big.log'), 'x'.repeat(100));
    await fails(files.read('journal', { name: 'big.log' }), 'tooBig');
    assert.equal((await files.read('journal', { name: 'big.log', start: 50 })).text.length, 50);

    const none = createFileAccess({ files: FILES, pathOf: () => null });
    await fails(none.read('config'), 'notChosen');
    await fails(none.list('journal'), 'notChosen');
    assert.throws(() => none.watch('journal', () => {}), { code: 'notChosen' });
  } finally { t.cleanup(); }
});

test('read and list: a link inside the picked folder is never followed', async (t) => {
  const d = tempDir();
  try {
    const folder = path.join(d.dir, 'journal');
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(d.dir, 'outside.txt'), 'secret');
    try { fs.symlinkSync(path.join(d.dir, 'outside.txt'), path.join(folder, 'link.txt'), 'file'); } catch {
      t.skip('this system needs rights to make links');
      return;
    }
    fs.writeFileSync(path.join(folder, 'real.txt'), 'ok');
    const files = createFileAccess({ files: FILES, pathOf: () => folder });
    await assert.rejects(files.read('journal', { name: 'link.txt' }), { code: 'notFound' });
    assert.deepEqual((await files.list('journal')).map((f) => f.name), ['real.txt']);
  } finally { d.cleanup(); }
});

test('list: only plain files in a folder entry, by name, up to the limit', async () => {
  const t = tempDir();
  try {
    for (const n of ['b.log', 'a.json', 'c.txt']) fs.writeFileSync(path.join(t.dir, n), n);
    fs.mkdirSync(path.join(t.dir, 'sub'));
    const files = createFileAccess({ files: FILES, pathOf: (id) => (id === 'journal' ? t.dir : path.join(t.dir, 'a.json')), limits: { listItems: 2 } });
    const list = await files.list('journal');
    assert.deepEqual(list.map((f) => f.name), ['a.json', 'b.log']);
    assert.equal(list[0].size, 6);
    await assert.rejects(files.list('config'), { code: 'badRequest' });
    const gone = createFileAccess({ files: FILES, pathOf: () => path.join(t.dir, 'missing') });
    await assert.rejects(gone.list('journal'), { code: 'notFound' });
  } finally { t.cleanup(); }
});

test('watch: changes in the folder, or to the one file, debounced; stop and close end it', async () => {
  const t = tempDir();
  try {
    const config = path.join(t.dir, 'config.json');
    fs.writeFileSync(config, '1');
    const files = createFileAccess({ files: FILES, pathOf: (id) => (id === 'journal' ? t.dir : config), limits: { watchDebounceMs: 100 } });
    const inFolder = [];
    const onFile = [];
    const stop = files.watch('journal', (e) => inFolder.push(e));
    files.watch('config', (e) => onFile.push(e));
    // macOS (FSEvents) may still report the write just before watching began: let it pass
    await sleep(300);
    inFolder.length = 0;
    onFile.length = 0;
    fs.writeFileSync(path.join(t.dir, 'Status.json'), '{}');
    fs.writeFileSync(path.join(t.dir, 'Status.json'), '{"a":1}');
    await waitFor(() => inFolder.some((e) => e.name === 'Status.json'));
    await sleep(200);
    assert.equal(inFolder.filter((e) => e.name === 'Status.json').length, 1, 'two writes close together are one change');
    assert.deepEqual(onFile, [], 'another file in the folder is not the watched file');
    fs.writeFileSync(config, '2');
    await waitFor(() => onFile.length);
    assert.deepEqual(onFile[0], {});
    stop();
    files.close();
    const before = [inFolder.length, onFile.length];
    fs.writeFileSync(path.join(t.dir, 'Status.json'), '{"b":2}');
    fs.writeFileSync(config, '3');
    await sleep(300);
    assert.deepEqual([inFolder.length, onFile.length], before);
    assert.throws(() => files.watch('nope', () => {}), { code: 'unknownFile' });
  } finally { t.cleanup(); }
});

/* ---------- Store ---------- */

test('store: the picked paths are kept per entry and restart the connector', () => {
  const t = tempDir();
  try {
    const root = path.join(t.dir, 'user', 'elite');
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, 'manifest.json'), JSON.stringify({ id: 'elite', type: 'connector', name: 'Elite', version: '1.0.0', files: FILES }));
    fs.writeFileSync(path.join(root, 'connector.js'), '// hi');
    const paths = { dir: path.join(t.dir, 'user'), bundledDir: path.join(t.dir, 'bundled'), stateFile: path.join(t.dir, 'connectors.json'), dataDir: path.join(t.dir, 'data') };
    const make = () => { const s = new ConnectorStore({ ...paths, appVersion: '0.8.1' }); s.load(); return s; };
    const s = make();
    assert.deepEqual(s.filesOf('elite'), { journal: null, config: null });
    const restarts = [];
    s.on('settings', (id) => restarts.push(id));
    const folder = path.join(t.dir, 'journal');
    s.setFile('elite', 'journal', folder);
    assert.deepEqual(restarts, ['elite']);
    assert.equal(s.fileOf('elite', 'journal'), folder);
    assert.equal(make().fileOf('elite', 'journal'), folder, 'saved in connectors.json');
    assert.throws(() => s.setFile('elite', 'nope', folder), /Unknown file entry/);
    assert.throws(() => s.setFile('elite', 'config', 'relative/path.json'), /Invalid path/);
    assert.throws(() => s.setFile('elite', 'config', path.join(t.dir, 'x'.repeat(1100))), /Invalid path/);
    s.setFile('elite', 'journal', null);
    assert.equal(s.fileOf('elite', 'journal'), null);
    assert.equal(s.fileOf('elite', 'unknown'), null);
  } finally { t.cleanup(); }
});

/* ---------- Through the broker ---------- */

function setup(pathOf, limits = {}) {
  const { manifest } = validateConnector({ id: 'elite', type: 'connector', name: 'Elite', version: '1.0.0', files: FILES });
  const store = {
    entries: [{ id: 'elite', root: '/c/elite', manifest, enabled: true }],
    get: (id) => store.entries.find((e) => e.id === id) || null,
    all: () => store.entries,
    forConnector: async () => ({}),
    settingsOf: () => ({ values: {}, secrets: {} }),
    fileOf: (_id, fileId) => pathOf(fileId),
  };
  const pages = [];
  const open = ({ onMessage, onGone }) => {
    const p = { sent: [], onMessage, onGone };
    p.send = (msg) => { p.sent.push(msg); if (msg.type === 'ping') setImmediate(() => onMessage({ type: 'pong', n: msg.n })); };
    p.close = () => onGone('closed');
    pages.push(p);
    setImmediate(() => onMessage({ type: 'hello' }));
    return p;
  };
  const host = createConnectorHost({
    open, store, netImpl: { resolveTargets: () => [] },
    timing: { helloMs: 500, pingEveryMs: 1000, pingTimeoutMs: 1000, actionMs: 100, healthyMs: 10000, backoffMs: [20], maxFailures: 3, stateEveryMs: 10 },
    limits,
  });
  return { host, pages };
}

test('host: files.read, files.list and files.watch answer the page, by entry id only', async () => {
  const d = tempDir();
  try {
    fs.writeFileSync(path.join(d.dir, 'Status.json'), '{"Flags":16}');
    const t = setup((id) => (id === 'journal' ? d.dir : null), { watches: 1 });
    t.host.sync();
    await waitFor(() => t.pages.length && t.pages[0].sent.some((m) => m.type === 'settings'));
    const page = t.pages[0];
    const result = (req) => page.sent.find((m) => m.type === 'files.result' && m.req === req);
    const events = () => page.sent.filter((m) => m.type === 'files.event');

    page.onMessage({ type: 'files.read', req: 1, file: 'journal', name: 'Status.json' });
    page.onMessage({ type: 'files.list', req: 2, file: 'journal' });
    page.onMessage({ type: 'files.read', req: 3, file: 'journal', name: '../x' });
    page.onMessage({ type: 'files.read', req: 4, file: 'config' });
    page.onMessage({ type: 'files.read', req: 5, file: 'journal', name: 'Status.json', start: 'x' });
    await waitFor(() => [1, 2, 3, 4, 5].every(result));
    assert.equal(result(1).ok, true);
    assert.equal(result(1).value.text, '{"Flags":16}');
    assert.deepEqual(result(2).value.map((f) => f.name), ['Status.json']);
    assert.equal(result(3).error.code, 'badName');
    assert.equal(result(4).error.code, 'notChosen');
    assert.equal(result(5).error.code, 'badRequest');
    assert.ok(!JSON.stringify(page.sent).includes(d.dir.replace(/\\/g, '\\\\')), 'the page never sees where the folder is');

    page.onMessage({ type: 'files.watch', watch: 7, file: 'journal' });
    page.onMessage({ type: 'files.watch', watch: 8, file: 'journal' });
    assert.equal(events().find((e) => e.watch === 8).error.code, 'busy');
    page.onMessage({ type: 'files.watch', watch: 9, file: 'config' });
    await sleep(50);
    fs.writeFileSync(path.join(d.dir, 'Status.json'), '{"Flags":0}');
    await waitFor(() => events().some((e) => e.watch === 7 && e.name === 'Status.json'));
    page.onMessage({ type: 'files.unwatch', watch: 7 });
    page.onMessage({ type: 'files.watch', watch: 10, file: 'config' });
    assert.equal(events().find((e) => e.watch === 10).error.code, 'notChosen', 'unwatching frees the slot');
    t.host.stop('elite');
  } finally { d.cleanup(); }
});
