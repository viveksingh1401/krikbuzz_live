/**
 * Ball-by-ball scorecard engine.
 *
 * `applyDelivery(match, delivery)` folds one delivery into a match state and returns a
 * snapshot (score after the ball, over/ball numbering, events, innings/match end).
 * The server uses it to stamp every stored ball; the client replays the very same
 * stored balls through it to draw the scoreboard, so both sides always agree.
 *
 * State is plain JSON (no Maps/classes) so it can be cloned, cached and shipped.
 */
import {
  BALLS_PER_OVER,
  MAX_WICKETS,
  BOWLER_CREDITED,
  formatOvers,
  runRate,
  round2,
  isLegal,
  dismissalText,
  deliveryLabel,
  strikeRate,
  economy,
} from './rules.js';

export function createMatch({ matchId = null, cycle = 1, maxOvers = 20, teams = {} } = {}) {
  return {
    matchId,
    cycle,
    maxOvers,
    teams, // optional { CODE: "Full name" } used for result text
    innings: [],
    target: null,
    status: 'live',
    result: null,
    lastSeq: 0,
    deliveries: 0,
  };
}

function createInnings(number, battingTeam, bowlingTeam) {
  return {
    number,
    battingTeam,
    bowlingTeam,
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    deliveries: 0,
    fours: 0,
    sixes: 0,
    extras: { wides: 0, noballs: 0, byes: 0, legbyes: 0, total: 0 },
    batters: {},
    battingOrder: [],
    bowlers: {},
    bowlingOrder: [],
    striker: null,
    nonStriker: null,
    currentBowler: null,
    lastOverBowler: null,
    fow: [],
    partnerships: [],
    partnership: null,
    overs: [],
    freeHitNext: false,
    complete: false,
    endReason: null,
  };
}

function ensureBatter(inn, name) {
  if (!name) return null;
  if (!inn.batters[name]) {
    inn.batters[name] = { name, runs: 0, balls: 0, fours: 0, sixes: 0, dots: 0, out: null, order: inn.battingOrder.length + 1 };
    inn.battingOrder.push(name);
  }
  return inn.batters[name];
}

function ensureBowler(inn, name) {
  if (!inn.bowlers[name]) {
    inn.bowlers[name] = { name, legalBalls: 0, runs: 0, wickets: 0, maidens: 0, dots: 0, wides: 0, noballs: 0, fours: 0, sixes: 0, streak: 0 };
    inn.bowlingOrder.push(name);
  }
  return inn.bowlers[name];
}

export function currentInnings(match) {
  return match.innings[match.innings.length - 1] ?? null;
}

function teamName(match, code) {
  return match.teams?.[code] ?? code;
}

function computeResult(match) {
  const [i1, i2] = match.innings;
  if (!i1 || !i2) return null;
  if (i2.runs >= match.target) {
    const wkts = MAX_WICKETS - i2.wickets;
    const ballsLeft = match.maxOvers * BALLS_PER_OVER - i2.legalBalls;
    return {
      winner: i2.battingTeam,
      tie: false,
      margin: { wickets: wkts, ballsLeft },
      text: `${teamName(match, i2.battingTeam)} won by ${wkts} wicket${wkts === 1 ? '' : 's'}${ballsLeft > 0 ? ` (${ballsLeft} ball${ballsLeft === 1 ? '' : 's'} left)` : ''}`,
    };
  }
  if (i2.runs === match.target - 1) {
    return { winner: null, tie: true, margin: null, text: 'Match tied' };
  }
  const runs = match.target - 1 - i2.runs;
  return {
    winner: i1.battingTeam,
    tie: false,
    margin: { runs },
    text: `${teamName(match, i1.battingTeam)} won by ${runs} run${runs === 1 ? '' : 's'}`,
  };
}

/**
 * Validate the shape of a delivery. Throws on nonsense so bad data never reaches storage.
 */
