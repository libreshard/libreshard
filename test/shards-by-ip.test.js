// A viewer opened by the fixed name loads shards from the PC's IP that its connection reached
// (server.js localOrigin, the shardOrigin of ok/paired)
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const WebSocket = require('ws');
const { localOrigin } = require('../server');
const { isPrivateAddress } = require('../net');
const { makeShardDir, start, closeClients, rawGet } = require('./helpers');

test('shards load from the private IPv4 address the connection reached, never loopback or IPv6', () => {
  const at = (localAddress, localPort = 7878) => localOrigin({ localAddress, localPort });
  assert.equal(at('192.168.0.5'), 'http://192.168.0.5:7878');
  assert.equal(at('::ffff:10.1.2.3', 7880), 'http://10.1.2.3:7880');
  assert.equal(at('100.101.102.103'), 'http://100.101.102.103:7878', 'Tailscale');
  for (const other of ['127.0.0.1', '::ffff:127.0.0.1', '::1', 'fe80::1', 'fd00::5', '8.8.8.8', '', undefined]) {
    assert.equal(at(other), null, String(other));
  }
});

// A private IPv4 address of this machine, if it has one (CI runners usually do)
const lanIp = Object.values(os.networkInterfaces()).flat()
  .find((i) => i && i.family === 'IPv4' && !i.internal && isPrivateAddress(i.address))?.address;

test('a tablet on the network gets that address for shards, and the viewer may frame it', { skip: !lanIp && 'no private IPv4 address here' }, async () => {
  const shardDir = makeShardDir({ demo: { manifest: { id: 'demo', name: 'Demo', permissions: { keys: ['a'] } } } });
  const s = await start({ shardDirs: [shardDir], host: '0.0.0.0' });
  try {
    const base = `http://${lanIp}:${s.port}`;
    const ws = new WebSocket(`ws://${lanIp}:${s.port}/ws`, { origin: base });
    await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
    const ok = new Promise((r) => ws.once('message', (m) => r(JSON.parse(m))));
    ws.send(JSON.stringify({ type: 'auth', token: s.token }));
    const msg = await ok;
    assert.equal(msg.shardOrigin, base);
    ws.close();

    const page = await fetch(base + '/');
    const csp = page.headers.get('content-security-policy');
    assert.ok(csp.includes(`frame-src 'self' ${base};`), csp);
    // The shard's files answer there with the same session
    assert.equal((await fetch(`${base}/s/${encodeURIComponent(msg.session)}/demo/index.html`)).status, 200);
    // From this machine itself (the This PC panel) there's nothing to change
    assert.doesNotMatch((await rawGet(s.port, '/')).headers['content-security-policy'], /frame-src 'self' http/);
  } finally {
    closeClients();
    s.pairing.stop();
    await new Promise((r) => s.server.close(r));
    require('fs').rmSync(shardDir, { recursive: true, force: true });
  }
});
