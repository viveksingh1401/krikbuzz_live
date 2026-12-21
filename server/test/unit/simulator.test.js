import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMatch, applyDelivery, replayBalls, matchView } from '@krikbuzz/shared/cricket';
import { nextDelivery, newCycleMeta } from '../../src/sim/simulator.js';
import { seeded } from '../helpers.js';

function playMatch(seed, maxOvers = 20) {
  const rng = seeded(seed);
  const meta = newCycleMeta({ cycle: 1, maxOvers, rng });
  const match = createMatch({ maxOvers });
  const records = [];
  let snap;
  let guard = 0;
  do {
    const d = nextDelivery(match, meta, rng);
    snap = applyDelivery(match, d);
    records.push({ ...d, seq: records.length + 1 });
    if (++guard > 400) throw new Error('match did not finish');
  } while (!snap.matchEnd);
  return { match, meta, records };
}

test('simulated matches always finish with legal, consistent scorecards', () => {
  const totals = [];
  for (let seed = 1; seed <= 60; seed++) {
    const { match, records } = playMatch(seed);
    assert.equal(match.status, 'completed');
    assert.ok(match.result, 'has a result');
    for (const inn of match.innings) {
      assert.ok(inn.legalBalls <= 120);
      assert.ok(inn.wickets <= 10);
      // bowler quotas and no consecutive overs
      const overs = inn.overs.filter(Boolean);
      for (let i = 1; i < overs.length; i++) assert.notEqual(overs[i].bowler, overs[i - 1].bowler, `seed ${seed}: same bowler twice in a row`);
      for (const b of Object.values(inn.bowlers)) assert.ok(b.legalBalls <= 24, `seed ${seed}: ${b.name} bowled more than 4 overs`);
      // batting card adds up: bat runs + extras = total
      const batRuns = Object.values(inn.batters).reduce((s, b) => s + b.runs, 0);
      assert.equal(batRuns + inn.extras.total, inn.runs);
    }
    totals.push(match.innings[0].runs);
    // replaying stored records reproduces the identical scorecard
    assert.deepEqual(matchView(replayBalls(records, { maxOvers: 20 })).innings, matchView(match).innings);
  }
  const avg = totals.reduce((a, b) => a + b, 0) / totals.length;
  assert.ok(avg > 120 && avg < 220, `average first-innings total looks like T20 cricket (got ${avg.toFixed(1)})`);
});

test('forced outcomes are honoured (admin tooling)', () => {
  const rng = seeded(3);
  const meta = newCycleMeta({ cycle: 1, maxOvers: 20, rng });
  const match = createMatch();
  for (const forced of ['4', '6', 'wide', 'wicket', 'noball', 'dot']) {
    const d = nextDelivery(match, meta, rng, forced);
    const s = applyDelivery(match, d);
    if (forced === '4') assert.ok(s.isFour);
    if (forced === '6') assert.ok(s.isSix);
    if (forced === 'wide') assert.equal(d.extraType, 'wide');
    if (forced === 'wicket') assert.ok(d.wicket);
    if (forced === 'noball') assert.equal(d.extraType, 'noball');
  }
});

test('short formats work too', () => {
  const { match } = playMatch(99, 2);
  assert.equal(match.status, 'completed');
  assert.ok(match.innings[0].legalBalls <= 12);
});
