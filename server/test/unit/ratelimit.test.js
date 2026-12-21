import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryRateLimiter } from '../../src/services/rateLimit.js';

test('sliding window allows N per window and reports retry-after', async () => {
  const rl = new MemoryRateLimiter();
  const t0 = 1_000_000;
  for (let i = 0; i < 5; i++) assert.equal((await rl.hit('k', 5, 10_000, t0 + i)).allowed, true);
  const denied = await rl.hit('k', 5, 10_000, t0 + 5);
  assert.equal(denied.allowed, false);
  assert.ok(denied.retryAfterMs > 9000 && denied.retryAfterMs <= 10_000);
  assert.equal((await rl.hit('k', 5, 10_000, t0 + 10_001)).allowed, true, 'oldest hit expired');
  rl.close();
});

test('undo gives a slot back', async () => {
  const rl = new MemoryRateLimiter();
  const hits = [];
  for (let i = 0; i < 5; i++) hits.push(await rl.hit('u', 5, 10_000));
  assert.equal((await rl.hit('u', 5, 10_000)).allowed, false);
  await rl.undo('u', hits[4].member);
  assert.equal((await rl.hit('u', 5, 10_000)).allowed, true);
  rl.close();
});
