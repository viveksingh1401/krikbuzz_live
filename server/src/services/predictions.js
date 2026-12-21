/**
 * Over predictions.
 *
 * Locking: a prediction for (innings, over) is accepted only while that over has not had a
 * single delivery. The check runs inside a transaction holding a FOR SHARE lock on the
 * match row; bowling a ball takes FOR UPDATE on the same row, so a prediction and the
 * first ball of an over can never interleave: either the prediction commits first, or it
 * sees the over has started and is refused.
 *
 * One per fan per over: UNIQUE (match_id, cycle, user_id, innings, over_no). Double clicks
 * and concurrent requests resolve in the database, not in application code.
 *
 * Scoring: inside the same transaction that stores the over's last ball, every pending
 * prediction for that over is scored in a single UPDATE (10 exact, 3 adjacent bucket).
 */
import { BUCKETS, bucketForRuns, bucketIndex, POINTS_EXACT, POINTS_ADJACENT } from '@krikbuzz/shared/cricket';
import { badRequest, conflict, notFound } from '../http/errors.js';

const BUCKET_IDX_SQL = `(CASE bucket WHEN '0-5' THEN 0 WHEN '6-10' THEN 1 ELSE 2 END)`;

function view(row) {
  return {
    id: row.id,
    matchId: row.match_id,
    cycle: row.cycle,
    innings: row.innings,
    over: row.over_no,
    bucket: row.bucket,
    status: row.status,
    points: row.points,
    actualRuns: row.actual_runs,
    actualBucket: row.actual_bucket,
    createdAt: row.created_at,
    scoredAt: row.scored_at,
  };
}

/** Score all pending predictions for an over that just closed. Runs inside the ball's tx. */
export async function scoreOver(q, { matchId, cycle, innings, over, runs }) {
  const actual = bucketForRuns(runs);
  const { rows } = await q.query(
    `UPDATE predictions
        SET status = 'scored', actual_runs = $5, actual_bucket = $6, scored_at = now(),
            points = CASE WHEN bucket = $6 THEN ${POINTS_EXACT}
                          WHEN abs(${BUCKET_IDX_SQL} - $7) = 1 THEN ${POINTS_ADJACENT}
                          ELSE 0 END
      WHERE match_id = $1 AND cycle = $2 AND innings = $3 AND over_no = $4 AND status = 'pending'
      RETURNING user_id, points`,
    [matchId, cycle, innings, over, runs, actual, bucketIndex(actual)],
  );
  return { bucket: actual, scored: rows.length, winners: rows.filter((r) => r.points === POINTS_EXACT).length };
}

/** Overs that will never be bowled (innings ended early, or the match ended) are voided. */
export async function voidUnplayed(q, { matchId, cycle, innings = null, afterOver = null }) {
  if (innings == null) {
    await q.query(`UPDATE predictions SET status = 'void', scored_at = now() WHERE match_id = $1 AND cycle = $2 AND status = 'pending'`, [matchId, cycle]);
    return;
  }
  await q.query(
    `UPDATE predictions SET status = 'void', scored_at = now()
      WHERE match_id = $1 AND cycle = $2 AND innings = $3 AND over_no > $4 AND status = 'pending'`,
    [matchId, cycle, innings, afterOver],
  );
}

export class PredictionService {
  constructor({ db }) {
    this.db = db;
  }

  /** Is (innings, over) still open in the match's current cycle? */
  static isOpen(row, innings, over) {
    if (row.status !== 'live') return false;
    if (innings < row.cur_innings) return false;
    if (innings === row.cur_innings && over <= row.cur_over) return false;
    return true;
  }

  /** The next over a fan can predict, as {innings, over}, or null. */
  static nextOpen(row) {
    if (row.status !== 'live') return null;
    if (row.cur_innings === 0) return { innings: 1, over: 0 };
    const next = row.cur_over + 1;
    if (next < row.max_overs) return { innings: row.cur_innings, over: next };
    if (row.cur_innings === 1) return { innings: 2, over: 0 };
    return null;
  }

