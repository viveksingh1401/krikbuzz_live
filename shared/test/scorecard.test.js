import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createMatch, applyDelivery, replayBalls, inningsView, matchView,
  formatOvers, runRate, bucketForRuns, predictionPoints, deliveryLabel, dismissalText,
} from '../cricket/index.js';

const base = { innings: 1, battingTeam: 'MUM', bowlingTeam: 'CHE', bowler: 'Bowler A' };
const d = (o) => ({ ...base, batter: 'Opener 1', nonStriker: 'Opener 2', runs: 0, extras: 0, extraType: null, wicket: null, ...o });

test('formatOvers counts legal balls only', () => {
  assert.equal(formatOvers(0), '0.0');
  assert.equal(formatOvers(6), '1.0');
  assert.equal(formatOvers(76), '12.4');
});

test('run rate is runs per six legal balls, 2dp', () => {
  assert.equal(runRate(0, 0), 0);
  assert.equal(runRate(10, 6), 10);
  assert.equal(runRate(100, 76), 7.89);
});

test('buckets and prediction points (10 exact, 3 adjacent)', () => {
  assert.equal(bucketForRuns(0), '0-5');
  assert.equal(bucketForRuns(5), '0-5');
  assert.equal(bucketForRuns(6), '6-10');
  assert.equal(bucketForRuns(10), '6-10');
  assert.equal(bucketForRuns(11), '11+');
  assert.equal(bucketForRuns(36), '11+');
  assert.equal(predictionPoints('6-10', '6-10'), 10);
  assert.equal(predictionPoints('0-5', '6-10'), 3);
  assert.equal(predictionPoints('11+', '6-10'), 3);
  assert.equal(predictionPoints('0-5', '11+'), 0);
  assert.equal(predictionPoints('nope', '11+'), 0);
});

test('a dot, a single and a four', () => {
  const m = createMatch({ maxOvers: 20 });
  let s = applyDelivery(m, d({ runs: 0 }));
  assert.equal(s.display, '0.1');
  assert.deepEqual(s.events, []);
  s = applyDelivery(m, d({ runs: 1 }));
  assert.equal(s.score.runs, 1);
  assert.deepEqual(s.next, { striker: 'Opener 2', nonStriker: 'Opener 1' });
  s = applyDelivery(m, d({ batter: 'Opener 2', nonStriker: 'Opener 1', runs: 4 }));
  assert.equal(s.score.runs, 5);
  assert.equal(s.score.overs, '0.3');
  assert.ok(s.isFour);
  assert.deepEqual(s.events, ['FOUR']);
  assert.equal(s.batterScore.runs, 4);
});

test('wides and no-balls are not legal: overs and batter balls do not advance for wides', () => {
  const m = createMatch();
  let s = applyDelivery(m, d({ extraType: 'wide', extras: 1 }));
  assert.equal(s.legal, false);
  assert.equal(s.score.runs, 1);
  assert.equal(s.score.overs, '0.0');
  assert.equal(s.display, '0.1');
  assert.equal(m.innings[0].batters['Opener 1'].balls, 0);
  assert.equal(m.innings[0].bowlers['Bowler A'].runs, 1);
  s = applyDelivery(m, d({ extraType: 'noball', extras: 1, runs: 4 }));
  assert.equal(s.score.runs, 6);
  assert.equal(s.score.overs, '0.0');
  assert.equal(m.innings[0].batters['Opener 1'].balls, 1, 'no-ball counts as a ball faced');
  assert.equal(m.innings[0].batters['Opener 1'].runs, 4);
  assert.equal(m.innings[0].extras.noballs, 1);
  // free hit follows the no-ball
  s = applyDelivery(m, d({ runs: 0 }));
  assert.ok(s.freeHit);
  assert.ok(s.events.includes('FREE_HIT'));
});

