// "Web request" actions: what a binding may hold (cleanHttp), the request itself against a local
// server (redirects, timeout, secret headers, LibreShard itself) and the encrypted secret store.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { cleanHttp, cleanBinding, bindingKey, publicActions } = require('../actions');
const { sendWebRequest, targetsFor, WebSecrets, secretRefs } = require('../http-action');

const REF = '0123456789abcdef';

/* ---------- What a binding holds ---------- */

test('cleanHttp keeps a valid request, normalizes the address and names it by its host', () => {
  assert.deepEqual(cleanHttp({ method: 'POST', url: 'http://homeassistant.local:8123/api/webhook/lights', headers: [{ name: 'X-Mode', value: 'on' }], body: '{"a":1}' }), {
    method: 'POST', url: 'http://homeassistant.local:8123/api/webhook/lights', headers: [{ name: 'X-Mode', value: 'on' }], body: '{"a":1}', name: 'homeassistant.local',
  });
  assert.deepEqual(cleanHttp({ method: 'GET', url: 'https://Example.com', name: '  Lights  ' }), { method: 'GET', url: 'https://example.com/', headers: [], name: 'Lights' });
  // An empty body is no body
  assert.equal(cleanHttp({ method: 'GET', url: 'https://example.com', body: '' }).body, undefined);
});

test('cleanHttp refuses what a request may not carry', () => {
  const base = { method: 'POST', url: 'https://example.com/hook' };
  const bad = [
    { ...base, method: 'DELETE' },
    { ...base, url: 'ftp://example.com/' },
    { ...base, url: 'https://user:pass@example.com/' },
    { ...base, url: 'not an address' },
    { ...base, url: 'https://example.com/' + 'a'.repeat(2100) },
    { method: 'GET', url: base.url, body: 'x' },
    { ...base, body: 'x'.repeat(16 * 1024 + 1) },
    { ...base, headers: [{ name: 'Host', value: 'evil' }] },
    { ...base, headers: [{ name: 'Content-Length', value: '1' }] },
    { ...base, headers: [{ name: 'bad name', value: 'x' }] },
    { ...base, headers: [{ name: 'X-A', value: 'a\nb' }] },
    { ...base, headers: [{ name: 'X-A', value: '1' }, { name: 'x-a', value: '2' }] },
    { ...base, headers: Array.from({ length: 11 }, (_, i) => ({ name: 'X-' + i, value: 'v' })) },
    { ...base, extra: true },
  ];
  for (const v of bad) assert.equal(cleanHttp(v), null, JSON.stringify(v).slice(0, 120));
});

test('a secret header is kept by reference; its value is only taken when the PC saves it', () => {
  const v = { method: 'POST', url: 'https://example.com/hook', headers: [{ name: 'Authorization', secret: REF }] };
  assert.deepEqual(cleanHttp(v).headers, [{ name: 'Authorization', secret: REF }]);
  const typed = { ...v, headers: [{ name: 'Authorization', value: 'Bearer abc', secret: true }] };
  assert.equal(cleanHttp(typed), null, 'a typed secret never reaches action-bindings.json');
  assert.deepEqual(cleanHttp(typed, { newSecrets: true }).headers, [{ name: 'Authorization', value: 'Bearer abc', secret: true }]);
  assert.equal(cleanHttp({ ...v, headers: [{ name: 'Authorization', secret: 'nothex' }] }), null);
  assert.equal(cleanHttp({ ...v, headers: [{ name: 'Authorization', secret: REF, value: 'x' }] }), null);
});

test('as a binding: approved by what it sends, and the tablet only learns its name', () => {
  const b = cleanBinding({ http: { method: 'GET', url: 'https://example.com/?token=abc', name: 'Lights' } });
  assert.ok(b);
  assert.match(bindingKey(b), /^http:/);
  assert.equal(cleanBinding({ http: { method: 'GET', url: 'https://example.com/' }, keys: 'f13' }), null);
  const pub = publicActions([{ id: 'lights', binding: b, pending: false }]);
  assert.deepEqual(pub, { lights: { http: 'Lights' } });
  assert.deepEqual([...secretRefs(new Map([['s', new Map([['a', { http: { headers: [{ name: 'A', secret: REF }] } }], ['b', { keys: 'f1' }]])]]))], [REF]);
});

