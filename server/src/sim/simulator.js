/**
 * Ball simulator. Given the current match state (from the shared scorecard engine) and the
 * cycle's metadata (squads, toss), decide the next delivery. It never mutates state; the
 * caller applies the delivery with `applyDelivery`, which is also what replays use.
 *
 * The model is deliberately simple but believable: outcome weights depend on the phase of
 * the innings, batter vs bowler skill, how "set" the batter is, tail-enders, free hits and
 * the required rate in a chase. Typical first-innings totals land around 150-200.
 */
import { currentInnings, BALLS_PER_OVER } from '@krikbuzz/shared/cricket';
import { TEAMS, TEAM_BY_CODE } from './teams.js';

const pick = (arr, rng) => arr[Math.floor(rng() * arr.length) % arr.length];

function weighted(entries, rng) {
  const total = entries.reduce((s, [, w]) => s + Math.max(0, w), 0);
  let r = rng() * total;
  for (const [k, w] of entries) {
    r -= Math.max(0, w);
    if (r <= 0) return k;
  }
  return entries[entries.length - 1][0];
}

/** Create the metadata for a new match cycle: two teams, venue, toss. */
export function newCycleMeta({ cycle, maxOvers, rng = Math.random, previous = null, teams = null }) {
  let home;
  let away;
  if (teams) {
    [home, away] = teams.map((c) => TEAM_BY_CODE[c]);
  } else {
    const prevCodes = previous ? Object.keys(previous.teams ?? {}) : [];
    const pool = TEAMS.filter((t) => !prevCodes.includes(t.code));
    home = pick(pool.length >= 2 ? pool : TEAMS, rng);
    const rest = (pool.length >= 2 ? pool : TEAMS).filter((t) => t.code !== home.code);
    away = pick(rest, rng);
  }
  const tossWinner = rng() < 0.5 ? home : away;
  const decision = rng() < 0.6 ? 'bowl' : 'bat';
  const battingFirst = decision === 'bat' ? tossWinner : tossWinner === home ? away : home;
  const bowlingFirst = battingFirst === home ? away : home;
  return {
    cycle,
    matchNo: cycle,
    title: `${home.name} vs ${away.name}`,
    shortTitle: `${home.code} vs ${away.code}`,
    venue: home.venue,
    maxOvers,
    teams: Object.fromEntries([home, away].map((t) => [t.code, { code: t.code, name: t.name, color: t.color, players: t.players }])),
    home: home.code,
    away: away.code,
    toss: { winner: tossWinner.code, decision },
    battingFirst: battingFirst.code,
    bowlingFirst: bowlingFirst.code,
    startedAt: new Date().toISOString(),
  };
}

/** Strip simulation ratings before sending metadata to clients. */
export function publicMeta(meta) {
  if (!meta?.teams) return meta;
  return {
    ...meta,
    teams: Object.fromEntries(
      Object.entries(meta.teams).map(([code, t]) => [code, { ...t, players: t.players.map(({ name, role, style }) => ({ name, role, style })) }]),
    ),
  };
}

export function teamNames(meta) {
  return Object.fromEntries(Object.entries(meta?.teams ?? {}).map(([c, t]) => [c, t.name]));
}

function phaseOf(overIdx, maxOvers) {
  const f = overIdx / maxOvers;
  if (f < 0.3) return 'powerplay';
  if (f < 0.75) return 'middle';
  return 'death';
}

const BASE = {
  powerplay: { dot: 38, 1: 30, 2: 6, 3: 0.8, 4: 15, 6: 5, W: 4.6 },
  middle: { dot: 33, 1: 40, 2: 9, 3: 0.8, 4: 9, 6: 4.5, W: 4.2 },
  death: { dot: 26, 1: 31, 2: 9, 3: 0.6, 4: 14, 6: 10, W: 8 },
};

function chooseBowler({ last, stats, squad, overIdx, maxOvers, rng }) {
  const quota = Math.ceil(maxOvers / 5);
  const oversBy = (name) => Math.floor((stats?.[name]?.legalBalls ?? 0) / BALLS_PER_OVER);
  const phase = phaseOf(overIdx, maxOvers);
  const late = overIdx >= maxOvers * 0.6;
  let eligible = squad.filter((p) => p.bowl >= 45 && p.name !== last && oversBy(p.name) < quota);
  if (!eligible.length) eligible = squad.filter((p) => p.name !== last && oversBy(p.name) < quota && p.role !== 'wk');
  if (!eligible.length) eligible = squad.filter((p) => p.name !== last && p.role !== 'wk');
  let best = null;
  let bestScore = -Infinity;
  for (const p of eligible) {
    let s = p.bowl + rng() * 22;
    if (phase === 'powerplay' && p.style === 'pace') s += 8;
    if (phase === 'middle' && p.style === 'spin') s += 10;
    if (phase === 'death' && p.style === 'pace') s += 10;
    if (late) s += (quota - oversBy(p.name)) * 7; // spread the remaining overs, avoid a dead end
    if (s > bestScore) {
      bestScore = s;
      best = p;
    }
  }
  return best.name;
}