test('byes and leg-byes go to extras, not to batter or bowler', () => {
  const m = createMatch();
  const s = applyDelivery(m, d({ extraType: 'legbye', extras: 1 }));
  assert.equal(s.score.runs, 1);
  assert.equal(s.score.overs, '0.1');
  const inn = m.innings[0];
  assert.equal(inn.batters['Opener 1'].runs, 0);
  assert.equal(inn.batters['Opener 1'].balls, 1);
  assert.equal(inn.bowlers['Bowler A'].runs, 0);
  assert.deepEqual(s.next, { striker: 'Opener 2', nonStriker: 'Opener 1' }, 'odd leg-byes rotate strike');
});

test('over completes after six legal balls, strike swaps, maiden recorded', () => {
  const m = createMatch();
  let s;
  for (let i = 0; i < 6; i++) s = applyDelivery(m, d({ runs: 0 }));
  assert.equal(s.overComplete, true);
  assert.equal(s.overClosed, true);
  assert.equal(s.overRuns, 0);
  assert.ok(s.events.includes('MAIDEN'));
  assert.equal(s.score.overs, '1.0');
  assert.deepEqual(s.next, { striker: 'Opener 2', nonStriker: 'Opener 1' });
  assert.equal(m.innings[0].bowlers['Bowler A'].maidens, 1);
});

test('wicket: credited to bowler, fall of wicket, incoming batter takes the place', () => {
  const m = createMatch();
  applyDelivery(m, d({ runs: 4 }));
  const s = applyDelivery(m, d({ wicket: { kind: 'caught', playerOut: 'Opener 1', fielder: 'Fielder X', incoming: 'No 3' } }));
  assert.ok(s.events.includes('WICKET'));
  assert.equal(s.score.wickets, 1);
  assert.equal(s.next.striker, 'No 3');
  const inn = m.innings[0];
  assert.equal(inn.bowlers['Bowler A'].wickets, 1);
  assert.equal(inn.batters['Opener 1'].out.text, 'c Fielder X b Bowler A');
  assert.deepEqual(inn.fow[0], { wicket: 1, runs: 4, overs: '0.2', player: 'Opener 1' });
});

test('run out is not credited to the bowler; non-striker can be run out', () => {
  const m = createMatch();
  const s = applyDelivery(m, d({ runs: 1, wicket: { kind: 'run out', playerOut: 'Opener 2', fielder: 'Fielder Y', incoming: 'No 3' } }));
  assert.equal(m.innings[0].bowlers['Bowler A'].wickets, 0);
  assert.equal(s.score.runs, 1);
  // they crossed (1 run): Opener 2 would be on strike, he is out, so No 3 is on strike.
  assert.deepEqual(s.next, { striker: 'No 3', nonStriker: 'Opener 1' });
  assert.equal(dismissalText({ kind: 'run out', fielder: 'Fielder Y' }, 'B'), 'run out (Fielder Y)');
});

test('hat-trick detection', () => {
  const m = createMatch();
  let names = ['A', 'B', 'C', 'D', 'E'];
  let s;
  for (let i = 0; i < 3; i++) {
    s = applyDelivery(m, d({ batter: names[i], nonStriker: 'Z', wicket: { kind: 'bowled', playerOut: names[i], incoming: names[i + 1] } }));
  }
  assert.ok(s.events.includes('HAT_TRICK'));
});

test('first innings ends at max overs; second innings chase ends on target', () => {
  const m = createMatch({ maxOvers: 1, teams: { MUM: 'Mumbai', CHE: 'Chennai' } });
  let s;
  for (let i = 0; i < 6; i++) s = applyDelivery(m, d({ runs: 1, batter: i % 2 ? 'Opener 2' : 'Opener 1', nonStriker: i % 2 ? 'Opener 1' : 'Opener 2' }));
  assert.equal(s.inningsEnd, true);
  assert.equal(s.endReason, 'overs complete');
  assert.equal(m.target, 7);
  const chase = { innings: 2, battingTeam: 'CHE', bowlingTeam: 'MUM', bowler: 'Bowler M', batter: 'C1', nonStriker: 'C2', extras: 0, extraType: null, wicket: null };
  s = applyDelivery(m, { ...chase, runs: 6 });
  assert.equal(s.score.target, 7);
  assert.equal(s.score.runsNeeded, 1);
  assert.equal(s.score.ballsLeft, 5);
  assert.equal(s.score.requiredRunRate, 1.2);
  s = applyDelivery(m, { ...chase, runs: 1 });
  assert.equal(s.matchEnd, true);
  assert.equal(s.endReason, 'target reached');
  assert.equal(s.result.winner, 'CHE');
  assert.equal(s.result.text, 'Chennai won by 10 wickets (4 balls left)');
  assert.throws(() => applyDelivery(m, { ...chase, runs: 1 }), /completed/);
});