export function validateDelivery(d) {
  const fail = (m) => {
    throw new Error(`invalid delivery: ${m}`);
  };
  if (!d || typeof d !== 'object') fail('not an object');
  if (!d.batter || !d.nonStriker || !d.bowler) fail('batter, nonStriker and bowler are required');
  if (d.batter === d.nonStriker) fail('batter and nonStriker must differ');
  const runs = d.runs ?? 0;
  const extras = d.extras ?? 0;
  if (!Number.isInteger(runs) || runs < 0 || runs > 7) fail('runs must be 0-7');
  if (!Number.isInteger(extras) || extras < 0 || extras > 7) fail('extras must be 0-7');
  if (d.extraType && !['wide', 'noball', 'bye', 'legbye'].includes(d.extraType)) fail('bad extraType');
  if (!d.extraType && extras !== 0) fail('extras without extraType');
  if (d.extraType === 'wide' && (extras < 1 || runs !== 0)) fail('wide needs extras >= 1 and no bat runs');
  if (d.extraType === 'noball' && extras < 1) fail('noball needs the 1-run penalty');
  if ((d.extraType === 'bye' || d.extraType === 'legbye') && (extras < 1 || runs !== 0)) fail('byes need extras >= 1 and no bat runs');
  if (d.wicket) {
    if (!d.wicket.kind || !d.wicket.playerOut) fail('wicket needs kind and playerOut');
    if (d.wicket.playerOut !== d.batter && d.wicket.playerOut !== d.nonStriker) fail('playerOut must be at the crease');
  }
}

/**
 * Fold one delivery into the match. Mutates `match`. Returns the snapshot to stamp on the ball.
 *
 * delivery: { innings, battingTeam, bowlingTeam, batter, nonStriker, bowler,
 *             runs (off the bat), extraType ('wide'|'noball'|'bye'|'legbye'|null),
 *             extras (all extra runs incl. the 1-run wide/no-ball penalty),
 *             wicket: { kind, playerOut, fielder, incoming } | null }
 */