/* ---------- The request ---------- */

// A local server: each test says what it answers for each path, and every request is kept
async function withHttp(routes, fn) {
  const seen = [];
  // A Map, so a path like /constructor can't reach the object's own methods
  const table = new Map(Object.entries(routes));
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, headers: req.headers, body });
      const route = table.get(req.url.split('?')[0]);
      if (typeof route !== 'function') { res.writeHead(404); res.end(); return; }
      route(req, res, server.address().port);
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(base, seen, server.address().port);
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
}
const answer = (status, headers = {}) => (req, res) => { res.writeHead(status, headers); res.end('ignored'); };
const req = (url, more = {}) => ({ method: 'POST', url, headers: [], name: 'Test', ...more });

test('a 2xx answer is ok; any other status says which', () => withHttp({
  '/ok': answer(204), '/fail': answer(500), '/teapot': answer(418),
}, async (base, seen) => {
  assert.deepEqual(await sendWebRequest(req(base + '/ok', { body: '{"on":true}' })), { ok: true, status: 204 });
  assert.equal(seen[0].method, 'POST');
  assert.equal(seen[0].body, '{"on":true}');
  assert.equal(seen[0].headers['content-type'], 'application/json', 'a JSON body says so');
  assert.equal(seen[0].headers['user-agent'], 'LibreShard');
  assert.deepEqual(await sendWebRequest(req(base + '/fail')), { ok: false, reason: 'status', status: 500 });
  assert.deepEqual(await sendWebRequest(req(base + '/teapot', { method: 'GET' })), { ok: false, reason: 'status', status: 418 });
  await sendWebRequest(req(base + '/ok', { body: 'hello', headers: [{ name: 'X-Mode', value: 'on' }] }));
  assert.equal(seen[3].headers['content-type'], 'text/plain; charset=utf-8');
  assert.equal(seen[3].headers['x-mode'], 'on');
  await sendWebRequest(req(base + '/ok', { body: 'a=1', headers: [{ name: 'Content-Type', value: 'application/x-www-form-urlencoded' }] }));
  assert.equal(seen[4].headers['content-type'], 'application/x-www-form-urlencoded', 'a type the user gave wins');
}));

test('a secret header is resolved when sending; a missing one stops the request', () => withHttp({ '/ok': answer(200) }, async (base, seen) => {
  const r = req(base + '/ok', { headers: [{ name: 'Authorization', secret: REF }] });
  assert.deepEqual(await sendWebRequest(r, { secret: async (ref) => (ref === REF ? 'Bearer abc' : null) }), { ok: true, status: 200 });
  assert.equal(seen[0].headers.authorization, 'Bearer abc');
  assert.deepEqual(await sendWebRequest(r, { secret: async () => null }), { ok: false, reason: 'secret' });
  assert.equal(seen.length, 1, 'nothing was sent without it');
}));

test('redirects: followed on the same server, 303 becomes a GET, 307 keeps the method and the body', () => withHttp({
  '/see': answer(303, { Location: '/ok' }),
  '/temp': answer(307, { Location: '/ok' }),
  '/ok': answer(200),
}, async (base, seen) => {
  assert.deepEqual(await sendWebRequest(req(base + '/see', { body: '{"a":1}' })), { ok: true, status: 200 });
  assert.deepEqual(seen.map((x) => [x.method, x.url, x.body]), [['POST', '/see', '{"a":1}'], ['GET', '/ok', '']]);
  assert.equal(seen[1].headers['content-type'], undefined);
  seen.length = 0;
  assert.deepEqual(await sendWebRequest(req(base + '/temp', { body: '{"a":1}' })), { ok: true, status: 200 });
  assert.deepEqual(seen.map((x) => [x.method, x.url, x.body]), [['POST', '/temp', '{"a":1}'], ['POST', '/ok', '{"a":1}']]);
}));

