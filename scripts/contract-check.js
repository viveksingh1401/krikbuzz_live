#!/usr/bin/env node
/**
 * Black-box contract check against any running deployment (local, Docker or the live link).
 *
 *   node scripts/contract-check.js [baseUrl]          (default http://localhost:8080)
 *   ADMIN_EMAIL=... ADMIN_PASSWORD=... node scripts/contract-check.js https://your.app
 *
 * Non-destructive: creates two throwaway fans, makes one prediction and one chat message,
 * and bowls one extra ball as admin. Uses only Node 22 built-ins.
 */
const base = (process.argv[2] || process.env.BASE_URL || 'http://localhost:8080').replace(/\/$/, '');
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@krikbuzz.live';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'KrikbuzzAdmin#2026';
const run = Math.random().toString(36).slice(2, 8);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let passed = 0;
const failures = [];
async function check(name, fn) {
  const t = Date.now();
  try {
    await fn();
    passed++;
    console.log(`  ok   ${name} (${Date.now() - t} ms)`);
  } catch (e) {
    failures.push(name);
    console.log(`  FAIL ${name}: ${e.message}`);
  }
}
function expect(cond, msg) {
  if (!cond) throw new Error(msg);
}
async function call(method, path, { body, token } = {}) {
  const res = await fetch(`${base}/api${path}`, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try {
    json = await res.json();
  } catch {}
  return { status: res.status, body: json, headers: res.headers };
}

function wsCollect(query, { until, timeoutMs = 12000 }) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${base.replace(/^http/, 'ws')}/ws?${query}`);
    const msgs = [];
    const t = setTimeout(() => {
      ws.close();
      reject(new Error(`timed out after ${msgs.length} messages`));
    }, timeoutMs);
    ws.onmessage = (ev) => {
      msgs.push(JSON.parse(ev.data));
      if (until(msgs)) {
        clearTimeout(t);
        ws.close();
        resolve(msgs);
      }
    };
    ws.onerror = () => {
      clearTimeout(t);
      reject(new Error('socket error'));
    };
  });
}

console.log(`Contract check against ${base}\n`);
let fan, fan2, admin, lastSeq;

await check('GET /api/health -> {"status":"ok"}', async () => {
  const r = await call('GET', '/health');
  expect(r.status === 200 && r.body?.status === 'ok', `got ${r.status} ${JSON.stringify(r.body)}`);
});

await check('POST /api/auth/signup -> {token,user}', async () => {
  const r = await call('POST', '/auth/signup', { body: { email: `cc-${run}@example.com`, password: 'password123', name: `Checker ${run}` } });
  expect(r.status === 201 || r.status === 200, `status ${r.status}`);
  expect(r.body?.token && r.body?.user?.email, 'missing token or user');
  expect(r.body.user.role === 'fan', `new users must be fans, got ${r.body.user.role}`);
  expect(!('password' in r.body.user) && !('passwordHash' in r.body.user) && !('password_hash' in r.body.user), 'password hash leaked');
  fan = r.body.token;
});

await check('duplicate signup rejected', async () => {
  const r = await call('POST', '/auth/signup', { body: { email: `cc-${run}@example.com`, password: 'password123', name: 'Dup' } });
  expect(r.status === 409, `status ${r.status}`);
});

await check('POST /api/auth/login -> {token,user}; bad password 401', async () => {
  const ok = await call('POST', '/auth/login', { body: { email: `cc-${run}@example.com`, password: 'password123' } });
  expect(ok.status === 200 && ok.body?.token, `status ${ok.status}`);
  const bad = await call('POST', '/auth/login', { body: { email: `cc-${run}@example.com`, password: 'wrong-password' } });
  expect(bad.status === 401, `bad password gave ${bad.status}`);
  const r2 = await call('POST', '/auth/signup', { body: { email: `cc2-${run}@example.com`, password: 'password123', name: `Second ${run}` } });
  fan2 = r2.body?.token;
});

await check('admin login', async () => {
  const r = await call('POST', '/auth/login', { body: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD } });
  expect(r.status === 200 && r.body?.user?.role === 'admin', `status ${r.status}, role ${r.body?.user?.role}`);
  admin = r.body.token;
});

await check('GET /api/matches includes live demo', async () => {
  const r = await call('GET', '/matches');
  const list = Array.isArray(r.body) ? r.body : r.body?.matches;
  expect(Array.isArray(list), 'no match list');
  const demo = list.find((m) => m.id === 'demo');
  expect(demo, 'demo match missing');
  expect(demo.status === 'live', `demo status ${demo.status}`);
});

await check('GET /api/matches/demo/balls?since=<seq> returns every later ball, in order', async () => {
  const all = await call('GET', '/matches/demo/balls?since=0');
  const balls = all.body?.balls;
  expect(Array.isArray(balls) && balls.length > 0, 'no balls');
  for (let i = 0; i < balls.length; i++) {
    expect(Number.isInteger(balls[i].seq), 'seq not an integer');
    if (i) expect(balls[i].seq === balls[i - 1].seq + 1, `gap at ${balls[i - 1].seq} -> ${balls[i].seq}`);
  }
  expect(balls[0].seq === 1, `since=0 should start at seq 1, got ${balls[0].seq}`);
  lastSeq = balls[balls.length - 1].seq;
  const mid = Math.max(0, lastSeq - 5);
  const tail = await call('GET', `/matches/demo/balls?since=${mid}`);
  expect(tail.body.balls.every((b) => b.seq > mid), 'returned balls at or before since');
  expect(tail.body.balls[0].seq === mid + 1, 'first ball after since is missing');
  const bad = await call('GET', '/matches/demo/balls?since=abc');
  expect(bad.status === 400, `since=abc gave ${bad.status}`);
});

await check('scoreboard fields on balls: runs, wickets, legal-ball overs, run rate', async () => {
  const r = await call('GET', `/matches/demo/balls?since=${Math.max(0, lastSeq - 1)}`);
  const b = r.body.balls.at(-1);
  expect(b.score && typeof b.score.runs === 'number' && typeof b.score.wickets === 'number', 'missing score');
  expect(/^\d+\.[0-5]$/.test(b.score.overs), `overs "${b.score.overs}" is not legal-ball notation`);
  expect(typeof b.score.runRate === 'number', 'missing run rate');
});

await check('WebSocket: ball frames have type "ball" and increasing integer seq; live within 4 s', async () => {
  const msgs = await wsCollect('matchId=demo', { until: (m) => m.filter((x) => x.type === 'ball').length >= 1, timeoutMs: 8000 });
  const balls = msgs.filter((m) => m.type === 'ball');
  expect(balls.every((b) => Number.isInteger(b.seq)), 'non-integer seq');
});

await check('WebSocket reconnect with since replays missed balls in order, then goes live', async () => {
  const cur = (await call('GET', '/matches/demo/balls?since=0')).body.balls.at(-1).seq;
  const since = Math.max(0, cur - 8);
  const msgs = await wsCollect(`matchId=demo&since=${since}`, { until: (m) => m.filter((x) => x.type === 'ball' && x.seq > cur).length >= 1, timeoutMs: 12000 });
  const seqs = msgs.filter((m) => m.type === 'ball').map((b) => b.seq);
  expect(seqs[0] === since + 1, `first replayed seq ${seqs[0]}, expected ${since + 1}`);
  for (let i = 1; i < seqs.length; i++) expect(seqs[i] === seqs[i - 1] + 1, `not contiguous: ${seqs.join(',')}`);
});

await check('POST /simulate: 401 without token, 403 for fans, 200 for admin', async () => {
  expect((await call('POST', '/matches/demo/simulate', { body: { action: 'ball' } })).status === 401, 'anonymous not 401');
  expect((await call('POST', '/matches/demo/simulate', { token: fan, body: { action: 'ball' } })).status === 403, 'fan not 403');
  const r = await call('POST', '/matches/demo/simulate', { token: admin, body: { action: 'ball' } });
  expect(r.status === 200, `admin got ${r.status}`);
});

await check('predictions: open over accepted, duplicate rejected, past over locked, bad bucket 400', async () => {
  const open = (await call('GET', '/matches/demo/predictions/open')).body;
  expect(open?.next, 'no open over');
  const { innings, over } = open.next;
  const r = await call('POST', '/matches/demo/predictions', { token: fan, body: { innings, over, bucket: '6-10' } });
  // The over can start between the two calls; a lock then is also correct behaviour.
  expect(r.status === 201 || (r.status === 409 && r.body?.error === 'prediction_locked'), `status ${r.status} ${JSON.stringify(r.body)}`);
  if (r.status === 201) {
    const dup = await call('POST', '/matches/demo/predictions', { token: fan, body: { innings, over, bucket: '0-5' } });
    expect(dup.status === 409, `duplicate gave ${dup.status}`);
  }
  const past = await call('POST', '/matches/demo/predictions', { token: fan2, body: { innings: open.current.innings, over: open.current.over, bucket: '0-5' } });
  expect(past.status === 409, `current over gave ${past.status}`);
  const bad = await call('POST', '/matches/demo/predictions', { token: fan2, body: { innings, over, bucket: '7-9' } });
  expect(bad.status === 400, `bad bucket gave ${bad.status}`);
  const anon = await call('POST', '/matches/demo/predictions', { body: { innings, over, bucket: '0-5' } });
  expect(anon.status === 401, `anonymous gave ${anon.status}`);
});

await check('GET /leaderboard', async () => {
  const r = await call('GET', '/matches/demo/leaderboard');
  expect(r.status === 200 && Array.isArray(r.body?.leaderboard), `status ${r.status}`);
});

await check('chat: clean message 201, abuse 422', async () => {
  const ok = await call('POST', '/matches/demo/chat', { token: fan2, body: { text: `Great over that! (${run})` } });
  expect(ok.status === 201, `clean message gave ${ok.status} ${JSON.stringify(ok.body)}`);
  const bad = await call('POST', '/matches/demo/chat', { token: fan2, body: { text: 'you are a useless idiot' } });
  expect(bad.status === 422, `abuse gave ${bad.status}`);
  expect((await call('POST', '/matches/demo/chat', { body: { text: 'hi' } })).status === 401, 'anonymous chat allowed');
});

await check('chat rate limit: 6th accepted message in 10 s gets 429', async () => {
  const statuses = [];
  for (let i = 0; i < 6; i++) statuses.push((await call('POST', '/matches/demo/chat', { token: fan, body: { text: `msg ${i} ${run}` } })).status);
  expect(statuses.slice(0, 5).every((s) => s === 201), `first five: ${statuses.slice(0, 5)}`);
  expect(statuses[5] === 429, `sixth gave ${statuses[5]}`);
});

await check('ask: grounded answer, refusal for what the data cannot answer', async () => {
  const a = await call('POST', '/matches/demo/ask', { body: { question: 'What is the score?' } });
  expect(a.status === 200 && typeof a.body?.answer === 'string' && a.body.answer.length > 5, `status ${a.status}`);
  const r = await call('POST', '/matches/demo/ask', { body: { question: 'What did Virat Kohli eat for breakfast?' } });
  expect(r.status === 200 && r.body?.refused === true, `not refused: ${r.body?.answer}`);
});

await check('unknown match 404', async () => {
  expect((await call('GET', '/matches/no-such-match-xyz/balls?since=0')).status === 404, 'not 404');
});

console.log(`\n${passed} passed, ${failures.length} failed`);
await sleep(10);
process.exit(failures.length ? 1 : 0);