test('defending side wins by runs; tie detection', () => {
  const run = (secondRuns) => {
    const m = createMatch({ maxOvers: 1 });
    for (let i = 0; i < 6; i++) applyDelivery(m, d({ runs: i === 0 ? 4 : 0 }));
    const chase = { innings: 2, battingTeam: 'CHE', bowlingTeam: 'MUM', bowler: 'Bowler M', batter: 'C1', nonStriker: 'C2', extras: 0, extraType: null, wicket: null };
    let s;
    for (let i = 0; i < 6; i++) s = applyDelivery(m, { ...chase, runs: i < secondRuns ? 1 : 0, batter: 'C1', nonStriker: 'C2' });
    return s;
  };
  assert.equal(run(2).result.text, 'MUM won by 2 runs');
  assert.equal(run(4).result.tie, true);
});

test('all out ends the innings at 10 wickets', () => {
  const m = createMatch();
  let s;
  for (let i = 0; i < 10; i++) {
    s = applyDelivery(m, d({ batter: `P${i}`, nonStriker: 'P10', wicket: { kind: 'bowled', playerOut: `P${i}`, incoming: i < 9 ? `P${i + 1}` : null } }));
  }
  assert.equal(s.inningsEnd, true);
  assert.equal(s.endReason, 'all out');
  assert.equal(s.score.wickets, 10);
});

test('replayBalls reproduces the same state as live application', () => {
  const live = createMatch();
  const records = [];
  const deliveries = [d({ runs: 1 }), d({ batter: 'Opener 2', nonStriker: 'Opener 1', runs: 6 }), d({ batter: 'Opener 2', nonStriker: 'Opener 1', extraType: 'wide', extras: 1 })];
  deliveries.forEach((x, i) => {
    applyDelivery(live, x);
    records.push({ ...x, seq: i + 1 });
  });
  const replayed = replayBalls(records);
  assert.deepEqual(matchView(replayed).innings, matchView(live).innings);
  assert.equal(replayed.lastSeq, 3);
});

test('inningsView exposes strike rates and economy', () => {
  const m = createMatch();
  applyDelivery(m, d({ runs: 4 }));
  applyDelivery(m, d({ runs: 2 }));
  const v = inningsView(m.innings[0]);
  assert.equal(v.batting[0].strikeRate, 300);
  assert.equal(v.bowling[0].economy, 18);
  assert.equal(v.batting[0].onStrike, true);
});

test('rejects malformed deliveries', () => {
  const m = createMatch();
  assert.throws(() => applyDelivery(m, d({ runs: 9 })), /runs/);
  assert.throws(() => applyDelivery(m, d({ extraType: 'wide', extras: 0 })), /wide/);
  assert.throws(() => applyDelivery(m, d({ wicket: { kind: 'bowled', playerOut: 'Someone else' } })), /crease/);
  assert.throws(() => applyDelivery(m, d({ innings: 2 })), /innings/);
});

test('delivery labels', () => {
  assert.equal(deliveryLabel({ runs: 0 }), '•');
  assert.equal(deliveryLabel({ runs: 0, wicket: { kind: 'bowled' } }), 'W');
  assert.equal(deliveryLabel({ extraType: 'wide', extras: 5 }), '5wd');
  assert.equal(deliveryLabel({ extraType: 'noball', extras: 1, runs: 4 }), '5nb');
  assert.equal(deliveryLabel({ extraType: 'legbye', extras: 2 }), '2lb');
});
