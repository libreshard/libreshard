// Telling this PC from another LibreShard answering at the same address: the tablet sends the id of
// the PC it paired with, and an unknown token from a tablet of another PC closes with 4009 (keep the
// token) instead of 4001 (forget it)
const test = require('node:test');
const assert = require('node:assert/strict');
const { start, connect, closeClients } = require('./helpers');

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

const PC = 'a'.repeat(32);
const OTHER = 'b'.repeat(32);

// Signs in with a token (and the PC id the tablet remembers) and returns the first answer or close code
async function signIn(s, token, pc) {
  const c = connect(s.port);
  await c.opened;
  c.send({ type: 'auth', token, ...(pc === undefined ? {} : { pc }) });
  return Promise.race([c.next(), c.closed]);
}

test('ok carries this PC\'s id, so the tablet can remember it', () => withServer({ pcId: PC }, async (s) => {
  const ok = await signIn(s, s.token);
  assert.equal(ok.type, 'ok');
  assert.equal(ok.pc, PC);
}));

test('a paired token still signs in when the tablet remembers another id (this PC\'s config was reset)', () => withServer({ pcId: PC }, async (s) => {
  const ok = await signIn(s, s.token, OTHER);
  assert.equal(ok.type, 'ok');
  assert.equal(ok.pc, PC, 'the tablet learns the new id');
}));

test('an unknown token from a tablet of another PC closes with 4009, not 4001', () => withServer({ pcId: PC }, async (s) => {
  assert.equal(await signIn(s, 'not-a-real-token', OTHER), 4009);
}));

test('an unknown token from a tablet of this PC still closes with 4001 (it was unpaired)', () => withServer({ pcId: PC }, async (s) => {
  assert.equal(await signIn(s, 'not-a-real-token', PC), 4001);
}));

test('without a remembered id (paired before 0.6.2), an unknown token closes with 4001', () => withServer({ pcId: PC }, async (s) => {
  assert.equal(await signIn(s, 'not-a-real-token'), 4001);
  assert.equal(await signIn(s, 'not-a-real-token', ''), 4001);
  assert.equal(await signIn(s, 'not-a-real-token', 42), 4001);
}));

test('a server without an id never answers 4009', () => withServer({}, async (s) => {
  assert.equal(await signIn(s, 'not-a-real-token', OTHER), 4001);
  const ok = await signIn(s, s.token);
  assert.equal(ok.pc, null);
}));