  async create(user, matchId, { innings, over, bucket }) {
    if (!BUCKETS.includes(bucket)) throw badRequest(`bucket must be one of ${BUCKETS.join(', ')}`);
    return this.db.tx(async (q) => {
      const { rows } = await q.query(
        'SELECT id, status, cycle, cur_innings, cur_over, max_overs FROM matches WHERE id = $1 FOR SHARE',
        [matchId],
      );
      const row = rows[0];
      if (!row) throw notFound('Match not found');
      if (over >= row.max_overs) throw badRequest(`over must be between 0 and ${row.max_overs - 1}`);
      if (row.status !== 'live') throw conflict('match_not_live', 'Predictions open when the match is live');
      if (!PredictionService.isOpen(row, innings, over)) {
        throw conflict('prediction_locked', `Over ${over + 1} of innings ${innings} has already started; predictions are locked`, {
          nextOpen: PredictionService.nextOpen(row),
        });
      }
      const ins = await q.query(
        `INSERT INTO predictions (match_id, user_id, cycle, innings, over_no, bucket)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (match_id, cycle, user_id, innings, over_no) DO NOTHING
         RETURNING *`,
        [matchId, user.id, row.cycle, innings, over, bucket],
      );
      if (!ins.rows[0]) throw conflict('already_predicted', 'You have already predicted this over');
      return view(ins.rows[0]);
    });
  }

  async mine(userId, matchId, { limit = 50 } = {}) {
    const { rows } = await this.db.query(
      `SELECT * FROM predictions WHERE match_id = $1 AND user_id = $2 ORDER BY id DESC LIMIT $3`,
      [matchId, userId, limit],
    );
    const totals = await this.db.query(
      `SELECT COALESCE(SUM(points), 0)::int AS points, COUNT(*) FILTER (WHERE status = 'scored')::int AS scored,
              COUNT(*) FILTER (WHERE points = ${POINTS_EXACT})::int AS exact
         FROM predictions WHERE match_id = $1 AND user_id = $2`,
      [matchId, userId],
    );
    return { predictions: rows.map(view), totals: totals.rows[0] };
  }

  /** Crowd split for an over: how many fans picked each bucket. */
  async crowd(matchId, cycle, innings, over) {
    const { rows } = await this.db.query(
      `SELECT bucket, COUNT(*)::int AS n FROM predictions
        WHERE match_id = $1 AND cycle = $2 AND innings = $3 AND over_no = $4 GROUP BY bucket`,
      [matchId, cycle, innings, over],
    );
    const counts = Object.fromEntries(BUCKETS.map((b) => [b, 0]));
    for (const r of rows) counts[r.bucket] = r.n;
    return { innings, over, counts, total: Object.values(counts).reduce((a, b) => a + b, 0) };
  }
}

export class LeaderboardService {
  constructor({ db }) {
    this.db = db;
    this.cache = new Map(); // matchId -> { at, rows }
  }

  invalidate(matchId) {
    this.cache.delete(matchId);
  }

  async top(matchId, limit = 50) {
    const hit = this.cache.get(matchId);
    if (hit && Date.now() - hit.at < 15_000 && hit.limit >= limit) return hit.rows.slice(0, limit);
    const { rows } = await this.db.query(
      `SELECT u.id AS user_id, u.name,
              COALESCE(SUM(p.points), 0)::int AS points,
              COUNT(*) FILTER (WHERE p.status = 'scored')::int AS scored,
              COUNT(*) FILTER (WHERE p.points = ${POINTS_EXACT})::int AS exact,
              COUNT(*)::int AS predictions,
              MIN(p.created_at) AS first_at
         FROM predictions p JOIN users u ON u.id = p.user_id
        WHERE p.match_id = $1
        GROUP BY u.id, u.name
        ORDER BY points DESC, exact DESC, first_at ASC, u.id ASC
        LIMIT $2`,
      [matchId, Math.max(limit, 50)],
    );
    // Standard competition ranking: equal points and exact hits share a rank.
    let rank = 0;
    let prev = null;
    const ranked = rows.map((r, i) => {
      if (!prev || prev.points !== r.points || prev.exact !== r.exact) rank = i + 1;
      prev = r;
      return { rank, userId: r.user_id, name: r.name, points: r.points, exact: r.exact, scored: r.scored, predictions: r.predictions };
    });
    this.cache.set(matchId, { at: Date.now(), rows: ranked, limit: Math.max(limit, 50) });
    return ranked.slice(0, limit);
  }

  async me(matchId, userId) {
    const { rows } = await this.db.query(
      `WITH totals AS (
         SELECT user_id, COALESCE(SUM(points), 0)::int AS points,
                COUNT(*) FILTER (WHERE points = ${POINTS_EXACT})::int AS exact,
                COUNT(*)::int AS predictions
           FROM predictions WHERE match_id = $1 GROUP BY user_id)
       SELECT t.*, (SELECT COUNT(*)::int + 1 FROM totals o WHERE o.points > t.points OR (o.points = t.points AND o.exact > t.exact)) AS rank,
              (SELECT COUNT(*)::int FROM totals) AS players
         FROM totals t WHERE t.user_id = $2`,
      [matchId, userId],
    );
    const r = rows[0];
    return r ? { rank: r.rank, points: r.points, exact: r.exact, predictions: r.predictions, players: r.players } : null;
  }
}
