// The connectors' network broker (connectors/net.js): only declared destinations, checked when
// connecting and on every redirect, within limits. Local servers stand in for the programs.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { WebSocketServer } = require('ws');
const { resolveTargets, request, socket, guardedLookup, addressFits, cleanHeaders, LIMITS } = require('../connectors/net');
const { validateConnector } = require('../connectors/manifest');

function server(handler) {
  return new Promise((resolve) => {
    const s = http.createServer(handler);
    s.listen(0, '127.0.0.1', () => resolve({ s, port: s.address().port, close: () => new Promise((r) => { s.closeAllConnections(); s.close(r); }) }));
  });
}
const local = (port, scheme = 'http') => [{ scheme, host: '127.0.0.1', port, kind: 'local' }];

test('targets are the manifest destinations with the settings filled in; unset hosts are left out', () => {
  const { manifest } = validateConnector({
    id: 'x', type: 'connector',
    settings: [{ id: 'host', type: 'host', label: 'H' }, { id: 'port', type: 'number', label: 'P', default: 4455 }],
    connect: ['ws://{host}:{port}', 'https://API.example.com'],
  });
  assert.deepEqual(resolveTargets(manifest.connect, { host: '', port: 4455 }), [{ scheme: 'https', host: 'api.example.com', port: 443, kind: 'internet' }]);
  assert.deepEqual(resolveTargets(manifest.connect, { host: '192.168.1.9', port: 4455 })[0], { scheme: 'ws', host: '192.168.1.9', port: 4455, kind: 'user' });
});

test('a declared destination answers; set-cookie never reaches the connector', async () => {
  // What the server received is recorded here, not echoed back
  let got = null;
  const srv = await server((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      got = { method: req.method, url: req.url, token: req.headers['x-token'], body };
      res.setHeader('set-cookie', 'a=b');
      res.setHeader('content-type', 'text/plain');
      res.end('answer');
    });
  });
  try {
    const r = await request(`http://127.0.0.1:${srv.port}/api?q=1`, { method: 'post', headers: { 'X-Token': 'abc' }, body: 'hi' }, { targets: local(srv.port) });
    assert.equal(r.status, 200);
    assert.equal(r.body, 'answer');
    assert.deepEqual(got, { method: 'POST', url: '/api?q=1', token: 'abc', body: 'hi' });
    assert.equal(r.headers['content-type'], 'text/plain');
    assert.equal(r.headers['set-cookie'], undefined);
  } finally { await srv.close(); }
});

test('anything else is refused before connecting', async () => {
  const targets = local(1234);
  const code = async (url, init = {}, opts = {}) => {
    try { await request(url, init, { targets, ...opts }); return 'ok'; } catch (e) { return e.code; }
  };
  assert.equal(await code('http://127.0.0.1:1235/'), 'notDeclared', 'another port');
  assert.equal(await code('https://127.0.0.1:1234/'), 'notDeclared', 'another scheme');
  assert.equal(await code('http://localhost:1234/'), 'notDeclared', 'another name for the same place');
  assert.equal(await code('ws://127.0.0.1:1234/'), 'badUrl', 'a socket address');
  assert.equal(await code('http://user:pw@127.0.0.1:1234/'), 'badUrl');
  assert.equal(await code('not a url'), 'badUrl');
  assert.equal(await code('http://127.0.0.1:1234/', { method: 'CONNECT' }), 'badRequest');
  assert.equal(await code('http://127.0.0.1:1234/', { method: 'GET', body: 'x' }), 'badRequest');
  assert.equal(await code('http://127.0.0.1:1234/', { headers: { Host: 'evil' } }), 'badRequest');
  assert.equal(await code('http://127.0.0.1:1234/', {}, { deny: (t) => t.port === 1234 }), 'notDeclared', 'LibreShard itself');
  assert.throws(() => cleanHeaders({ 'X-A': 'a\r\nInjected: 1' }), /invalid value/);
  assert.throws(() => cleanHeaders(Object.fromEntries(new Array(LIMITS.headers + 1).fill(0).map((_, i) => [`x-${i}`, '1']))), /Too many/);
});

test('redirects are followed by hand and checked again', async () => {
  const other = await server((_req, res) => res.end('other'));
  const srv = await server((req, res) => {
    if (req.url === '/in') { res.writeHead(302, { location: '/end' }); return res.end(); }
    if (req.url === '/out') { res.writeHead(302, { location: `http://127.0.0.1:${other.port}/` }); return res.end(); }
    if (req.url === '/loop') { res.writeHead(302, { location: '/loop' }); return res.end(); }
    res.end('end');
  });
  try {
    const targets = local(srv.port);
    assert.equal((await request(`http://127.0.0.1:${srv.port}/in`, {}, { targets })).body, 'end');
    await assert.rejects(request(`http://127.0.0.1:${srv.port}/out`, {}, { targets }), { code: 'notDeclared' });
    await assert.rejects(request(`http://127.0.0.1:${srv.port}/loop`, {}, { targets }), { code: 'tooManyRedirects' });
  } finally { await srv.close(); await other.close(); }
});

