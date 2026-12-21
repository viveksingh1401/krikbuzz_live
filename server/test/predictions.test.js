import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.js';
import { bucketForRuns, predictionPoints } from '@krikbuzz/shared/cricket';

let s;
before(async () => {
  s = await startTestServer();
});
after(async () => s.close());

async function bowlUntil(pred) {
  for (let i = 0; i < 400; i++) {
    const ball = await s.ctx.matches.bowl('demo');
    if (pred(ball)) return ball;
  }
  throw new Error('condition never met');
}

test('predictions are scored after the over: 10 exact, 3 adjacent, 0 otherwise', async () => {
  await s.ctx.matches.bowl('demo'); // start the match: over 0 is now under way
  const open = (await s.api('GET', '/api/matches/demo/predictions/open')).data.next;
  const fans = await Promise.all(['0-5', '6-10', '11+'].map(() => s.signup()));
  const picks = ['0-5', '6-10', '11+'];
  for (let i = 0; i < 3; i++) {
    const r = await s.api('POST', '/api/matches/demo/predictions', { ...open, bucket: picks[i] }, fans[i].token);
    assert.equal(r.status, 201);
  }
  const closing = await bowlUntil((b) => b.innings === open.innings && b.over === open.over && b.overClosed);
  const actual = bucketForRuns(closing.overRuns);
  for (let i = 0; i < 3; i++) {
    const mine = (await s.api('GET', '/api/matches/demo/predictions/me', undefined, fans[i].token)).data;
    const p = mine.predictions[0];
    assert.equal(p.status, 'scored');
    assert.equal(p.actualRuns, closing.overRuns);
    assert.equal(p.actualBucket, actual);
    assert.equal(p.points, predictionPoints(picks[i], actual));
  }
  const lb = (await s.api('GET', '/api/matches/demo/leaderboard', undefined, fans[0].token)).data;
  const exactWinner = lb.leaderboard.find((r) => r.points === 10);
  assert.ok(exactWinner, 'someone picked the right bucket');
  assert.equal(lb.leaderboard[0].points, 10, 'leaderboard is sorted by points');
  assert.ok(lb.me);
});

test('concurrent duplicate submissions: exactly one wins', async () => {
  const fan = await s.signup();
  const open = (await s.api('GET', '/api/matches/demo/predictions/open')).data.next;
  const results = await Promise.all(
    Array.from({ length: 10 }, (_, i) => s.api('POST', '/api/matches/demo/predictions', { ...open, bucket: ['0-5', '6-10', '11+'][i % 3] }, fan.token)),
  );
  const codes = results.map((r) => r.status).sort();
  assert.equal(codes.filter((c) => c === 201).length, 1);
  assert.equal(codes.filter((c) => c === 409).length, 9);
});

test('the lock engages the moment the first delivery of the over is bowled', async () => {
  const fan = await s.signup();
  const open = (await s.api('GET', '/api/matches/demo/predictions/open')).data.next;
  // bowl until the "open" over gets its first delivery
  await bowlUntil((b) => b.innings === open.innings && b.over === open.over);
  const r = await s.api('POST', '/api/matches/demo/predictions', { ...open, bucket: '6-10' }, fan.token);
  assert.equal(r.status, 409);
  assert.equal(r.data.error, 'prediction_locked');
});

test('predicting a race against the ball: every accepted prediction was made before the over started', async () => {
  const fans = await Promise.all(Array.from({ length: 20 }, () => s.signup()));
  const open = (await s.api('GET', '/api/matches/demo/predictions/open')).data.next;
  // Bowl to the end of the current over and fire predictions concurrently.
  const bowling = bowlUntil((b) => b.innings === open.innings && b.over === open.over);
  const submissions = await Promise.all(fans.map((f) => s.api('POST', '/api/matches/demo/predictions', { ...open, bucket: '6-10' }, f.token)));
  const firstBall = await bowling;
  for (const r of submissions) {
    assert.ok([201, 409].includes(r.status));
    if (r.status === 201) assert.ok(new Date(r.data.prediction.createdAt).getTime() <= firstBall.ts + 5, 'accepted only before the lock');
  }
});