export function applyDelivery(match, d) {
  if (match.status === 'completed') throw new Error('match already completed');
  validateDelivery(d);

  let inn = currentInnings(match);
  if (!inn || inn.complete) {
    const number = (inn?.number ?? 0) + 1;
    if (number > 2) throw new Error('a T20 match has only two innings');
    if (d.innings != null && d.innings !== number) throw new Error(`expected innings ${number}, got ${d.innings}`);
    inn = createInnings(number, d.battingTeam, d.bowlingTeam);
    match.innings.push(inn);
    if (number === 2 && match.target == null) match.target = match.innings[0].runs + 1;
  } else if (d.innings != null && d.innings !== inn.number) {
    throw new Error(`expected innings ${inn.number}, got ${d.innings}`);
  }

  const events = [];
  const runs = d.runs ?? 0;
  const extras = d.extras ?? 0;
  const extraType = d.extraType ?? null;
  const legal = isLegal(extraType);
  const total = runs + extras;
  const freeHit = inn.freeHitNext;
  const conceded = runs + (extraType === 'wide' || extraType === 'noball' ? extras : 0);

  // The stored record is authoritative about who is where.
  ensureBatter(inn, d.batter);
  ensureBatter(inn, d.nonStriker);
  const bat = inn.batters[d.batter];
  const bowl = ensureBowler(inn, d.bowler);

  const overIdx = Math.floor(inn.legalBalls / BALLS_PER_OVER);
  if (!inn.overs[overIdx]) {
    inn.overs[overIdx] = { over: overIdx, bowler: d.bowler, runs: 0, conceded: 0, wickets: 0, legal: 0, labels: [] };
  }
  const overRec = inn.overs[overIdx];
  if (!inn.partnership) inn.partnership = { batters: [d.batter, d.nonStriker], runs: 0, balls: 0 };

  // Batter
  const before = bat.runs;
  if (extraType !== 'wide') bat.balls += 1;
  bat.runs += runs;
  if (runs === 4) {
    bat.fours += 1;
    inn.fours += 1;
    bowl.fours += 1;
    events.push('FOUR');
  } else if (runs === 6) {
    bat.sixes += 1;
    inn.sixes += 1;
    bowl.sixes += 1;
    events.push('SIX');
  }
  if (legal && runs === 0 && extraType == null) bat.dots += 1;
  if (before < 50 && bat.runs >= 50 && bat.runs < 100) events.push('FIFTY');
  if (before < 100 && bat.runs >= 100) events.push('HUNDRED');

  // Bowler
  bowl.runs += conceded;
  if (legal) bowl.legalBalls += 1;
  if (legal && conceded === 0) bowl.dots += 1;
  if (extraType === 'wide') bowl.wides += extras;
  if (extraType === 'noball') bowl.noballs += 1;

  // Extras
  if (extraType === 'wide') inn.extras.wides += extras;
  else if (extraType === 'noball') inn.extras.noballs += extras;
  else if (extraType === 'bye') inn.extras.byes += extras;
  else if (extraType === 'legbye') inn.extras.legbyes += extras;
  inn.extras.total += extras;

  // Team, over, partnership
  inn.runs += total;
  inn.deliveries += 1;
  match.deliveries += 1;
  if (legal) {
    inn.legalBalls += 1;
    overRec.legal += 1;
  }
  overRec.runs += total;
  overRec.conceded += conceded;
  overRec.labels.push(deliveryLabel(d));
  inn.partnership.runs += total;
  if (legal) inn.partnership.balls += 1;
  if (freeHit) events.push('FREE_HIT');

  // Wicket
  if (d.wicket) {
    const w = d.wicket;
    const credited = BOWLER_CREDITED.has(w.kind);
    inn.wickets += 1;
    const out = ensureBatter(inn, w.playerOut);
    out.out = { kind: w.kind, bowler: credited ? d.bowler : null, fielder: w.fielder ?? null, text: dismissalText(w, d.bowler) };
    if (credited) {
      bowl.wickets += 1;
      bowl.streak += 1;
      if (bowl.streak === 3) events.push('HAT_TRICK');
    }
    overRec.wickets += 1;
    inn.fow.push({ wicket: inn.wickets, runs: inn.runs, overs: formatOvers(inn.legalBalls), player: w.playerOut });
    inn.partnerships.push({ ...inn.partnership, wicket: inn.wickets });
    inn.partnership = null;
    events.push('WICKET');
  } else if (legal) {
    bowl.streak = 0;
  }

  // Strike rotation: odd runs physically completed swap ends, then the new batter takes the
  // dismissed batter's place, then ends swap at the end of an over.
  const physical =
    extraType === 'wide' ? extras - 1 : extraType === 'noball' ? runs : extraType === 'bye' || extraType === 'legbye' ? extras : runs;
  let striker = d.batter;
  let nonStriker = d.nonStriker;
  if (physical % 2 === 1) [striker, nonStriker] = [nonStriker, striker];
  if (d.wicket) {
    const incoming = d.wicket.incoming ?? null;
    if (incoming) ensureBatter(inn, incoming);
    if (striker === d.wicket.playerOut) striker = incoming;
    else nonStriker = incoming;
    if (inn.partnership == null && incoming) {
      inn.partnership = { batters: [striker, nonStriker].filter(Boolean), runs: 0, balls: 0 };
    }
  }
  const overComplete = legal && overRec.legal === BALLS_PER_OVER;
  if (overComplete) {
    [striker, nonStriker] = [nonStriker, striker];
    if (overRec.conceded === 0) {
      bowl.maidens += 1;
      events.push('MAIDEN');
    }
    inn.lastOverBowler = d.bowler;
    events.push('OVER_END');
  }
  inn.striker = striker;
  inn.nonStriker = nonStriker;
  inn.currentBowler = overComplete ? null : d.bowler;
  inn.freeHitNext = extraType === 'noball' || (freeHit && !legal);

  // Innings / match end
  let endReason = null;
  if (inn.wickets >= MAX_WICKETS) endReason = 'all out';
  else if (inn.number === 2 && inn.runs >= match.target) endReason = 'target reached';
  else if (inn.legalBalls >= match.maxOvers * BALLS_PER_OVER) endReason = 'overs complete';
  if (endReason) {
    inn.complete = true;
    inn.endReason = endReason;
    if (inn.partnership) {
      inn.partnerships.push({ ...inn.partnership, wicket: null, unbroken: true });
      inn.partnership = null;
    }
    inn.currentBowler = null;
    events.push('INNINGS_END');
    if (inn.number === 1) match.target = inn.runs + 1;
  }
  let matchEnd = false;
  if (endReason && inn.number === 2) {
    matchEnd = true;
    match.status = 'completed';
    match.result = computeResult(match);
    events.push('MATCH_END');
  }

  const ballInOver = legal ? overRec.legal : overRec.legal + 1;
  const score = scoreSummary(match, inn);
  return {
    innings: inn.number,
    over: overIdx,
    ballInOver,
    display: `${overIdx}.${ballInOver}`,
    legal,
    totalRuns: total,
    isFour: runs === 4,
    isSix: runs === 6,
    freeHit,
    label: deliveryLabel(d),
    score,
    batterScore: { name: bat.name, runs: bat.runs, balls: bat.balls },
    bowlerFigures: { name: bowl.name, overs: formatOvers(bowl.legalBalls), runs: bowl.runs, wickets: bowl.wickets, maidens: bowl.maidens },
    overComplete,
    overClosed: overComplete || Boolean(endReason),
    overRuns: overRec.runs,
    inningsEnd: Boolean(endReason),
    endReason,
    matchEnd,
    result: matchEnd ? match.result : null,
    events,
    next: { striker, nonStriker },
  };
}

