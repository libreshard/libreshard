// Moving a tablet that came in by IP to the PC's fixed address (/api/move and the 'move' message)
const test = require('node:test');
const assert = require('node:assert/strict');
const { start, connect, closeClients, authed, rawGet } = require('./helpers');

// One server per test, closed afterwards
async function withServer(opts, fn) {
  const s = await start({ shardDirs: [], ...opts });
  try {
    await fn(s);
  } finally {
    closeClients();
    s.pairing.stop();
    await new Promise((r) => s.server.close(r));
  }
}

const FIXED = 'http://libreshard.local:7878';
// Asks for a move token as the viewer does: its session in a header, its storage in the body
const postMove = (s, session, body = { carry: {} }) => fetch(s.base + '/api/move', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-LibreShard-Session': session || '' },
  body: typeof body === 'string' ? body : JSON.stringify(body),
});
const moveToken = async (s, session) => new URL((await (await postMove(s, session)).json()).url).searchParams.get('move');
// Redeems a move token on a new connection, as the viewer does at the fixed address
async function redeem(s, token) {
  const c = connect(s.port);
  await c.opened;
  c.send({ type: 'move', token });
  return c;
}

test('a tablet moves to the fixed address: same device, new token, its storage along', () => withServer({ fixedUrl: () => FIXED }, async (s) => {
  const old = await authed(s);
  const carry = { 'fab-corner': 'br', 'shard-data:notes': 'hello', 'device-token': 'must not travel', 'zoom:demo': 2 };
  const r = await postMove(s, old.session, { carry });
  assert.equal(r.status, 200);
  const { url } = await r.json();
  assert.ok(url.startsWith(FIXED + '/?move='), url);
  assert.match(new URL(url).searchParams.get('move'), /^[A-Za-z0-9_-]{22}$/);

  const c = await redeem(s, new URL(url).searchParams.get('move'));
  const paired = await c.next();
  assert.equal(paired.type, 'paired');
  assert.equal(paired.device.id, s.device.id, 'the same device, not a new one');
  assert.equal(s.devices.all().length, 1);
  assert.notEqual(paired.token, s.token);
  assert.equal(paired.fixedUrl, FIXED);
  assert.deepEqual(paired.carry, { 'fab-corner': 'br', 'shard-data:notes': 'hello' }, 'strings only, never a device token');
  assert.equal(paired.session, old.session, 'the device keeps its session');

  // The old token stops working, the new one signs in
  const stale = connect(s.port);
  await stale.opened;
  stale.send({ type: 'auth', token: s.token });
  assert.equal(await stale.closed, 4001);
  assert.equal((await authed({ port: s.port, token: paired.token })).session, old.session);
}));

test('a move token works once, expires, and dies with its device', () => withServer({ fixedUrl: () => FIXED, moveTtlMs: 100 }, async (s) => {
  const { session } = await authed(s);
  const once = await moveToken(s, session);
  assert.equal((await (await redeem(s, once)).next()).type, 'paired');
  assert.equal(await (await redeem(s, once)).closed, 4001, 'used already');

  const late = await moveToken(s, session);
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(await (await redeem(s, late)).closed, 4001, 'expired');

  // A newer token replaces the previous one of the same device
  const first = await moveToken(s, session);
  const second = await moveToken(s, session);
  assert.equal(await (await redeem(s, first)).closed, 4001, 'replaced');

  s.devices.remove(s.device.id);
  assert.equal(await (await redeem(s, second)).closed, 4001, 'its device was unpaired');
  assert.equal(s.devices.all().length, 0, 'never a new device');
}));

test('an unknown or malformed move token closes the socket with 4001', () => withServer({ fixedUrl: () => FIXED }, async (s) => {
  assert.equal(await (await redeem(s, 'A'.repeat(22))).closed, 4001);
  const c = connect(s.port);
  await c.opened;
  c.send({ type: 'move' });
  assert.equal(await c.closed, 4001);
}));

test('a move token needs a live session, a fixed address and a tablet', () => withServer({ fixedUrl: () => FIXED }, async (s) => {
  assert.equal((await postMove(s, '')).status, 401);
  assert.equal((await postMove(s, 'f'.repeat(32))).status, 401);
  assert.equal((await postMove(s, '', { carry: { big: 'x'.repeat(3 * 1024 * 1024) } })).status, 401, 'checked before the body is read');
  // Other sites can't post JSON without a preflight, and the session header is required anyway
  const form = await fetch(s.base + '/api/move', { method: 'POST', body: 'carry=1', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
  assert.equal(form.status, 401);

  const { session } = await authed(s);
  const bad = await postMove(s, session, '{ nope');
  assert.equal(bad.status, 400);
  assert.doesNotMatch(await bad.text(), /at |node_modules/, 'no stack trace');
  assert.equal((await postMove(s, session, { carry: { big: 'x'.repeat(3 * 1024 * 1024) } })).status, 413);
  assert.equal((await postMove(s, session, { carry: ['not', 'an', 'object'] })).status, 200, 'a bad carry is just dropped');

  // The PC's own panel never moves
  const local = s.devices.add('This PC', '127.0.0.1', { local: true });
  const panel = await authed({ port: s.port, token: local.token });
  assert.equal((await postMove(s, panel.session)).status, 403);
}));

test('without a fixed address there is nothing to move to', () => withServer({}, async (s) => {
  const ok = await authed(s);
  assert.equal((await postMove(s, ok.session)).status, 409);
  assert.doesNotMatch((await rawGet(s.port, '/')).headers['content-security-policy'], /libreshard\.local/);
}));

test('the viewer may reach the fixed address to check the tablet finds it', () => withServer({ fixedUrl: () => FIXED }, async (s) => {
  const csp = (await rawGet(s.port, '/')).headers['content-security-policy'];
  assert.match(csp, new RegExp(`connect-src 'self' ws://127\\.0\\.0\\.1:${s.port} http://libreshard\\.local:7878;`));
}));
