/**
 * Cricket rules and small pure helpers shared by server and client.
 * Nothing here touches I/O, so it is trivially unit-testable.
 */

export const BALLS_PER_OVER = 6;
export const MAX_WICKETS = 10;

/** Prediction buckets for "runs in the next over". Order matters: adjacency = index distance 1. */
export const BUCKETS = Object.freeze(['0-5', '6-10', '11+']);
export const POINTS_EXACT = 10;
export const POINTS_ADJACENT = 3;

export function bucketIndex(bucket) {
  return BUCKETS.indexOf(bucket);
}

export function bucketForRuns(runs) {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

/**
 * 10 points for the right bucket, 3 for the bucket next to it, 0 otherwise.
 * Example: actual 6-10 -> both 0-5 and 11+ earn 3; actual 0-5 -> only 6-10 earns 3.
 */
export function predictionPoints(predicted, actual) {
  const a = bucketIndex(predicted);
  const b = bucketIndex(actual);
  if (a < 0 || b < 0) return 0;
  const distance = Math.abs(a - b);
  if (distance === 0) return POINTS_EXACT;
  if (distance === 1) return POINTS_ADJACENT;
  return 0;
}

export function round2(x) {
  return Math.round(x * 100) / 100;
}

/** Overs notation: legal balls only. 76 legal balls -> "12.4". */
export function formatOvers(legalBalls) {
  return `${Math.floor(legalBalls / BALLS_PER_OVER)}.${legalBalls % BALLS_PER_OVER}`;
}

export function runRate(runs, legalBalls) {
  if (!legalBalls) return 0;
  return round2((runs * BALLS_PER_OVER) / legalBalls);
}

export function economy(runs, legalBalls) {
  return runRate(runs, legalBalls);
}

export function strikeRate(runs, balls) {
  if (!balls) return 0;
  return round2((runs * 100) / balls);
}

/** Dismissal kinds credited to the bowler (run out is not). */
export const BOWLER_CREDITED = new Set(['bowled', 'caught', 'lbw', 'stumped', 'hit wicket']);
export const WICKET_KINDS = Object.freeze(['bowled', 'caught', 'lbw', 'stumped', 'run out', 'hit wicket']);
export const EXTRA_TYPES = Object.freeze(['wide', 'noball', 'bye', 'legbye']);

export function isLegal(extraType) {
  return extraType !== 'wide' && extraType !== 'noball';
}

/** Scorecard dismissal text, e.g. "c Rao b Khan", "lbw b Khan", "run out (Iyer)". */
export function dismissalText(wicket, bowler) {
  if (!wicket) return 'not out';
  const f = wicket.fielder;
  switch (wicket.kind) {
    case 'bowled':
      return `b ${bowler}`;
    case 'caught':
      return f && f !== bowler ? `c ${f} b ${bowler}` : `c & b ${bowler}`;
    case 'lbw':
      return `lbw b ${bowler}`;
    case 'stumped':
      return `st ${f ?? '?'} b ${bowler}`;
    case 'run out':
      return f ? `run out (${f})` : 'run out';
    case 'hit wicket':
      return `hit wicket b ${bowler}`;
    default:
      return wicket.kind;
  }
}

/** Short label used for "this over" chips: "•", "4", "W", "wd", "5wd", "1nb", "2lb". */
export function deliveryLabel(d) {
  const runs = d.runs ?? 0;
  const extras = d.extras ?? 0;
  let label;
  switch (d.extraType) {
    case 'wide':
      label = extras === 1 ? 'wd' : `${extras}wd`;
      break;
    case 'noball':
      label = `${runs + extras}nb`;
      break;
    case 'bye':
      label = `${extras}b`;
      break;
    case 'legbye':
      label = `${extras}lb`;
      break;
    default:
      label = runs === 0 ? '•' : String(runs);
  }
  if (d.wicket) label = label === '•' ? 'W' : `${label}W`;
  return label;
}