const DELIVERY = {
  pace: ['good length', 'full and straight', 'short of a length', 'yorker', 'bouncer', 'back of a length', 'wide of off stump', 'full toss', 'slower ball'],
  spin: ['tossed up', 'flighted', 'quicker one', 'googly', 'arm ball', 'short and wide', 'full on middle', 'carrom ball'],
};
const SHOTS = {
  0: [['defended', 'back to the bowler'], ['beaten outside off', null], ['left alone', null], ['blocked', 'to short cover'], ['played and missed', null], ['pushed', 'straight to mid-off'], ['tapped', 'to point']],
  1: [['pushed', 'to long-on'], ['nudged', 'to midwicket'], ['dabbed', 'to third man'], ['tucked', 'to square leg'], ['driven', 'to deep cover'], ['worked', 'to fine leg'], ['punched', 'to sweeper cover']],
  2: [['driven', 'into the gap at cover'], ['clipped', 'to deep midwicket'], ['cut', 'to deep point'], ['flicked', 'past square leg']],
  3: [['driven', 'into the deep at long-off'], ['flicked', 'to the deep backward square leg']],
  4: [['cover drive', 'through extra cover'], ['pull', 'to the square leg boundary'], ['cut', 'past backward point'], ['straight drive', 'down the ground'], ['flick', 'through midwicket'], ['late cut', 'to third man'], ['outside edge', 'past the slips'], ['sweep', 'to fine leg']],
  6: [['lofted drive', 'over long-off'], ['pull', 'over deep midwicket'], ['slog sweep', 'over cow corner'], ['ramp', 'over fine leg'], ['inside-out loft', 'over extra cover'], ['straight hit', 'over long-on']],
};
const CATCH_REGIONS = ['at slip', 'at mid-off', 'at long-on', 'at deep midwicket', 'at point', 'at long-off', 'at short fine leg', 'at deep square leg'];

function wicketKind(style, freeHit, rng) {
  if (freeHit) return 'run out';
  return weighted(
    style === 'spin'
      ? [['caught', 50], ['bowled', 18], ['lbw', 15], ['stumped', 9], ['run out', 8]]
      : [['caught', 58], ['bowled', 20], ['lbw', 14], ['run out', 8]],
    rng,
  );
}

/**
 * @returns a delivery ready for applyDelivery(): who, what happened, and descriptors.
 * `forced` lets an admin script an outcome: 'dot'|'1'|'2'|'3'|'4'|'6'|'wicket'|'wide'|'noball'
 */
