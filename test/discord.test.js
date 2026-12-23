// Discord's voice (0.8.2): the IPC frames, where Discord listens, the store (the secret and tokens
// encrypted), discord.com's token answers, and the connection against a fake Discord on a real pipe
// (Windows) or socket: READY, authorizing, renewing, muting and deafening, the notices, losing
// Discord and trying again later. Also the targets (actions.js) and their states (live/audio.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const crypto = require('crypto');
const {
  createDiscord, createDiscordStore, pipePaths, encode, createDecoder, requestToken, OP, SCOPES, TOKEN_URL, REDIRECT_URI,
} = require('../live/discord');
const { cleanBuiltin, validateActions, STATEFUL_BUILTINS, fitsKind } = require('../actions');
const { stateOf, createActionStates } = require('../live/audio');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms = 2000) {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error('timed out');
    await sleep(5);
  }
}

const CLIENT = '1234567890123456789';
const SECRET = 'app-secret-value-xyz';
// Reversible, and never the plain text on disk
const secrets = {
  encrypt: async (text) => 'enc:' + Buffer.from(text).toString('base64'),
  decrypt: async (v) => (String(v).startsWith('enc:') ? Buffer.from(v.slice(4), 'base64').toString() : null),
};
const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'libreshard-discord-')), 'discord.json');
const pipeName = () => (process.platform === 'win32'
  ? '\\\\.\\pipe\\libreshard-test-' + crypto.randomBytes(6).toString('hex')
  : path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ls-ipc-')), 'discord-ipc-0'));

// A log that keeps everything, to check nothing about the user, the secret or a token is in it
function memoryLog() {
  const lines = [];
  const add = (level) => (event, data) => lines.push({ level, event, data });
  return { lines, info: add('info'), warn: add('warn'), error: add('error'), text: () => JSON.stringify(lines) };
}

// A fake Discord: answers the handshake with READY (naming a user), AUTHORIZE with a code once the
// test approves, AUTHENTICATE for the tokens it knows, and the voice commands
function fakeDiscord({ ready = true } = {}) {
  const name = pipeName();
  const d = {
    name,
    voice: { mute: false, deaf: false },
    tokens: new Set(),
    received: [],
    handshakes: [],
    approve: null, // (approved: boolean) once an AUTHORIZE waits
    sockets: new Set(),
    ready,
  };
  d.server = net.createServer((s) => {
    d.sockets.add(s);
    s.on('close', () => d.sockets.delete(s));
    s.on('error', () => {});
    const write = (op, data) => { if (!s.destroyed) s.write(encode(op, data)); };
    const dec = createDecoder((op, msg) => {
      if (op === OP.HANDSHAKE) {
        d.handshakes.push(msg);
        if (d.ready) write(OP.FRAME, { cmd: 'DISPATCH', evt: 'READY', data: { v: 1, user: { id: '987654321', username: 'private-user-name' } } });
        return;
      }
      d.received.push(msg);
      const reply = (data, evt) => write(OP.FRAME, { cmd: msg.cmd, data, evt: evt || null, nonce: msg.nonce });
      const error = (code) => reply({ code, message: 'nope' }, 'ERROR');
      if (msg.cmd === 'AUTHORIZE') {
        d.approve = (yes) => { d.approve = null; if (yes) reply({ code: 'auth-code-1' }); else error(5000); };
      } else if (msg.cmd === 'AUTHENTICATE') {
        if (d.tokens.has(msg.args.access_token)) reply({ user: { username: 'private-user-name' }, scopes: SCOPES });
        else error(4009);
      } else if (msg.cmd === 'GET_VOICE_SETTINGS') reply({ ...d.voice });
      else if (msg.cmd === 'SET_VOICE_SETTINGS') {
        Object.assign(d.voice, msg.args);
        reply({ ...d.voice });
      } else if (msg.cmd === 'SUBSCRIBE') reply({ evt: msg.evt });
    });
    s.on('data', (c) => dec.push(c));
  });
  d.listen = () => new Promise((r) => d.server.listen(name, r));
  d.notify = () => { for (const s of d.sockets) s.write(encode(OP.FRAME, { cmd: 'DISPATCH', evt: 'VOICE_SETTINGS_UPDATE', data: { ...d.voice } })); };
  d.close = () => new Promise((r) => { for (const s of d.sockets) s.destroy(); d.server.close(() => r()); });
  return d;
}

// discord.com's token endpoint: what it got (no secret kept by the test beyond checking it) and what it answers
function fakeToken(answer) {
  const calls = [];
  const fetch = async (url, opts) => {
    const params = Object.fromEntries(new URLSearchParams(opts.body));
    calls.push({ url, params, headers: opts.headers });
    const r = typeof answer === 'function' ? answer(params, calls.length) : answer;
    if (r instanceof Error) throw r;
    return { ok: r.status === 200, status: r.status, json: async () => r.body };
  };
  return { fetch, calls };
}
const tokenBody = (access, refresh = 'refresh-1', expires = 604800) => ({ status: 200, body: { access_token: access, refresh_token: refresh, expires_in: expires, token_type: 'Bearer', scope: SCOPES.join(' ') } });

async function setup({ token, discord: dOpts, store: preset, now, retryMs = 60 } = {}) {
  const d = fakeDiscord(dOpts);
  await d.listen();
  const file = tmpFile();
  const store = createDiscordStore({ file, secrets });
  if (preset) await preset(store);
  const log = memoryLog();
  const tk = fakeToken(token || tokenBody('access-1'));
  const discord = createDiscord({ store, paths: [path.join(path.dirname(file), 'missing-ipc'), d.name], fetch: tk.fetch, log, retryMs, replyMs: 300, authorizeMs: 1000, ...(now ? { now } : {}) });
  const statuses = [];
  discord.onChange(() => { const st = discord.info().status; if (statuses[statuses.length - 1] !== st) statuses.push(st); });
  return {
    d, file, store, log, tk, discord, statuses,
    async done() { discord.close(); await d.close(); fs.rmSync(path.dirname(file), { recursive: true, force: true }); },
  };
}

/* ---------- frames, pipes, store, tokens ---------- */

test('Discord listens on discord-ipc-0…9: a named pipe on Windows; on Linux the runtime folder, Flatpak\'s and Snap\'s', () => {
  const win = pipePaths({ platform: 'win32', env: {} });
  assert.equal(win.length, 10);
  assert.equal(win[0], '\\\\.\\pipe\\discord-ipc-0');
  assert.equal(win[9], '\\\\.\\pipe\\discord-ipc-9');
  const linux = pipePaths({ platform: 'linux', env: { XDG_RUNTIME_DIR: '/run/user/1000' } });
  assert.deepEqual(linux.slice(0, 3), ['/run/user/1000/discord-ipc-0', '/run/user/1000/app/com.discordapp.Discord/discord-ipc-0', '/run/user/1000/snap.discord/discord-ipc-0']);
  assert.equal(linux.length, 30);
  assert.equal(pipePaths({ platform: 'linux', env: {} })[0], '/tmp/discord-ipc-0');
});

test('frames: op and length (little-endian) then JSON, read across chunks; an oversized or broken frame ends the stream', () => {
  const got = [];
  const dec = createDecoder((op, data) => got.push([op, data]));
  const a = encode(OP.FRAME, { cmd: 'X', nonce: 'n1' });
  const b = encode(OP.CLOSE, { code: 1000 });
  assert.equal(a.readInt32LE(0), 1);
  assert.equal(a.readInt32LE(4), a.length - 8);
  const both = Buffer.concat([a, b]);
  for (let i = 0; i < both.length; i += 3) assert.equal(dec.push(both.subarray(i, i + 3)), true);
  assert.deepEqual(got, [[1, { cmd: 'X', nonce: 'n1' }], [2, { code: 1000 }]]);
  const big = Buffer.alloc(8);
  big.writeInt32LE(1, 0);
  big.writeInt32LE(2 * 1024 * 1024, 4);
  const broken = createDecoder(() => {});
  assert.equal(broken.push(big), false);
  assert.equal(broken.push(a), false, 'nothing more after that');
  const bad = Buffer.concat([Buffer.from([1, 0, 0, 0, 3, 0, 0, 0]), Buffer.from('{x}')]);
  assert.equal(createDecoder(() => {}).push(bad), false);
});

test('the store keeps the id plain and the secret and tokens encrypted; info never has them; forget removes the file', async () => {
  const file = tmpFile();
  const store = createDiscordStore({ file, secrets });
  assert.deepEqual(store.info(), { setUp: false, clientId: null });
  assert.equal(await store.app(), null);
  await store.setApp(CLIENT, SECRET);
  await store.setTokens({ access: 'access-1', refresh: 'refresh-1', expires: 123 });
  const raw = fs.readFileSync(file, 'utf8');
  for (const plain of [SECRET, 'access-1', 'refresh-1']) assert.ok(!raw.includes(plain), plain + ' is not on disk as is');
  assert.deepEqual(store.info(), { setUp: true, clientId: CLIENT });
  assert.deepEqual(await store.app(), { clientId: CLIENT, secret: SECRET });
  assert.deepEqual(await store.tokens(), { access: 'access-1', refresh: 'refresh-1', expires: 123 });
  await store.setApp(CLIENT, 'another-secret');
  assert.equal(await store.tokens(), null, 'a new application starts without tokens');
  await store.setTokens({ access: 'a', refresh: null, expires: 1 });
  store.dropTokens();
  assert.equal(await store.tokens(), null);
  // A secret that can't be decrypted (a profile from another PC) is like none
  fs.writeFileSync(file, JSON.stringify({ clientId: CLIENT, secret: 'safe:unreadable' }));
  assert.equal(await store.app(), null);
  store.forget();
  assert.equal(fs.existsSync(file), false);
  store.forget();
  fs.rmSync(path.dirname(file), { recursive: true, force: true });
});

test('discord.com\'s answers: tokens with their end, a refused secret, a refused code, no network', async () => {
  const now = () => 1000;
  const ok = await requestToken({ grant_type: 'authorization_code' }, { fetch: fakeToken(tokenBody('A', 'R', 60)).fetch, now });
  assert.deepEqual(ok, { ok: true, tokens: { access: 'A', refresh: 'R', expires: 61000 } });
  const t = fakeToken({ status: 401, body: { error: 'invalid_client' } });
  assert.deepEqual(await requestToken({ client_id: CLIENT }, { fetch: t.fetch }), { ok: false, reason: 'bad-secret', status: 401, error: 'invalid_client' });
  assert.equal(t.calls[0].url, TOKEN_URL);
  assert.equal(t.calls[0].headers['User-Agent'], 'LibreShard', 'a generic User-Agent');
  assert.equal((await requestToken({}, { fetch: fakeToken({ status: 400, body: { error: 'invalid_grant' } }).fetch })).reason, 'denied');
  assert.equal((await requestToken({}, { fetch: fakeToken({ status: 400, body: { error: 'invalid_request' } }).fetch })).reason, 'failed');
  assert.equal((await requestToken({}, { fetch: fakeToken({ status: 502, body: null }).fetch })).reason, 'network');
  assert.equal((await requestToken({}, { fetch: fakeToken(new Error('offline')).fetch })).reason, 'network');
});

/* ---------- the connection ---------- */

test('without an application it never connects; with one and Discord closed it tries again later, not at once', async () => {
  const file = tmpFile();
  const store = createDiscordStore({ file, secrets });
  let tries = 0;
  const connect = (p) => { tries++; return net.connect(p); };
  const missing = path.join(path.dirname(file), 'no-discord');
  const discord = createDiscord({ store, paths: [missing], connect, retryMs: 80, replyMs: 200 });
  await discord.start();
  assert.equal(discord.info().status, 'not-set-up');
  assert.equal(tries, 0);
  assert.deepEqual(await discord.toggle('mute'), { ok: false, reason: 'not-set-up' });
  assert.deepEqual(await discord.authorize(), { ok: false, reason: 'not-set-up' });
  assert.deepEqual(await discord.setApp('abc', SECRET), { ok: false, reason: 'invalid' });
  assert.deepEqual(await discord.setApp(CLIENT, 'short'), { ok: false, reason: 'invalid' });
  assert.deepEqual(await discord.setApp(CLIENT, 'has space in it'), { ok: false, reason: 'invalid' });
  assert.deepEqual(await discord.setApp(' ' + CLIENT + ' ', SECRET + '\n'), { ok: true }, 'pasted with spaces around');
  await waitFor(() => discord.info().status === 'not-running');
  assert.equal(tries, 1);
  assert.deepEqual(discord.info(), { setUp: true, clientId: CLIENT, status: 'not-running', authorizing: false });
  assert.deepEqual(await discord.toggle('mute'), { ok: false, reason: 'not-running' });
  await sleep(40);
  assert.equal(tries, 1, 'not again before the wait');
  await waitFor(() => tries === 2);
  discord.close();
  fs.rmSync(path.dirname(file), { recursive: true, force: true });
});

test('authorizing: Discord asks the user, the code becomes tokens with the secret, then the voice follows', async () => {
  const t = await setup({ store: (s) => s.setApp(CLIENT, SECRET) });
  try {
    t.d.tokens.add('access-1');
    await t.discord.start();
    assert.equal(t.discord.info().status, 'unauthorized', 'no token yet');
    assert.deepEqual(t.d.handshakes, [{ v: 1, client_id: CLIENT }]);
    const pending = t.discord.authorize();
    await waitFor(() => t.d.approve);
    assert.equal(t.discord.info().authorizing, true);
    const auth = t.d.received.find((m) => m.cmd === 'AUTHORIZE');
    assert.deepEqual(auth.args, { client_id: CLIENT, scopes: ['rpc', 'rpc.voice.read', 'rpc.voice.write'] });
    t.d.approve(true);
    assert.deepEqual(await pending, { ok: true });
    assert.deepEqual(t.tk.calls[0].params, { client_id: CLIENT, client_secret: SECRET, grant_type: 'authorization_code', code: 'auth-code-1' });
    assert.equal(t.discord.info().status, 'ready');
    assert.equal(t.discord.info().authorizing, false);
    assert.deepEqual(t.discord.voice(), { mute: false, deaf: false });
    assert.deepEqual(t.d.received.map((m) => m.cmd), ['AUTHORIZE', 'AUTHENTICATE', 'GET_VOICE_SETTINGS', 'SUBSCRIBE']);
    assert.equal(t.d.received[3].evt, 'VOICE_SETTINGS_UPDATE');
    assert.deepEqual(await t.store.tokens(), { access: 'access-1', refresh: 'refresh-1', expires: (await t.store.tokens()).expires });
    assert.deepEqual(t.statuses.slice(-2), ['unauthorized', 'ready']);
    // Nothing about the user, the secret, the code or a token reaches the log
    for (const s of ['private-user-name', '987654321', SECRET, 'auth-code-1', 'access-1', 'refresh-1', CLIENT]) assert.ok(!t.log.text().includes(s), s);
  } finally { await t.done(); }
});

test('a refused prompt, a refused secret, and an application that wants its redirect', async () => {
  const t = await setup({
    store: (s) => s.setApp(CLIENT, SECRET),
    token: (params, n) => (n === 1 ? { status: 401, body: { error: 'invalid_client' } }
      : !params.redirect_uri ? { status: 400, body: { error: 'invalid_request' } } : tokenBody('access-2')),
  });
  try {
    t.d.tokens.add('access-2');
    await t.discord.start();
    let p = t.discord.authorize();
    await waitFor(() => t.d.approve);
    assert.deepEqual(await t.discord.authorize(), { ok: false, reason: 'busy' });
    t.d.approve(false);
    assert.deepEqual(await p, { ok: false, reason: 'denied' });
    p = t.discord.authorize();
    await waitFor(() => t.d.approve);
    t.d.approve(true);
    assert.deepEqual(await p, { ok: false, reason: 'bad-secret' });
    assert.equal(t.discord.info().status, 'unauthorized');
    p = t.discord.authorize();
    await waitFor(() => t.d.approve);
    t.d.approve(true);
    assert.deepEqual(await p, { ok: true });
    assert.equal(t.tk.calls.length, 3);
    assert.equal(t.tk.calls[2].params.redirect_uri, REDIRECT_URI, 'tried again with the redirect');
  } finally { await t.done(); }
});

test('an unanswered prompt times out without changing anything', async () => {
  const t = await setup({ store: (s) => s.setApp(CLIENT, SECRET) });
  try {
    await t.discord.start();
    assert.deepEqual(await t.discord.authorize(), { ok: false, reason: 'timeout' });
    assert.equal(t.tk.calls.length, 0);
    assert.equal(t.discord.info().status, 'unauthorized');
  } finally { await t.done(); }
});

test('mute flips muted; while deafened it undeafens too; deafen flips deafened; Discord\'s notices follow', async () => {
  const t = await setup({ store: async (s) => { await s.setApp(CLIENT, SECRET); await s.setTokens({ access: 'access-1', refresh: 'refresh-1', expires: Date.now() + 7 * 864e5 }); } });
  try {
    t.d.tokens.add('access-1');
    await t.discord.start();
    assert.equal(t.discord.info().status, 'ready');
    assert.equal(t.tk.calls.length, 0, 'a token that lasts more than a day isn\'t renewed');
    const sets = () => t.d.received.filter((m) => m.cmd === 'SET_VOICE_SETTINGS').map((m) => m.args);
    assert.deepEqual(await t.discord.toggle('mute'), { ok: true });
    assert.deepEqual(t.discord.voice(), { mute: true, deaf: false });
    assert.deepEqual(await t.discord.toggle('deaf'), { ok: true });
    assert.deepEqual(await t.discord.toggle('mute'), { ok: true });
    assert.deepEqual(sets(), [{ mute: true }, { deaf: true }, { mute: false, deaf: false }]);
    assert.deepEqual(t.discord.voice(), { mute: false, deaf: false });
    // Deafened in Discord itself: Discord reports mute false, and the notice arrives
    let changes = 0;
    t.discord.onChange(() => changes++);
    t.d.voice = { mute: false, deaf: true };
    t.d.notify();
    await waitFor(() => t.discord.voice().deaf);
    assert.equal(changes, 1);
    t.d.notify();
    await sleep(30);
    assert.equal(changes, 1, 'the same voice again changes nothing');
    assert.deepEqual(stateOf({ binding: { builtin: 'discord-mute' } }, null, t.discord.voice()), { on: true });
    assert.deepEqual(stateOf({ binding: { builtin: 'discord-deafen' } }, null, t.discord.voice()), { on: true });
  } finally { await t.done(); }
});

test('a token that ends within a day is renewed first; one Discord refuses is renewed and tried again; a refused renewal asks to authorize again', async () => {
  const now = Date.now();
  const soon = await setup({
    store: async (s) => { await s.setApp(CLIENT, SECRET); await s.setTokens({ access: 'old', refresh: 'refresh-1', expires: now + 3600e3 }); },
    token: tokenBody('new', 'refresh-2'),
  });
  try {
    soon.d.tokens.add('new');
    await soon.discord.start();
    assert.equal(soon.discord.info().status, 'ready');
    assert.deepEqual(soon.tk.calls[0].params, { client_id: CLIENT, client_secret: SECRET, grant_type: 'refresh_token', refresh_token: 'refresh-1' });
    const saved = await soon.store.tokens();
    assert.equal(saved.access, 'new');
    assert.equal(saved.refresh, 'refresh-2');
    assert.ok(!soon.log.text().includes('refresh-2'));
  } finally { await soon.done(); }

  const refused = await setup({
    store: async (s) => { await s.setApp(CLIENT, SECRET); await s.setTokens({ access: 'revoked', refresh: 'refresh-1', expires: now + 5 * 864e5 }); },
    token: tokenBody('fresh', null),
  });
  try {
    refused.d.tokens.add('fresh');
    await refused.discord.start();
    assert.equal(refused.discord.info().status, 'ready');
    assert.deepEqual(refused.d.received.filter((m) => m.cmd === 'AUTHENTICATE').map((m) => m.args.access_token), ['revoked', 'fresh']);
    assert.equal((await refused.store.tokens()).refresh, 'refresh-1', 'the refresh token stays when no new one comes');
  } finally { await refused.done(); }

  const gone = await setup({
    store: async (s) => { await s.setApp(CLIENT, SECRET); await s.setTokens({ access: 'revoked', refresh: 'refresh-1', expires: now + 5 * 864e5 }); },
    token: { status: 400, body: { error: 'invalid_grant' } },
  });
  try {
    await gone.discord.start();
    assert.equal(gone.discord.info().status, 'unauthorized');
    assert.equal(await gone.store.tokens(), null, 'forgotten: the user authorizes again');
    assert.deepEqual(await gone.discord.toggle('deaf'), { ok: false, reason: 'unauthorized' });
  } finally { await gone.done(); }
});

test('renewing without network keeps the tokens: a token still valid is used, an ended one waits for the next try', async () => {
  const now = Date.now();
  const t = await setup({
    store: async (s) => { await s.setApp(CLIENT, SECRET); await s.setTokens({ access: 'access-1', refresh: 'refresh-1', expires: now + 3600e3 }); },
    token: new Error('offline'),
  });
  try {
    t.d.tokens.add('access-1');
    await t.discord.start();
    assert.equal(t.discord.info().status, 'ready');
    assert.equal((await t.store.tokens()).access, 'access-1');
  } finally { await t.done(); }
  const ended = await setup({
    store: async (s) => { await s.setApp(CLIENT, SECRET); await s.setTokens({ access: 'access-1', refresh: 'refresh-1', expires: now - 1000 }); },
    token: new Error('offline'),
    retryMs: 5000,
  });
  try {
    await ended.discord.start();
    assert.equal(ended.discord.info().status, 'failed');
    assert.ok(await ended.store.tokens(), 'kept');
    await waitFor(() => ended.d.sockets.size === 0);
  } finally { await ended.done(); }
});

test('when Discord closes the buttons read unknown, and it connects again after the wait', async () => {
  const t = await setup({ store: async (s) => { await s.setApp(CLIENT, SECRET); await s.setTokens({ access: 'access-1', refresh: 'r', expires: Date.now() + 7 * 864e5 }); }, retryMs: 100 });
  try {
    t.d.tokens.add('access-1');
    await t.discord.start();
    assert.equal(t.discord.info().status, 'ready');
    for (const s of t.d.sockets) s.destroy();
    await waitFor(() => t.discord.info().status === 'not-running');
    assert.equal(t.discord.voice(), null);
    assert.deepEqual(stateOf({ binding: { builtin: 'discord-mute' } }, null, t.discord.voice()), { on: null });
    assert.equal(t.d.handshakes.length, 1, 'not at once');
    await waitFor(() => t.discord.info().status === 'ready');
    assert.equal(t.d.handshakes.length, 2);
  } finally { await t.done(); }
});

test('a Discord that takes the connection but never says READY is left alone until the wait is over', async () => {
  const t = await setup({ store: (s) => s.setApp(CLIENT, SECRET), discord: { ready: false }, retryMs: 400 });
  try {
    await t.discord.start();
    assert.equal(t.discord.info().status, 'not-running');
    assert.ok(t.log.lines.some((l) => l.event === 'discord-no-ready'));
    await waitFor(() => t.d.sockets.size === 0);
    await sleep(150);
    assert.equal(t.d.handshakes.length, 1);
    t.d.ready = true;
    await waitFor(() => t.discord.info().status === 'unauthorized', 3000);
    assert.equal(t.d.handshakes.length, 2);
  } finally { await t.done(); }
});

test('a new application connects again with its id; forgetting closes the connection and the file', async () => {
  const t = await setup({ store: (s) => s.setApp(CLIENT, SECRET) });
  try {
    await t.discord.start();
    assert.equal(t.discord.info().status, 'unauthorized');
    await t.discord.setApp('9999999999999999999', 'other-secret-1');
    await waitFor(() => t.d.handshakes.length === 2 && t.discord.info().status === 'unauthorized');
    assert.equal(t.d.handshakes[1].client_id, '9999999999999999999');
    t.discord.forget();
    assert.equal(t.discord.info().status, 'not-set-up');
    assert.equal(fs.existsSync(t.file), false);
    await waitFor(() => t.d.sockets.size === 0);
  } finally { await t.done(); }
});

test('a connection still opening when the application changes ends without a second one taking its place', async () => {
  const d = fakeDiscord();
  await d.listen();
  const file = tmpFile();
  const store = createDiscordStore({ file, secrets });
  await store.setApp(CLIENT, SECRET);
  // The first connection opens late, the second later still
  const delays = [60, 150];
  let calls = 0;
  const connect = (p) => {
    const s = new net.Socket();
    setTimeout(() => s.connect(p), delays[calls++] || 0);
    return s;
  };
  const discord = createDiscord({ store, paths: [d.name], connect, retryMs: 5000, replyMs: 500 });
  try {
    discord.start();
    await sleep(10);
    await discord.setApp('9999999999999999999', 'other-secret-1');
    await sleep(90); // the first one ended; the second is still opening
    discord.start();
    await waitFor(() => discord.info().status === 'unauthorized');
    await sleep(50);
    assert.equal(calls, 2, 'no third connection');
    assert.deepEqual(d.handshakes.map((h) => h.client_id), ['9999999999999999999']);
  } finally {
    discord.close();
    await d.close();
    fs.rmSync(path.dirname(file), { recursive: true, force: true });
  }
});

/* ---------- targets and states ---------- */

test('Discord\'s targets are triggers that name nothing, may be a manifest\'s default, and have a state', () => {
  for (const b of ['discord-mute', 'discord-deafen']) {
    assert.deepEqual(cleanBuiltin({ builtin: b }), { builtin: b });
    assert.equal(cleanBuiltin({ builtin: b, app: { exe: 'Discord.exe' } }), null);
    assert.ok(STATEFUL_BUILTINS.includes(b));
    assert.equal(fitsKind('keys', { builtin: b }), true);
    assert.equal(fitsKind('value', { builtin: b }), false);
  }
  const { errors, actions } = validateActions([
    { id: 'mute', label: 'Mute', default: { builtin: 'discord-mute' } },
    { id: 'deafen', label: 'Deafen', default: { builtin: 'discord-deafen' } },
  ]);
  assert.deepEqual(errors, []);
  assert.deepEqual(actions.map((a) => a.default), [{ builtin: 'discord-mute' }, { builtin: 'discord-deafen' }]);
});

test('action states hear Discord\'s changes at once, without polling, and only while watched', async () => {
  let voice = null;
  const subs = new Set();
  const discord = { voice: () => voice, onChange: (cb) => { subs.add(cb); return () => subs.delete(cb); } };
  const states = createActionStates({ audio: null, discord });
  const actions = [{ id: 'm', binding: { builtin: 'discord-mute' } }, { id: 'd', binding: { builtin: 'discord-deafen' } }];
  let heard = 0;
  const stop = states.watch(() => heard++);
  await waitFor(() => heard === 1);
  assert.deepEqual(states.of(actions), { m: { on: null }, d: { on: null } });
  voice = { mute: true, deaf: false };
  for (const cb of subs) cb();
  assert.equal(heard, 2);
  assert.deepEqual(states.of(actions), { m: { on: true }, d: { on: false } });
  for (const cb of subs) cb();
  assert.equal(heard, 2, 'the same voice isn\'t a change');
  stop();
  voice = { mute: false, deaf: true };
  for (const cb of subs) cb();
  assert.equal(heard, 2, 'nobody watching');
  states.close();
  assert.equal(subs.size, 0);
});