test('a redirect to another server is not followed, so a secret header never reaches it', () => withHttp({
  '/other-port': (q, res, port) => { res.writeHead(302, { Location: `http://127.0.0.1:${port + 1}/x` }); res.end(); },
  '/other-host': (q, res, port) => { res.writeHead(302, { Location: `http://localhost:${port}/ok` }); res.end(); },
  '/loop': answer(302, { Location: '/loop' }),
}, async (base, seen) => {
  const secret = async () => 'Bearer abc';
  const headers = [{ name: 'Authorization', secret: REF }];
  assert.deepEqual(await sendWebRequest(req(base + '/other-port', { headers }), { secret }), { ok: false, reason: 'redirect' });
  assert.deepEqual(await sendWebRequest(req(base + '/other-host', { headers }), { secret }), { ok: false, reason: 'redirect' });
  assert.equal(seen.length, 2);
  seen.length = 0;
  assert.deepEqual(await sendWebRequest(req(base + '/loop')), { ok: false, reason: 'tooManyRedirects' });
  assert.equal(seen.length, 4, 'the request and 3 redirects');
}));

test('a server that doesn\'t answer in time, or isn\'t there, fails without hanging', async () => {
  await withHttp({ '/slow': () => {} }, async (base) => {
    const t0 = Date.now();
    assert.deepEqual(await sendWebRequest(req(base + '/slow'), { limits: { timeoutMs: 200, redirects: 3 } }), { ok: false, reason: 'timeout' });
    assert.ok(Date.now() - t0 < 2000);
  });
  const free = http.createServer();
  await new Promise((r) => free.listen(0, '127.0.0.1', r));
  const port = free.address().port;
  await new Promise((r) => free.close(r));
  assert.deepEqual(await sendWebRequest(req(`http://127.0.0.1:${port}/`)), { ok: false, reason: 'network' });
});

test('never to LibreShard itself, by address or by a name that resolves to it', () => withHttp({ '/ok': answer(200) }, async (base, seen, port) => {
  const deny = (t) => t.port === port && (t.host === '127.0.0.1' || t.host === 'localhost');
  assert.deepEqual(await sendWebRequest(req(base + '/ok'), { deny }), { ok: false, reason: 'self' });
  const lookup = (host, opts, cb) => cb(null, [{ address: '127.0.0.1', family: 4 }]);
  assert.deepEqual(await sendWebRequest(req(`http://myself.test:${port}/ok`), { deny, lookup }), { ok: false, reason: 'self' });
  assert.equal(seen.length, 0);
}));

test('targetsFor: the address typed, and the same host on the usual http and https ports', () => {
  assert.deepEqual(targetsFor('http://ha.local:8123/x').map((x) => `${x.scheme}:${x.port}`), ['http:8123', 'http:80', 'https:443']);
  assert.deepEqual(targetsFor('https://example.com/').map((x) => `${x.scheme}:${x.port}`), ['https:443', 'http:80']);
});

/* ---------- Secret header values ---------- */

test('WebSecrets keeps values encrypted by reference and forgets the ones no binding names', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'libreshard-websecrets-'));
  try {
    const file = path.join(dir, 'web-secrets.json');
    const secrets = { encrypt: async (v) => 'safe:' + Buffer.from(v).toString('base64'), decrypt: async (v) => Buffer.from(v.slice(5), 'base64').toString() };
    const s = new WebSecrets({ file, secrets });
    const a = await s.put('Bearer abc');
    const b = await s.put('key-2');
    assert.match(a, /^[0-9a-f]{16}$/);
    assert.notEqual(a, b);
    assert.ok(!fs.readFileSync(file, 'utf8').includes('Bearer abc'), 'never in clear');
    assert.equal(await s.get(a), 'Bearer abc');
    assert.equal(s.has(b), true);
    assert.equal(await s.get('ffffffffffffffff'), null);
    s.prune(new Set([a]));
    assert.equal(s.has(b), false);
    assert.equal(await new WebSecrets({ file, secrets }).get(a), 'Bearer abc', 'kept on disk');
    const broken = new WebSecrets({ file, secrets: { ...secrets, decrypt: async () => { throw new Error('other PC'); } } });
    assert.equal(await broken.get(a), null, 'a value this PC can\'t decrypt is as good as gone');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