export function nextDelivery(match, meta, rng = Math.random, forced = null) {
  const inn = currentInnings(match);
  const starting = !inn || inn.complete;
  const innings = starting ? (inn ? 2 : 1) : inn.number;
  const battingTeam = innings === 1 ? meta.battingFirst : meta.bowlingFirst;
  const bowlingTeam = battingTeam === meta.battingFirst ? meta.bowlingFirst : meta.battingFirst;
  const batSquad = meta.teams[battingTeam].players;
  const bowlSquad = meta.teams[bowlingTeam].players;
  const overIdx = starting ? 0 : Math.floor(inn.legalBalls / BALLS_PER_OVER);
  const maxOvers = match.maxOvers;

  const striker = starting ? batSquad[0].name : inn.striker;
  const nonStriker = starting ? batSquad[1].name : inn.nonStriker;
  const bowler = !starting && inn.currentBowler
    ? inn.currentBowler
    : chooseBowler({ last: starting ? null : inn.lastOverBowler, stats: starting ? {} : inn.bowlers, squad: bowlSquad, overIdx, maxOvers, rng });

  const batP = batSquad.find((p) => p.name === striker) ?? { bat: 50 };
  const bowlP = bowlSquad.find((p) => p.name === bowler) ?? { bowl: 60, style: 'pace' };
  const style = bowlP.style ?? 'pace';
  const freeHit = !starting && inn.freeHitNext;
  const faced = starting ? 0 : inn.batters[striker]?.balls ?? 0;
  const battedSoFar = new Set(starting ? [] : inn.battingOrder);
  battedSoFar.add(striker);
  battedSoFar.add(nonStriker);
  const incoming = batSquad.find((p) => !battedSoFar.has(p.name))?.name ?? null;

  const d = {
    innings,
    battingTeam,
    bowlingTeam,
    batter: striker,
    nonStriker,
    bowler,
    runs: 0,
    extras: 0,
    extraType: null,
    wicket: null,
    deliveryType: pick(DELIVERY[style], rng),
    shot: null,
    region: null,
  };

  let outcome = forced;
  if (!outcome) {
    const r = rng();
    if (r < 0.035) outcome = 'wide';
    else if (r < 0.043) outcome = 'noball';
    else if (r < 0.06) outcome = 'legbye';
    else if (r < 0.064) outcome = 'bye';
    else {
      const w = { ...BASE[phaseOf(overIdx, maxOvers)] };
      const skill = ((batP.bat ?? 50) - (bowlP.bowl ?? 60)) / 100;
      w[4] *= 1 + skill * 0.8;
      w[6] *= 1 + skill;
      w.W *= 1 - skill * 0.8;
      if ((batP.bat ?? 50) < 40) {
        w.W *= 1.8;
        w[4] *= 0.6;
        w[6] *= 0.5;
      }
      if (faced < 6) {
        w.W *= 1.2;
        w[4] *= 0.8;
      }
      if (innings === 2 && match.target != null) {
        const ballsLeft = maxOvers * BALLS_PER_OVER - inn.legalBalls;
        const need = match.target - inn.runs;
        const rrr = ballsLeft > 0 ? (need * 6) / ballsLeft : 99;
        if (rrr > 14) {
          w[4] *= 1.4;
          w[6] *= 1.8;
          w.W *= 1.6;
          w.dot *= 0.85;
        } else if (rrr > 10) {
          w[4] *= 1.2;
          w[6] *= 1.4;
          w.W *= 1.3;
        } else if (rrr < 6) {
          w[6] *= 0.7;
          w.W *= 0.7;
          w[1] *= 1.15;
        }
      }
      if (freeHit) {
        w.W = 0.4; // only a run out can dismiss on a free hit
        w[6] *= 1.6;
      }
      outcome = weighted(Object.entries(w).map(([k, v]) => [k === 'W' ? 'wicket' : k === 'dot' ? 'dot' : k, v]), rng);
    }
  }

  switch (outcome) {
    case 'wide': {
      d.extraType = 'wide';
      d.extras = rng() < 0.04 ? 5 : 1;
      d.deliveryType = style === 'spin' ? 'drifting down leg' : pick(['wide outside off', 'down the leg side', 'bouncer over head height'], rng);
      if (d.extras === 5) d.region = 'past the keeper to the fence';
      break;
    }
    case 'noball': {
      d.extraType = 'noball';
      d.extras = 1;
      d.runs = weighted([[0, 40], [1, 35], [2, 6], [4, 13], [6, 6]], rng);
      d.deliveryType = pick(['overstepped', 'high full toss above the waist'], rng);
      if (SHOTS[d.runs]) [d.shot, d.region] = pick(SHOTS[d.runs], rng);
      break;
    }
    case 'legbye':
    case 'bye': {
      d.extraType = outcome;
      d.extras = weighted([[1, 80], [2, 8], [4, 12]], rng);
      d.region = outcome === 'legbye' ? 'off the pads' : 'past the keeper';
      break;
    }
    case 'wicket': {
      const kind = freeHit ? 'run out' : wicketKind(style, freeHit, rng);
      const fielders = bowlSquad.filter((p) => p.name !== bowler);
      const keeper = bowlSquad.find((p) => p.role === 'wk')?.name ?? fielders[0].name;
      let fielder = null;
      let playerOut = striker;
      if (kind === 'caught') {
        const r = rng();
        fielder = r < 0.15 ? keeper : r < 0.2 ? bowler : pick(fielders, rng).name;
        d.shot = pick(['edge', 'mistimed pull', 'top edge', 'lofted drive', 'leading edge', 'slog'], rng);
        d.region = fielder === keeper ? 'behind the stumps' : fielder === bowler ? 'back to the bowler' : pick(CATCH_REGIONS, rng);
      } else if (kind === 'stumped') {
        fielder = keeper;
        d.shot = 'down the track and missed';
      } else if (kind === 'run out') {
        fielder = pick(fielders, rng).name;
        playerOut = rng() < 0.6 ? striker : nonStriker;
        d.runs = rng() < 0.5 ? 1 : 0;
        d.shot = 'pushed for a quick single';
        d.region = 'direct hit';
      } else if (kind === 'bowled') {
        d.shot = pick(['played across the line', 'beaten by pace', 'dragged on', 'missed the yorker'], rng);
      } else if (kind === 'lbw') {
        d.shot = pick(['trapped in front', 'missed the flick', 'beaten by the skidder'], rng);
      }
      d.wicket = { kind, playerOut, fielder, incoming };
      break;
    }
    default: {
      const runs = outcome === 'dot' ? 0 : Number(outcome);
      d.runs = Number.isFinite(runs) ? runs : 0;
      [d.shot, d.region] = pick(SHOTS[d.runs] ?? SHOTS[0], rng);
    }
  }
  return d;
}
