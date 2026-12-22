// gRPC for connectors (0.8.1): grpc:// and grpcs:// destinations in the manifest, calls through
// connectors/grpc.js against a fake gRPC server on Node's http2, and the host's "grpc.*" messages
const test = require('node:test');
const assert = require('node:assert/strict');
const http2 = require('http2');
const { validateConnector } = require('../connectors/manifest');
const { resolveTargets } = require('../connectors/net');
const { createGrpcClient, cleanMetadata, methodPath } = require('../connectors/grpc');
const { createConnectorHost } = require('../connectors/host');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(cond, ms = 3000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await sleep(5);
  }
}

const frame = (bytes) => { const b = Buffer.alloc(5 + bytes.length); b.writeUInt32BE(bytes.length, 1); Buffer.from(bytes).copy(b, 5); return b; };
function unframe(body) {
  const out = [];
  for (let i = 0; i + 5 <= body.length;) { const n = body.readUInt32BE(i + 1); out.push(body.subarray(i + 5, i + 5 + n)); i += 5 + n; }
  return out;
}

// A gRPC server with a few methods, as a real one answers them
async function fakeServer() {
  const seen = [];
  const server = http2.createServer();
  const ok = (stream, extra = {}) => stream.respond({ ':status': 200, 'content-type': 'application/grpc', 'x-from-headers': 'yes', ...extra }, { waitForTrailers: true });
  server.on('stream', (stream, headers) => {
    const chunks = [];
    stream.on('data', (c) => chunks.push(c));
    stream.on('end', () => {
      if (stream.destroyed) return; // the client cancelled first
      const msgs = unframe(Buffer.concat(chunks));
      const path = headers[':path'];
      seen.push({ path, headers, msgs });
      const trailers = (status, message) => stream.once('wantTrailers', () => stream.sendTrailers({ 'grpc-status': String(status), ...(message ? { 'grpc-message': encodeURIComponent(message) } : {}), 'x-trailer': 't' }));
      switch (path) {
        case '/test.Echo/Unary':
          ok(stream); trailers(0);
          stream.end(frame(Buffer.concat([Buffer.from('echo:'), msgs[0]])));
          return;
        case '/test.Echo/Ticks': {
          ok(stream); trailers(0);
          const n = msgs[0][0];
          for (let i = 0; i < n; i++) stream.write(frame([i]));
          // One message split over two chunks
          const big = frame(Buffer.alloc(3000, 7));
          stream.write(big.subarray(0, 10));
          setTimeout(() => stream.end(big.subarray(10)), 20);
          return;
        }
        case '/test.Echo/Denied':
          ok(stream); trailers(16, 'bad pass phrase ü');
          stream.end();
          return;
        case '/test.Echo/TrailersOnly':
          stream.respond({ ':status': 200, 'content-type': 'application/grpc', 'grpc-status': '5', 'grpc-message': 'nothing%20here' }, { endStream: true });
          return;
        case '/test.Echo/Two':
          ok(stream); trailers(0);
          stream.write(frame([1]));
          stream.end(frame([2]));
          return;
        case '/test.Echo/None':
          ok(stream); trailers(0);
          stream.end();
          return;
        case '/test.Echo/Slow':
          setTimeout(() => { if (!stream.destroyed) { ok(stream); trailers(0); stream.end(frame([1])); } }, 500);
          return;
        case '/test.Echo/Forever':
          ok(stream);
          stream.write(frame([1]));
          return;
        case '/test.Echo/Compressed':
          ok(stream); trailers(0);
          stream.end(Buffer.from([1, 0, 0, 0, 1, 9]));
          return;
        case '/test.Echo/Html':
          stream.respond({ ':status': 503, 'content-type': 'text/html' }, { endStream: true });
          return;
        default:
          stream.respond({ ':status': 200, 'content-type': 'application/grpc', 'grpc-status': '12' }, { endStream: true });
      }
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  return { server, port, seen, close: () => new Promise((r) => { server.close(r); for (const s of server.sessions || []) s.destroy(); }) };
}

const targetsFor = (port) => [{ scheme: 'grpc', host: '127.0.0.1', port, kind: 'local' }];
function run(client, port, method, bytes, opts = {}, net = {}) {
  return new Promise((resolve) => {
    const messages = [];
    const c = client.call(`grpc://127.0.0.1:${port}`, method, Buffer.from(bytes), opts, { targets: targetsFor(port), ...net });
    c.on('message', (m) => messages.push(m));
    c.on('end', (end) => resolve({ messages, end, call: c }));
  });
}

/* ---------- Manifest ---------- */

test('grpc and grpcs destinations: grpc needs a port, grpcs defaults to 443, neither has a path', () => {
  const check = (connect) => validateConnector({ id: 'x', type: 'connector', settings: [{ id: 'port', type: 'number', label: 'Port', default: 2942 }], connect });
  const ok = check(['grpc://127.0.0.1:2942', 'grpcs://api.example.com', 'grpc://localhost:{port}']);
  assert.equal(ok.ok, true, ok.errors.join('; '));
  assert.deepEqual(resolveTargets(ok.manifest.connect, { port: 2942 }).map((t) => [t.scheme, t.host, t.port, t.kind]), [
    ['grpc', '127.0.0.1', 2942, 'local'], ['grpcs', 'api.example.com', 443, 'internet'], ['grpc', 'localhost', 2942, 'local'],
  ]);
  assert.match(check(['grpc://127.0.0.1']).errors[0], /needs a port/);
  assert.match(check(['grpc://127.0.0.1:2942/sc.Telemetry']).errors[0], /has no path/);
  assert.match(check(['grpcs://api.example.com/x']).errors[0], /has no path/);
});

test('methods and metadata are checked', () => {
  assert.equal(methodPath('sc.external.v1.Telemetry/Subscribe'), '/sc.external.v1.Telemetry/Subscribe');
  assert.equal(methodPath('/a.B/C'), '/a.B/C');
  for (const bad of ['Subscribe', 'a.B/C/D', 'a B/C', '/a.B/', '', 5, '../x/y']) assert.throws(() => methodPath(bad), { code: 'badRequest' }, String(bad));
  assert.deepEqual(cleanMetadata({ authorization: 'Bearer x', 'token-bin': 'AAE=' }), { authorization: 'Bearer x', 'token-bin': 'AAE=' });
  for (const bad of [{ Authorization: 'x' }, { 'grpc-timeout': '1S' }, { te: 'x' }, { ':path': '/x' }, { host: 'x' }, { 'content-type': 'x' }, { a: 'line\nbreak' }, { a: 'ü' }, { 'a-bin': 'not base64!' }, { a: 5 }, []]) {
    assert.throws(() => cleanMetadata(bad), { code: 'badRequest' }, JSON.stringify(bad));
  }
  assert.throws(() => cleanMetadata(Object.fromEntries(new Array(31).fill(0).map((_, i) => ['k' + i, 'v']))), { code: 'badRequest' });
});

/* ---------- Calls ---------- */

test('unary and server-streaming calls, with metadata both ways and statuses', async () => {
  const srv = await fakeServer();
  const client = createGrpcClient();
  try {
    const u = await run(client, srv.port, 'test.Echo/Unary', 'hi', { metadata: { authorization: 'pass' } });
    assert.deepEqual(u.end, { status: 0, code: 'OK', message: '', metadata: { 'x-from-headers': 'yes', 'x-trailer': 't' } });
    assert.equal(u.messages[0].toString(), 'echo:hi');
    const h = srv.seen[0].headers;
    assert.equal(h['content-type'], 'application/grpc');
    assert.equal(h.te, 'trailers');
    assert.equal(h.authorization, 'pass');
    assert.equal(h['grpc-timeout'], '30000m', 'a unary call has a deadline');
    assert.equal(h['user-agent'], 'LibreShard');

    const s = await run(client, srv.port, 'test.Echo/Ticks', [3], { stream: true });
    assert.equal(s.end.status, 0);
    assert.deepEqual(s.messages.slice(0, 3).map((m) => [...m]), [[0], [1], [2]]);
    assert.equal(s.messages[3].length, 3000, 'a message split over chunks arrives whole');
    assert.equal(srv.seen[1].headers['grpc-timeout'], undefined, 'a stream has no deadline unless asked');
    assert.equal(client.sessions.size, 1, 'calls to one destination share a connection');

    assert.deepEqual((await run(client, srv.port, 'test.Echo/Denied', '')).end, { status: 16, code: 'UNAUTHENTICATED', message: 'bad pass phrase ü', metadata: { 'x-from-headers': 'yes', 'x-trailer': 't' } });
    const only = (await run(client, srv.port, 'test.Echo/TrailersOnly', '')).end;
    assert.deepEqual([only.status, only.code, only.message], [5, 'NOT_FOUND', 'nothing here']);
    assert.equal((await run(client, srv.port, 'test.Echo/Missing', '')).end.code, 'UNIMPLEMENTED');
    assert.equal((await run(client, srv.port, 'test.Echo/Two', '')).end.code, 'INTERNAL', 'a unary call gets one answer');
    assert.equal((await run(client, srv.port, 'test.Echo/Two', '', { stream: true })).end.code, 'OK');
    assert.equal((await run(client, srv.port, 'test.Echo/None', '')).end.code, 'INTERNAL');
    assert.equal((await run(client, srv.port, 'test.Echo/Compressed', '')).end.code, 'INTERNAL');
    assert.equal((await run(client, srv.port, 'test.Echo/Html', '')).end.code, 'UNAVAILABLE');
    assert.equal((await run(client, srv.port, 'test.Echo/Slow', '', { timeout: 100 })).end.code, 'DEADLINE_EXCEEDED');

    // Cancelling a stream that never ends
    const forever = new Promise((resolve) => {
      const c = client.call(`grpc://127.0.0.1:${srv.port}`, 'test.Echo/Forever', Buffer.alloc(0), { stream: true }, { targets: targetsFor(srv.port) });
      c.on('message', () => c.cancel());
      c.on('end', resolve);
    });
    assert.equal((await forever).code, 'CANCELLED');
  } finally {
    client.close();
    await srv.close();
  }
});

test('calls are refused before connecting: undeclared, LibreShard itself, bad method, too big', async () => {
  const srv = await fakeServer();
  const client = createGrpcClient({ limits: { messageBytes: 10 } });
  try {
    const refused = async (url, method, bytes, opts, net) => new Promise((resolve) => client.call(url, method, Buffer.from(bytes), opts, net).on('end', resolve));
    const net = { targets: targetsFor(srv.port) };
    assert.equal((await refused(`grpc://127.0.0.1:${srv.port + 1}`, 'a.B/C', '', {}, net)).code, 'notDeclared');
    assert.equal((await refused(`grpcs://127.0.0.1:${srv.port}`, 'a.B/C', '', {}, net)).code, 'notDeclared');
    assert.equal((await refused(`http://127.0.0.1:${srv.port}`, 'a.B/C', '', {}, net)).code, 'badUrl');
    assert.equal((await refused(`grpc://127.0.0.1:${srv.port}`, 'a.B/C', '', {}, { ...net, deny: (t) => t.port === srv.port })).code, 'notDeclared');
    assert.equal((await refused(`grpc://127.0.0.1:${srv.port}`, 'nope', '', {}, net)).code, 'badRequest');
    assert.equal((await refused(`grpc://127.0.0.1:${srv.port}`, 'a.B/C', 'x'.repeat(11), {}, net)).code, 'badRequest');
    assert.equal((await refused(`grpc://127.0.0.1:${srv.port}`, 'a.B/C', '', { timeout: -1 }, net)).code, 'badRequest');
    const end = await refused(`grpc://127.0.0.1:${srv.port}`, 'a.B/C', '', { metadata: { 'grpc-status': '0' } }, net);
    assert.deepEqual([end.code, end.status], ['badRequest', undefined]);
    assert.equal(srv.seen.length, 0, 'nothing reached the server');
    // A reply over the size limit ends the call
    assert.equal((await run(client, srv.port, 'test.Echo/Ticks', [0], { stream: true })).end.code, 'RESOURCE_EXHAUSTED');
  } finally {
    client.close();
    await srv.close();
  }
});

test('a name must resolve where its kind of place says, and a closed port is UNAVAILABLE', async () => {
  const client = createGrpcClient({ lookup: (_h, _o, cb) => cb(null, [{ address: '192.168.1.20', family: 4 }]) });
  try {
    const targets = [{ scheme: 'grpc', host: 'game.example.com', port: 2942, kind: 'internet' }];
    const end = await new Promise((resolve) => client.call('grpc://game.example.com:2942', 'a.B/C', Buffer.alloc(0), {}, { targets }).on('end', resolve));
    assert.equal(end.code, 'notDeclared');
    const probe = http2.createServer();
    await new Promise((r) => probe.listen(0, '127.0.0.1', r));
    const port = probe.address().port;
    await new Promise((r) => probe.close(r));
    const closed = await run(client, port, 'a.B/C', '');
    assert.equal(closed.end.code, 'UNAVAILABLE');
  } finally {
    client.close();
  }
});

/* ---------- Through the broker ---------- */

function setup(port, limits = {}) {
  const { manifest } = validateConnector({ id: 'game', type: 'connector', name: 'Game', version: '1.0.0', connect: [`grpc://127.0.0.1:${port}`] });
  const store = {
    entries: [{ id: 'game', root: '/c/game', manifest, enabled: true }],
    get: (id) => store.entries.find((e) => e.id === id) || null,
    all: () => store.entries,
    forConnector: async () => ({}),
    settingsOf: () => ({ values: {}, secrets: {} }),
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
    open, store,
    timing: { helloMs: 500, pingEveryMs: 1000, pingTimeoutMs: 1000, actionMs: 100, healthyMs: 10000, backoffMs: [20], maxFailures: 3, stateEveryMs: 10 },
    limits,
  });
  return { host, pages };
}

test('host: grpc.unary answers with grpc.result, grpc.open streams grpc.event until the end', async () => {
  const srv = await fakeServer();
  const t = setup(srv.port, { sockets: 2 });
  try {
    t.host.sync();
    await waitFor(() => t.pages.length && t.pages[0].sent.some((m) => m.type === 'settings'));
    const page = t.pages[0];
    const url = `grpc://127.0.0.1:${srv.port}`;
    const result = (req) => page.sent.find((m) => m.type === 'grpc.result' && m.req === req);
    const events = (call) => page.sent.filter((m) => m.type === 'grpc.event' && m.call === call);

    page.onMessage({ type: 'grpc.unary', req: 1, url, method: 'test.Echo/Unary', data: Buffer.from('hi').toString('base64'), metadata: { authorization: 'p' } });
    page.onMessage({ type: 'grpc.unary', req: 2, url, method: 'test.Echo/Denied', data: '' });
    page.onMessage({ type: 'grpc.unary', req: 3, url: `grpc://127.0.0.1:${srv.port + 1}`, method: 'a.B/C', data: '' });
    page.onMessage({ type: 'grpc.unary', req: 4, url, method: 'a.B/C', data: 5 });
    await waitFor(() => [1, 2, 3, 4].every(result));
    assert.equal(result(1).ok, true);
    assert.equal(Buffer.from(result(1).value.data, 'base64').toString(), 'echo:hi');
    assert.equal(result(1).value.metadata['x-trailer'], 't');
    assert.deepEqual(result(2).error, { code: 'UNAUTHENTICATED', status: 16, message: 'bad pass phrase ü', metadata: { 'x-from-headers': 'yes', 'x-trailer': 't' } });
    assert.equal(result(3).error.code, 'notDeclared');
    assert.match(t.host.logs('game').at(-1).text, /not one of this connector's destinations/);
    assert.equal(result(4).error.code, 'badRequest');

    page.onMessage({ type: 'grpc.open', call: 7, url, method: 'test.Echo/Ticks', data: Buffer.from([2]).toString('base64') });
    await waitFor(() => events(7).some((e) => e.event === 'end'));
    assert.deepEqual(events(7).slice(0, 2).map((e) => [...Buffer.from(e.data, 'base64')]), [[0], [1]]);
    assert.deepEqual(events(7).at(-1), { type: 'grpc.event', call: 7, event: 'end', code: 'OK', status: 0, message: '', metadata: { 'x-from-headers': 'yes', 'x-trailer': 't' } });

    // Streams share the connection limit with sockets; cancelling frees the slot
    page.onMessage({ type: 'grpc.open', call: 8, url, method: 'test.Echo/Forever', data: '' });
    page.onMessage({ type: 'grpc.open', call: 9, url, method: 'test.Echo/Forever', data: '' });
    page.onMessage({ type: 'grpc.open', call: 10, url, method: 'test.Echo/Forever', data: '' });
    page.onMessage({ type: 'ws.open', sock: 12, url: `ws://127.0.0.1:${srv.port}` });
    await waitFor(() => events(10).length);
    assert.deepEqual([events(10)[0].code, events(10)[0].message], ['busy', 'At most 2 connections at a time']);
    assert.match(page.sent.find((m) => m.type === 'ws.event' && m.sock === 12).message, /At most 2/, 'WebSockets count with gRPC streams');
    page.onMessage({ type: 'grpc.cancel', call: 8 });
    await waitFor(() => events(8).some((e) => e.event === 'end'));
    assert.equal(events(8).at(-1).code, 'CANCELLED');

    page.onMessage({ type: 'grpc.open', call: 11, url, method: 'test.Echo/Forever', data: '' });
    await waitFor(() => events(11).some((e) => e.event === 'message'));
    t.host.stop('game');
    await sleep(50);
    assert.equal(events(11).filter((e) => e.event === 'end').length, 0, 'nothing goes to a page that is gone');
  } finally {
    t.host.stopAll();
    await srv.close();
  }
});