test('answers too big or too slow fail', async () => {
  const srv = await server((req, res) => {
    if (req.url === '/slow') return setTimeout(() => res.end('late'), 500);
    res.end('x'.repeat(2000));
  });
  try {
    const targets = local(srv.port);
    await assert.rejects(request(`http://127.0.0.1:${srv.port}/big`, {}, { targets, limits: { ...LIMITS, responseBytes: 1000 } }), { code: 'tooBig' });
    await assert.rejects(request(`http://127.0.0.1:${srv.port}/slow`, {}, { targets, limits: { ...LIMITS, timeoutMs: 100 } }), { code: 'timeout' });
    await assert.rejects(request(`http://127.0.0.1:${srv.port}/`, { method: 'POST', body: 'x'.repeat(2000) }, { targets, limits: { ...LIMITS, requestBytes: 1000 } }), { code: 'tooBig' });
  } finally { await srv.close(); }
});

test('a name must resolve where its kind of place says', async () => {
  assert.equal(addressFits('internet', 'api.example.com', '93.184.216.34'), true);
  assert.equal(addressFits('internet', 'api.example.com', '192.168.1.5'), false, 'an internet name pointing into the LAN');
  assert.equal(addressFits('internet', 'api.example.com', '127.0.0.1'), false);
  assert.equal(addressFits('lan', 'nas.local', '192.168.1.5'), true);
  assert.equal(addressFits('lan', 'nas.local', '8.8.8.8'), false);
  assert.equal(addressFits('user', 'whatever', '8.8.8.8'), true, 'the user chose it');
  assert.equal(addressFits('user', 'localhost', '192.168.1.5'), false, 'localhost is always this PC');
  const fake = (addrs) => (_h, _o, cb) => cb(null, addrs.map((address) => ({ address, family: 4 })));
  const target = { scheme: 'http', host: 'api.example.com', port: 80, kind: 'internet' };
  await new Promise((resolve) => guardedLookup(target, fake(['93.184.216.34', '10.0.0.1']))('api.example.com', {}, (err) => {
    assert.equal(err.code, 'EDESTINATION', 'every address must fit');
    resolve();
  }));
  await new Promise((resolve) => guardedLookup(target, fake(['93.184.216.34']))('api.example.com', {}, (err, address) => {
    assert.equal(err, null);
    assert.equal(address, '93.184.216.34');
    resolve();
  }));
  // A name that resolves to a denied address (LibreShard itself) is refused too
  await new Promise((resolve) => guardedLookup({ ...target, kind: 'user' }, fake(['192.168.1.2']), (t) => t.host === '192.168.1.2')('mypc', {}, (err) => {
    assert.equal(err.code, 'EDESTINATION');
    resolve();
  }));
  // A rebinding name: declared as on the internet, resolving to this PC
  const srv = await server((_req, res) => res.end('secret'));
  try {
    await assert.rejects(request(`http://api.example.com:${srv.port}/`, {}, {
      targets: [{ scheme: 'http', host: 'api.example.com', port: srv.port, kind: 'internet' }], lookup: fake(['127.0.0.1']),
    }), { code: 'notDeclared' });
  } finally { await srv.close(); }
});

test('sockets: a declared destination connects, anything else throws right away', async () => {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((r) => wss.on('listening', r));
  wss.on('connection', (c) => c.on('message', (m) => c.send(`echo ${m}`)));
  const port = wss.address().port;
  try {
    const ws = socket(`ws://127.0.0.1:${port}/`, { targets: local(port, 'ws') });
    const reply = await new Promise((resolve, reject) => {
      ws.on('open', () => ws.send('hi'));
      ws.on('message', (m) => resolve(m.toString()));
      ws.on('error', reject);
    });
    assert.equal(reply, 'echo hi');
    ws.close();
    assert.throws(() => socket(`ws://127.0.0.1:${port + 1}/`, { targets: local(port, 'ws') }), { code: 'notDeclared' });
    assert.throws(() => socket(`http://127.0.0.1:${port}/`, { targets: local(port, 'ws') }), { code: 'badUrl' });
    assert.throws(() => socket(`ws://127.0.0.1:${port}/`, { targets: local(port, 'ws'), protocols: ['bad proto'] }), { code: 'badRequest' });
  } finally {
    for (const c of wss.clients) c.terminate();
    await new Promise((r) => wss.close(r));
  }
});