export function scoreSummary(match, inn = currentInnings(match)) {
  if (!inn) return null;
  const s = {
    battingTeam: inn.battingTeam,
    runs: inn.runs,
    wickets: inn.wickets,
    overs: formatOvers(inn.legalBalls),
    legalBalls: inn.legalBalls,
    runRate: runRate(inn.runs, inn.legalBalls),
  };
  if (inn.number === 2 && match.target != null) {
    const ballsLeft = Math.max(0, match.maxOvers * BALLS_PER_OVER - inn.legalBalls);
    const runsNeeded = Math.max(0, match.target - inn.runs);
    s.target = match.target;
    s.runsNeeded = runsNeeded;
    s.ballsLeft = ballsLeft;
    s.requiredRunRate = ballsLeft > 0 ? round2((runsNeeded * BALLS_PER_OVER) / ballsLeft) : null;
  }
  return s;
}

/** Replay a list of stored ball records (one cycle) into a fresh match state. */
export function replayBalls(balls, opts = {}) {
  const match = createMatch(opts);
  for (const b of balls) {
    applyDelivery(match, b);
    if (b.seq != null) match.lastSeq = b.seq;
  }
  return match;
}

/** Display-friendly view of an innings: batting and bowling cards with rates. */
export function inningsView(inn, maxOvers = 20) {
  if (!inn) return null;
  const batting = inn.battingOrder.map((name) => {
    const b = inn.batters[name];
    const atCrease = !b.out && (name === inn.striker || name === inn.nonStriker) && !inn.complete;
    return {
      name,
      runs: b.runs,
      balls: b.balls,
      fours: b.fours,
      sixes: b.sixes,
      strikeRate: strikeRate(b.runs, b.balls),
      dismissal: b.out ? b.out.text : 'not out',
      out: Boolean(b.out),
      onStrike: atCrease && name === inn.striker,
      atCrease,
    };
  });
  const bowling = inn.bowlingOrder.map((name) => {
    const b = inn.bowlers[name];
    return {
      name,
      overs: formatOvers(b.legalBalls),
      maidens: b.maidens,
      runs: b.runs,
      wickets: b.wickets,
      economy: economy(b.runs, b.legalBalls),
      wides: b.wides,
      noballs: b.noballs,
      dots: b.dots,
      current: name === inn.currentBowler,
    };
  });
  return {
    number: inn.number,
    battingTeam: inn.battingTeam,
    bowlingTeam: inn.bowlingTeam,
    runs: inn.runs,
    wickets: inn.wickets,
    overs: formatOvers(inn.legalBalls),
    legalBalls: inn.legalBalls,
    runRate: runRate(inn.runs, inn.legalBalls),
    maxOvers,
    extras: inn.extras,
    fours: inn.fours,
    sixes: inn.sixes,
    batting,
    bowling,
    fallOfWickets: inn.fow,
    partnerships: [...inn.partnerships, ...(inn.partnership ? [{ ...inn.partnership, wicket: null, current: true }] : [])],
    overList: inn.overs.filter(Boolean).map((o) => ({ over: o.over, bowler: o.bowler, runs: o.runs, wickets: o.wickets, labels: o.labels })),
    striker: inn.striker,
    nonStriker: inn.nonStriker,
    currentBowler: inn.currentBowler,
    freeHitNext: inn.freeHitNext,
    complete: inn.complete,
    endReason: inn.endReason,
  };
}

export function matchView(match) {
  return {
    matchId: match.matchId,
    cycle: match.cycle,
    maxOvers: match.maxOvers,
    status: match.status,
    target: match.target,
    result: match.result,
    lastSeq: match.lastSeq,
    current: scoreSummary(match),
    innings: match.innings.map((i) => inningsView(i, match.maxOvers)),
  };
}
