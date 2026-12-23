// The gallery (gallery.js): the index is checked like a manifest (a bad entry never hides the
// others), files must match their entry, and installed shards are matched to entries by where they
// came from or by id and author. Plus gallery links and the small-document download.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { Readable } = require('stream');
const gallery = require('../gallery');
const { parseLink } = require('../links');
const { downloadText } = require('../download');

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const entry = (extra = {}) => ({
  id: 'sc-mfd', name: 'SC MFD', author: 'Gabriel Hernandez', description: 'Cockpit MFD', icon: '🚀',
  version: '3.1.0', minAppVersion: '0.1.0', license: 'Apache-2.0', url: 'https://github.com/libreshard/libreshard-sc-mfd',
  tags: ['games'], keys: ['ralt+r', 'F5'], apps: ['starcitizen'],
  download: { url: 'https://github.com/x/sc-mfd-3.1.0.libreshard', sha256: 'a'.repeat(64), size: 100 },
  ...extra,
});

test('the index keeps valid entries, drops bad ones and refuses other formats', () => {
  const entries = gallery.cleanIndex({
    format: 1,
    shards: [
      entry(),
      entry({ id: 'zz-paid', name: 'A paid one', download: undefined, paid: true, price: '4 USD', buyUrl: 'https://shop.example/a' }),
      entry({ id: 'sc-mfd', name: 'Impostor' }), // same id: the first wins
      entry({ id: 'BAD ID' }),
      entry({ id: 'no-license', license: undefined }),
      entry({ id: 'http-download', download: { url: 'http://x.example/a', sha256: 'a'.repeat(64), size: 1 } }),
      entry({ id: 'short-sha', download: { url: 'https://x.example/a', sha256: 'abc', size: 1 } }),
      entry({ id: 'huge', download: { url: 'https://x.example/a', sha256: 'a'.repeat(64), size: 60 * 1024 * 1024 } }),
      entry({ id: 'paid-no-shop', paid: true, price: '4 USD', download: undefined }),
      entry({ id: 'no-keys', keys: [] }),
      'not an object',
      entry({ id: 'odd-fields', name: 'Odd fields', tags: ['games', 'nonsense'], url: 'javascript:alert(1)', description: 'x'.repeat(500) }),
    ],
  });
  assert.deepEqual(entries.map((e) => e.id), ['zz-paid', 'odd-fields', 'sc-mfd'], 'sorted by name');
  const sc = entries.find((e) => e.id === 'sc-mfd');
  assert.equal(sc.name, 'SC MFD');
  assert.deepEqual(sc.keys, ['ralt+r', 'f5'], 'keys normalized');
  const odd = entries.find((e) => e.id === 'odd-fields');
  assert.deepEqual(odd.tags, ['games']);
  assert.equal(odd.url, undefined);
  assert.equal([...odd.description].length, 160);
  assert.equal(entries.find((e) => e.id === 'zz-paid').download, undefined);
  assert.throws(() => gallery.cleanIndex({ format: 2, shards: [] }), /newer/);
  assert.throws(() => gallery.cleanIndex({ shards: [] }), /format/);
  assert.throws(() => gallery.cleanIndex([]), /not a gallery index/);
});

