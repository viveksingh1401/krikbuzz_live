/**
 * The required API contract, exercised over real HTTP against an in-process server.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.js';

let s;
before(async () => {
  s = await startTestServer();
});
after(async () => s.close());

test('GET /api/health -> { status: "ok" }', async () => {
  const r = await s.api('GET', '/api/health');
  assert.equal(r.status, 200);
  assert.deepEqual(r.data, { status: 'ok' });
});

test('signup and login return { token, user }; bad input is rejected', async () => {
  const email = `contract-${Date.now()}@test.dev`;
  const up = await s.api('POST', '/api/auth/signup', { email, password: 'password123', name: 'Contract Fan' });
  assert.equal(up.status, 201);
  assert.equal(typeof up.data.token, 'string');
  assert.equal(up.data.user.email, email);
  assert.equal(up.data.user.role, 'fan');
  assert.equal(up.data.user.password_hash, undefined, 'never leak the hash');

  const login = await s.api('POST', '/api/auth/login', { email, password: 'password123' });
  assert.equal(login.status, 200);
  assert.ok(login.data.token);
  assert.equal(login.data.user.id, up.data.user.id);

  assert.equal((await s.api('POST', '/api/auth/signup', { email, password: 'password123', name: 'Again' })).status, 409);
  assert.equal((await s.api('POST', '/api/auth/login', { email, password: 'wrong-password' })).status, 401);
  assert.equal((await s.api('POST', '/api/auth/login', { email: 'nobody@test.dev', password: 'whatever1' })).status, 401);
  assert.equal((await s.api('POST', '/api/auth/signup', { email: 'not-an-email', password: 'password123', name: 'x' })).status, 400);
  assert.equal((await s.api('POST', '/api/auth/signup', { email: 'short@test.dev', password: '123', name: 'x' })).status, 400);
});

test('roles cannot be self-assigned at signup', async () => {
  const r = await s.api('POST', '/api/auth/signup', { email: `sneaky-${Date.now()}@test.dev`, password: 'password123', name: 'Sneaky', role: 'admin' });
  assert.equal(r.status, 201);
  assert.equal(r.data.user.role, 'fan');
  assert.equal((await s.api('POST', '/api/matches/demo/simulate', {}, r.data.token)).status, 403);
});

test('bearer token auth: missing or forged tokens are rejected', async () => {
  assert.equal((await s.api('GET', '/api/auth/me')).status, 401);
  assert.equal((await s.api('GET', '/api/auth/me', undefined, 'garbage.token.value')).status, 401);
  const fan = await s.signup();
  const me = await s.api('GET', '/api/auth/me', undefined, fan.token);
  assert.equal(me.status, 200);
  assert.equal(me.data.user.id, fan.user.id);
});

test('POST /api/matches/:id/simulate is admin only', async () => {
  const fan = await s.signup();
  assert.equal((await s.api('POST', '/api/matches/demo/simulate')).status, 401);
  assert.equal((await s.api('POST', '/api/matches/demo/simulate', {}, fan.token)).status, 403);
  const admin = await s.admin();
  assert.equal(admin.user.role, 'admin');
  const r = await s.api('POST', '/api/matches/demo/simulate', {}, admin.token);
  assert.equal(r.status, 200);
  assert.equal(r.data.balls.length, 1);
  assert.equal(r.data.balls[0].type, 'ball');
});

test('GET /api/matches lists the always-live demo match', async () => {
  const r = await s.api('GET', '/api/matches');
  assert.equal(r.status, 200);
  const demo = r.data.matches.find((m) => m.id === 'demo');
  assert.ok(demo);
  assert.equal(demo.status, 'live');
});

test('GET /api/matches/:id/balls?since=<seq> returns every ball after seq, in order', async () => {
  const admin = await s.admin();
  await s.api('POST', '/api/matches/demo/simulate', { count: 15 }, admin.token);
  const all = (await s.api('GET', '/api/matches/demo/balls?since=0')).data.balls;
  assert.ok(all.length >= 16);
  all.forEach((b, i) => {
    assert.equal(b.type, 'ball');
    assert.equal(Number.isInteger(b.seq), true);
    if (i) assert.equal(b.seq, all[i - 1].seq + 1, 'contiguous, increasing seq');
  });
  const mid = all[5].seq;
  const after = (await s.api('GET', `/api/matches/demo/balls?since=${mid}`)).data.balls;
  assert.deepEqual(after.map((b) => b.seq), all.filter((b) => b.seq > mid).map((b) => b.seq));
  assert.equal((await s.api('GET', '/api/matches/demo/balls?since=-1')).status, 400);
  assert.equal((await s.api('GET', '/api/matches/nope/balls?since=0')).status, 404);
});

test('scoreboard: overs count legal balls only, run rate matches', async () => {
  const r = await s.api('GET', '/api/matches/demo');
  const cur = r.data.match.scorecard.current;
  const balls = (await s.api('GET', `/api/matches/demo/balls?since=${r.data.match.cycleStartSeq - 1}`)).data.balls;
  const current = balls.filter((b) => b.innings === balls[balls.length - 1].innings);
  const legal = current.filter((b) => b.legal).length;
  const runs = current.reduce((t, b) => t + b.totalRuns, 0);
  assert.equal(cur.legalBalls, legal);
  assert.equal(cur.overs, `${Math.floor(legal / 6)}.${legal % 6}`);
  assert.equal(cur.runs, runs);
  assert.equal(cur.runRate, legal ? Math.round((runs * 6 * 100) / legal) / 100 : 0);
});

test('predictions: validation, one per over, locked once the over starts', async () => {
  const fan = await s.signup();
  const open = (await s.api('GET', '/api/matches/demo/predictions/open')).data;
  assert.ok(open.next);
  assert.equal((await s.api('POST', '/api/matches/demo/predictions', { ...open.next, bucket: '6-10' })).status, 401);
  assert.equal((await s.api('POST', '/api/matches/demo/predictions', { ...open.next, bucket: '7-9' }, fan.token)).status, 400);
  const ok = await s.api('POST', '/api/matches/demo/predictions', { ...open.next, bucket: '6-10' }, fan.token);
  assert.equal(ok.status, 201);
  assert.equal(ok.data.prediction.bucket, '6-10');
  const dup = await s.api('POST', '/api/matches/demo/predictions', { ...open.next, bucket: '11+' }, fan.token);
  assert.equal(dup.status, 409);
  assert.equal(dup.data.error, 'already_predicted');
  const locked = await s.api('POST', '/api/matches/demo/predictions', { innings: open.current.innings, over: open.current.over, bucket: '0-5' }, fan.token);
  assert.equal(locked.status, 409);
  assert.equal(locked.data.error, 'prediction_locked');
});

test('GET /api/matches/:id/leaderboard', async () => {
  const r = await s.api('GET', '/api/matches/demo/leaderboard');
  assert.equal(r.status, 200);
  assert.ok(Array.isArray(r.data.leaderboard));
});

test('POST /api/matches/:id/chat: auth, validation, moderation (422) and rate limit (429)', async () => {
  const fan = await s.signup();
  assert.equal((await s.api('POST', '/api/matches/demo/chat', { text: 'hi' })).status, 401);
  assert.equal((await s.api('POST', '/api/matches/demo/chat', { text: '   ' }, fan.token)).status, 400);
  const abuse = await s.api('POST', '/api/matches/demo/chat', { text: 'you are a stupid idiot' }, fan.token);
  assert.equal(abuse.status, 422);
  assert.equal(abuse.data.error, 'message_blocked');
  // A blocked message does not use up the allowance: 5 clean messages still go through.
  const statuses = [];
  for (let i = 0; i < 6; i++) statuses.push((await s.api('POST', '/api/matches/demo/chat', { text: `Great over ${i}` }, fan.token)).status);
  assert.deepEqual(statuses, [201, 201, 201, 201, 201, 429]);
  const listed = (await s.api('GET', '/api/matches/demo/chat')).data.messages;
  assert.ok(listed.some((m) => m.text === 'Great over 0'));
  assert.ok(!listed.some((m) => m.text.includes('idiot')), 'blocked messages are never shown');
});

test('POST /api/matches/:id/ask -> { answer }', async () => {
  const r = await s.api('POST', '/api/matches/demo/ask', { question: 'who is the top scorer?' });
  assert.equal(r.status, 200);
  assert.equal(typeof r.data.answer, 'string');
  assert.ok(r.data.answer.length > 5);
  assert.equal((await s.api('POST', '/api/matches/demo/ask', {})).status, 400);
});

test('unknown routes and matches 404, malformed JSON 400', async () => {
  assert.equal((await s.api('GET', '/api/nope')).status, 404);
  assert.equal((await s.api('GET', '/api/matches/does-not-exist')).status, 404);
  const res = await fetch(`${s.url}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{bad' });
  assert.equal(res.status, 400);
});