test('a downloaded file matches its entry only with the same size and sha256', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'libreshard-gal-'));
  try {
    const file = path.join(dir, 'a.libreshard');
    const data = Buffer.from('PK\u0003\u0004 a shard');
    fs.writeFileSync(file, data);
    assert.equal(gallery.matchesEntry(file, { download: { sha256: sha(data), size: data.length } }), true);
    assert.equal(gallery.matchesEntry(file, { download: { sha256: sha(data), size: data.length + 1 } }), false);
    assert.equal(gallery.matchesEntry(file, { download: { sha256: 'b'.repeat(64), size: data.length } }), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('installed shards match entries by their source, or by id and author', () => {
  const [e] = gallery.cleanIndex({ format: 1, shards: [entry()] });
  const at = (shard, appVersion = '0.5.0') => gallery.annotate([e], [shard].filter(Boolean), appVersion)[0];
  assert.equal(at(null).installed, null);
  const fromGallery = at({ id: 'sc-mfd', version: '3.0.0', author: 'Someone else', source: { kind: 'gallery', id: 'sc-mfd' } });
  assert.deepEqual([fromGallery.installed.same, fromGallery.update], [true, true], 'installed from the gallery: an older version');
  const byAuthor = at({ id: 'sc-mfd', version: '3.1.0', author: 'Gabriel Hernandez', source: { kind: 'url', host: 'github.com' } });
  assert.deepEqual([byAuthor.installed.same, byAuthor.update], [true, false], 'same id and author: the same shard, up to date');
  const other = at({ id: 'sc-mfd', version: '1.0.0', author: 'Someone else', source: null });
  assert.deepEqual([other.installed.same, other.update], [false, false], 'same id, another author: not this entry');
  const bundled = at({ id: 'sc-mfd', version: '1.0.0', author: 'Gabriel Hernandez', bundled: true });
  assert.equal(bundled.update, false);
  assert.equal(at({ id: 'sc-mfd', version: 'beta', author: 'Gabriel Hernandez' }).update, false, 'an odd version never breaks the list');
  assert.equal(at(null, '0.0.9').needsApp, true);
  assert.equal(at(null, '0.1.0').needsApp, false);
  assert.equal(gallery.entryFor([e], { id: 'sc-mfd', author: 'Gabriel Hernandez' }), e);
  assert.equal(gallery.entryFor([e], { id: 'other', author: 'Gabriel Hernandez' }), null);
});

test('a shard saved by the editor, such as a copy of a gallery panel, is never taken for a gallery entry', () => {
  const [e] = gallery.cleanIndex({ format: 1, shards: [entry({ version: '1.1.0' })] });
  // The copy has its own id, the original's author and came from the editor
  const copy = { id: 'panel-sc-mfd-copy-ab12', version: '1.0.1', author: 'Gabriel Hernandez', source: { kind: 'editor' } };
  assert.equal(gallery.entryFor([e], copy), null);
  const original = { id: 'sc-mfd', version: '1.0.1', author: 'Gabriel Hernandez', source: { kind: 'gallery', id: 'sc-mfd' } };
  const [a] = gallery.annotate([e], [copy, original], '0.5.1');
  assert.deepEqual([a.installed, a.update], [{ version: '1.0.1', same: true }, true], 'the update is offered to the original only');
  // Even with the entry's id and author: what the editor saved here is the user's own work
  const sameId = { id: 'sc-mfd', version: '1.0.1', author: 'Gabriel Hernandez', source: { kind: 'editor' } };
  assert.equal(gallery.entryFor([e], sameId), null);
  const [b] = gallery.annotate([e], [sameId], '0.5.1');
  assert.deepEqual([b.installed, b.update], [{ version: '1.0.1', same: false }, false], 'never "up to date", never an update that would replace it');
  // A shard installed from a file still matches by id and author (bought and installed by hand)
  assert.equal(gallery.entryFor([e], { ...sameId, source: { kind: 'file' } }), e);
});

test('gallery links name an entry; the file and its sha256 come from the index', () => {
  assert.deepEqual(parseLink('libreshard://install?gallery=sc-mfd'), { action: 'install', gallery: 'sc-mfd' });
  assert.equal(parseLink('libreshard://install?gallery=Not%20An%20Id'), null);
  assert.deepEqual(parseLink('libreshard://install?gallery=sc-mfd&url=https%3A%2F%2Fevil.example%2Fx'), { action: 'install', gallery: 'sc-mfd' }, 'the gallery wins over an address');
});

/* ---------- connectors (0.8.2) ---------- */

const connectorEntry = (extra = {}) => ({
  id: 'elite-dangerous', name: 'Elite Dangerous', author: 'LibreShard', github: 'libreshard-bot', description: 'Ship state from the journal',
  icon: '🚀', version: '1.0.0', minAppVersion: '0.8.1', license: 'MIT-0', url: 'https://github.com/libreshard/elite',
  source: 'https://github.com/libreshard/elite/tree/v1.0.0', tags: ['games'], connect: [], files: 1,
  download: { url: 'https://github.com/libreshard/elite/releases/download/v1.0.0/elite.libreshard', sha256: 'b'.repeat(64), size: 200 },
  ...extra,
});

test('the index\'s connectors: kept apart, with the author\'s GitHub account, their code and where they connect', () => {
  const raw = {
    format: 1,
    shards: [entry()],
    connectors: [
      connectorEntry(),
      connectorEntry({ id: 'obs-remote', name: 'OBS remote', connect: ['ws://{host}:{port}', 'ws://{host}:{port}'], files: undefined }),
      connectorEntry({ id: 'elite-dangerous', name: 'Impostor' }),
      connectorEntry({ id: 'no-github', github: undefined }),
      connectorEntry({ id: 'bad-github', github: '-nope' }),
      connectorEntry({ id: 'long-github', github: 'a'.repeat(40) }),
      connectorEntry({ id: 'no-source', source: undefined }),
      connectorEntry({ id: 'http-source', source: 'http://github.com/x' }),
      connectorEntry({ id: 'no-connect', connect: undefined }),
      connectorEntry({ id: 'bad-connect', connect: ['ws://x\n'] }),
      connectorEntry({ id: 'many-files', files: 6 }),
      connectorEntry({ id: 'paid', download: undefined, paid: true, price: '4 USD', buyUrl: 'https://shop.example/a' }),
      connectorEntry({ id: 'BAD' }),
    ],
  };
  assert.deepEqual(gallery.cleanIndex(raw).map((e) => e.id), ['sc-mfd'], 'shards don\'t change');
  const list = gallery.cleanConnectors(raw);
  assert.deepEqual(list.map((e) => e.id), ['elite-dangerous', 'obs-remote']);
  assert.deepEqual(list[0], connectorEntry());
  assert.deepEqual(list[1].connect, ['ws://{host}:{port}']);
  assert.equal(list[1].files, 0);
  assert.equal('keys' in list[0], false);
  assert.deepEqual(gallery.cleanConnectors({ format: 1, shards: [] }), [], 'an index from before 0.8.2');
  assert.deepEqual(gallery.cleanConnectors({ format: 1, shards: [], connectors: 'x' }), []);
});

test('installed connectors match entries by their source or author; a bundled one with that id is taken', () => {
  const [e] = gallery.cleanConnectors({ connectors: [connectorEntry({ version: '1.2.0', minAppVersion: '9.0.0' })] });
  const one = (c) => gallery.annotateConnectors([e], c ? [c] : [], '0.8.2')[0];
  assert.deepEqual([one(null).installed, one(null).update, one(null).needsApp], [null, false, true]);
  const fromGallery = one({ id: 'elite-dangerous', version: '1.0.0', author: 'Someone else', source: { kind: 'gallery', id: 'elite-dangerous' } });
  assert.deepEqual(fromGallery.installed, { version: '1.0.0', same: true });
  assert.equal(fromGallery.update, true);
  assert.equal(one({ id: 'elite-dangerous', version: '1.0.0', author: 'LibreShard', source: { kind: 'file' } }).update, true, 'same author');
  const other = one({ id: 'elite-dangerous', version: '1.0.0', author: 'Someone else', source: { kind: 'file' } });
  assert.deepEqual([other.installed.same, other.update], [false, false]);
  const bundled = one({ id: 'elite-dangerous', version: '0.1.0', author: 'LibreShard', source: null, bundled: true });
  assert.deepEqual([bundled.installed.same, bundled.update], [false, false]);
  assert.equal(one({ id: 'elite-dangerous', version: '1.2.0', author: 'LibreShard', source: { kind: 'gallery', id: 'elite-dangerous' } }).update, false);
});

test('a connector link names its gallery entry, apart from shards\' (an id may be both)', () => {
  assert.deepEqual(parseLink('libreshard://install?connector=obs'), { action: 'install', connector: 'obs' });
  assert.deepEqual(parseLink('libreshard://install?gallery=obs'), { action: 'install', gallery: 'obs' });
  assert.equal(parseLink('libreshard://install?connector=../x'), null);
  assert.equal(parseLink('libreshard://install?connector='), null);
});

test('downloadText reads a small document with the same protections and its own size limit', async () => {
  const response = (status, body, headers = {}) => Object.assign(Readable.from([Buffer.from(body)]), { statusCode: status, headers });
  const get = async (u) => (u.hostname === 'libreshard.com' ? response(301, '', { location: 'https://cdn.example/index.json' }) : response(200, '{"format":1,"shards":[]}'));
  assert.equal(await downloadText('https://libreshard.com/gallery/index.json', { get }), '{"format":1,"shards":[]}');
  const big = async () => response(200, 'x'.repeat(50));
  await assert.rejects(downloadText('https://a.example/i.json', { get: big, limits: { maxBytes: 10, timeoutMs: 1000, maxRedirects: 5, maxUrl: 2048 } }), (e) => e.code === 'tooBig');
  await assert.rejects(downloadText('http://a.example/i.json', { get }), (e) => e.code === 'notHttps');
  await assert.rejects(downloadText('https://localhost:9/i.json'), (e) => e.code === 'privateAddress');
});
