/**
 * MatchService: the single path by which a ball enters the system.
 *
 *   bowl(matchId)
 *     BEGIN
 *       SELECT ... FROM matches WHERE id = $1 FOR UPDATE      -- serializes all writers
 *       rebuild state from stored balls if our cache is stale  -- any instance can bowl
 *       decide next delivery (simulator) and stamp it (engine)
 *       INSERT ball with seq = last_seq + 1
 *       UPDATE matches (last_seq, current innings/over, status)
 *       score predictions if the over closed; void unplayed overs if the innings ended
 *     COMMIT
 *     publish ball (+ over/innings events) on the bus -> every instance -> every socket
 *     emit 'ball' locally for async work (AI commentary, push, innings summary)
 *
 * The live feed never waits for AI: commentary is generated after publish and follows
 * as its own message.
 */
import { EventEmitter } from 'node:events';
import { createMatch, applyDelivery, matchView, scoreSummary } from '@krikbuzz/shared/cricket';
import { nextDelivery, newCycleMeta, publicMeta, teamNames } from '../sim/simulator.js';
import { matchChannel } from '../realtime/bus.js';
import { scoreOver, voidUnplayed } from './predictions.js';
import { notFound, conflict, badRequest } from '../http/errors.js';

const ROW_COLS = `id, title, status, loop, sim_running, sim_interval_ms, max_overs, cycle, cycle_start_seq, last_seq,
                  cur_innings, cur_over, meta, result, created_at, updated_at`;

export function ballFromRow(r) {
  const b = typeof r.data === 'string' ? JSON.parse(r.data) : r.data;
  return { ...b, commentary: r.commentary ?? b.commentary ?? null, commentarySource: r.commentary_source ?? b.commentarySource ?? null };
}

export class MatchService {
  constructor({ db, bus, log, config, rng = Math.random }) {
    this.db = db;
    this.bus = bus;
    this.log = log;
    this.config = config;
    this.rng = rng;
    this.events = new EventEmitter();
    this.events.setMaxListeners(50);
    this.states = new Map(); // matchId -> { cycle, match, meta }
    this.known = new Map(); // matchId -> row (light cache for existence checks)
    // Keep every instance's in-memory scorecard warm from the bus, so reads never rebuild.
    this.unsubscribe = bus.subscribe((channel, raw) => this.#onBus(channel, raw));
  }

  // ---------- reads ----------

  async getRow(matchId, q = this.db) {
    const { rows } = await q.query(`SELECT ${ROW_COLS} FROM matches WHERE id = $1`, [matchId]);
    if (rows[0]) this.known.set(matchId, rows[0]);
    return rows[0] ?? null;
  }

  async exists(matchId) {
    if (this.known.has(matchId)) return true;
    return Boolean(await this.getRow(matchId));
  }

  async lastSeq(matchId) {
    const { rows } = await this.db.query('SELECT last_seq FROM matches WHERE id = $1', [matchId]);
    return rows[0] ? Number(rows[0].last_seq) : null;
  }

  async ballsSince(matchId, since, until = null, limit = null) {
    const params = [matchId, since];
    let sql = 'SELECT data, commentary, commentary_source FROM balls WHERE match_id = $1 AND seq > $2';
    if (until != null) {
      params.push(until);
      sql += ` AND seq <= $${params.length}`;
    }
    sql += ' ORDER BY seq ASC';
    if (limit != null) {
      params.push(limit);
      sql += ` LIMIT $${params.length}`;
    }
    const { rows } = await this.db.query(sql, params);
    return rows.map(ballFromRow);
  }

  async cycleBalls(matchId, cycle, q = this.db) {
    const { rows } = await q.query('SELECT data, commentary, commentary_source FROM balls WHERE match_id = $1 AND cycle = $2 ORDER BY seq', [matchId, cycle]);
    return rows.map(ballFromRow);
  }

  #rebuild(row, balls) {
    const match = createMatch({ matchId: row.id, cycle: row.cycle, maxOvers: row.max_overs, teams: teamNames(row.meta) });
    for (const b of balls) {
      applyDelivery(match, b);
      match.lastSeq = b.seq;
    }
    if (!balls.length) match.lastSeq = Number(row.last_seq);
    return match;
  }

  /** Current-cycle state, from cache when fresh. */
  async state(matchId, q = this.db, row = null) {
    row = row ?? (await this.getRow(matchId, q));
    if (!row) throw notFound('Match not found');
    const cached = this.states.get(matchId);
    if (cached && cached.cycle === row.cycle && cached.match.lastSeq === Number(row.last_seq)) return { row, ...cached };
    const balls = row.cycle > 0 ? await this.cycleBalls(matchId, row.cycle, q) : [];
    const match = this.#rebuild(row, balls);
    match.lastSeq = Number(row.last_seq);
    const entry = { cycle: row.cycle, match, meta: row.meta };
    this.states.set(matchId, entry);
    return { row, ...entry };
  }

  summary(row, state) {
    const meta = row.meta ?? {};
    return {
      id: row.id,
      title: row.title,
      status: row.status,
      cycle: row.cycle,
      matchNo: meta.matchNo ?? row.cycle,
      lastSeq: Number(row.last_seq),
      maxOvers: row.max_overs,
      loop: row.loop,
      venue: meta.venue ?? null,
      teams: meta.teams ? Object.values(meta.teams).map((t) => ({ code: t.code, name: t.name, color: t.color })) : [],
      battingFirst: meta.battingFirst ?? null,
      current: state ? scoreSummary(state.match) : null,
      innings: state ? state.match.innings.map((i) => ({ number: i.number, battingTeam: i.battingTeam, runs: i.runs, wickets: i.wickets, overs: `${Math.floor(i.legalBalls / 6)}.${i.legalBalls % 6}` })) : [],
      result: row.result ?? null,
    };
  }

  async list() {
    const { rows } = await this.db.query(`SELECT ${ROW_COLS} FROM matches ORDER BY (status = 'live') DESC, updated_at DESC LIMIT 50`);
    const out = [];
    for (const row of rows) {
      let st = null;
      try {
        st = await this.state(row.id, this.db, row);
      } catch {
        /* show the row anyway */
      }
      out.push(this.summary(row, st));
    }
    return out;
  }

  async details(matchId) {
    const st = await this.state(matchId);
    const { row, match } = st;
    return {
      ...this.summary(row, st),
      cycleStartSeq: Number(row.cycle_start_seq),
      meta: publicMeta(row.meta),
      sim: { running: row.sim_running, intervalMs: row.sim_interval_ms },
      scorecard: matchView(match),
      prediction: { current: { innings: row.cur_innings, over: row.cur_over } },
    };
  }

  // ---------- writes ----------

  async ensureMatch({ id, title, loop = false, simRunning = false, intervalMs, maxOvers }) {
    await this.db.query(
      `INSERT INTO matches (id, title, loop, sim_running, sim_interval_ms, max_overs)
       VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (id) DO NOTHING`,
      [id, title, loop, simRunning, intervalMs, maxOvers],
    );
    return this.getRow(id);
  }

  async ensureDemo() {
    const { demoMatchId, intervalMs, overs } = this.config.sim;
    await this.ensureMatch({ id: demoMatchId, title: 'Krikbuzz Premier League (live demo)', loop: true, simRunning: this.config.sim.enabled, intervalMs, maxOvers: overs });
    // Config wins for the demo's cadence; its format only changes at a cycle boundary.
    await this.db.query('UPDATE matches SET sim_interval_ms = $2, sim_running = $3 WHERE id = $1', [demoMatchId, intervalMs, this.config.sim.enabled]);
    await this.db.query(`UPDATE matches SET max_overs = $2 WHERE id = $1 AND (status <> 'live' OR cycle = 0)`, [demoMatchId, overs]);
  }

  async create({ id, title, teams, overs = 20, loop = false }) {
    const slug = id ?? `m${Date.now().toString(36)}`;
    if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(slug)) throw badRequest('id must be lowercase letters, digits and dashes');
    const { rows } = await this.db.query(
      `INSERT INTO matches (id, title, loop, max_overs, sim_interval_ms, meta)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb) ON CONFLICT (id) DO NOTHING RETURNING id`,
      [slug, title ?? 'Exhibition match', loop, overs, this.config.sim.intervalMs, JSON.stringify(teams ? { requestedTeams: teams } : {})],
    );
    if (!rows[0]) throw conflict('match_exists', 'A match with this id already exists');
    return this.details(slug);
  }

  async setSim(matchId, { running, intervalMs }) {
    const sets = [];
    const params = [matchId];
    if (running != null) {
      params.push(running);
      sets.push(`sim_running = $${params.length}`);
    }
    if (intervalMs != null) {
      params.push(Math.max(200, Math.min(3000, intervalMs)));
      sets.push(`sim_interval_ms = $${params.length}`);
    }
    if (!sets.length) return this.getRow(matchId);
    const { rows } = await this.db.query(`UPDATE matches SET ${sets.join(', ')}, updated_at = now() WHERE id = $1 RETURNING ${ROW_COLS}`, params);
    if (!rows[0]) throw notFound('Match not found');
    await this.publish(matchId, { type: 'sim_state', matchId, running: rows[0].sim_running, intervalMs: rows[0].sim_interval_ms });
    return rows[0];
  }

  /** End the current cycle now; the next ball starts a fresh match. */
  async restart(matchId) {
    await this.db.tx(async (q) => {
      const { rows } = await q.query(`SELECT ${ROW_COLS} FROM matches WHERE id = $1 FOR UPDATE`, [matchId]);
      const row = rows[0];
      if (!row) throw notFound('Match not found');
      if (row.cycle > 0) await voidUnplayed(q, { matchId, cycle: row.cycle });
      await q.query(`UPDATE matches SET status = 'scheduled', updated_at = now() WHERE id = $1`, [matchId]);
    });
    this.states.delete(matchId);
  }

  async publish(matchId, obj) {
    await this.bus.publish(matchChannel(matchId), JSON.stringify(obj));
  }

  /**
   * Bowl the next ball of a match. `forced` scripts the outcome (admin tooling).
   * Returns the stored ball.
   */
  async bowl(matchId, { forced = null } = {}) {
    const out = await this.db.tx(async (q) => {
      const { rows } = await q.query(`SELECT ${ROW_COLS} FROM matches WHERE id = $1 FOR UPDATE`, [matchId]);
      let row = rows[0];
      if (!row) throw notFound('Match not found');
      const pre = [];

      let entry;
      const needsNewCycle = row.status === 'scheduled' || row.cycle === 0 || (row.status === 'completed' && row.loop);
      if (row.status === 'completed' && !needsNewCycle) throw conflict('match_completed', 'This match has finished');

      if (needsNewCycle) {
        const cycle = row.cycle + 1;
        const meta = newCycleMeta({ cycle, maxOvers: row.max_overs, rng: this.rng, previous: row.meta, teams: row.meta?.requestedTeams ?? null });
        const startSeq = Number(row.last_seq) + 1;
        const upd = await q.query(
          `UPDATE matches SET cycle = $2, meta = $3::jsonb, status = 'live', result = NULL, cur_innings = 0, cur_over = -1,
                  cycle_start_seq = $4, title = CASE WHEN loop THEN title ELSE $5 END, updated_at = now()
            WHERE id = $1 RETURNING ${ROW_COLS}`,
          [matchId, cycle, JSON.stringify(meta), startSeq, meta.title],
        );
        row = upd.rows[0];
        entry = { cycle, meta, match: createMatch({ matchId, cycle, maxOvers: row.max_overs, teams: teamNames(meta) }) };
        entry.match.lastSeq = Number(row.last_seq);
        pre.push({ type: 'match_start', matchId, cycle, cycleStartSeq: startSeq, meta: publicMeta(meta) });
      } else {
        const cached = this.states.get(matchId);
        if (cached && cached.cycle === row.cycle && cached.match.lastSeq === Number(row.last_seq)) {
          entry = { ...cached, match: structuredClone(cached.match) };
        } else {
          const balls = await this.cycleBalls(matchId, row.cycle, q);
          entry = { cycle: row.cycle, meta: row.meta, match: this.#rebuild(row, balls) };
          entry.match.lastSeq = Number(row.last_seq);
        }
      }

      const { match, meta } = entry;
      const delivery = nextDelivery(match, meta, this.rng, forced);
      const snap = applyDelivery(match, delivery);
      const seq = Number(row.last_seq) + 1;
      match.lastSeq = seq;
      const now = Date.now();
      const { next, ...snapFields } = snap;
      const ball = {
        type: 'ball',
        matchId,
        seq,
        cycle: row.cycle,
        ts: now,
        ...delivery,
        ...snapFields,
        next,
        commentary: null,
        commentarySource: null,
      };

      await q.query(
        `INSERT INTO balls (match_id, seq, cycle, innings, over_no, data) VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
        [matchId, seq, row.cycle, snap.innings, snap.over, JSON.stringify(ball)],
      );

      const post = [];
      if (snap.overClosed) {
        const r = await scoreOver(q, { matchId, cycle: row.cycle, innings: snap.innings, over: snap.over, runs: snap.overRuns });
        post.push({ type: 'over_complete', matchId, cycle: row.cycle, innings: snap.innings, over: snap.over, runs: snap.overRuns, bucket: r.bucket, scored: r.scored, winners: r.winners });
      }
      if (snap.inningsEnd) {
        await voidUnplayed(q, { matchId, cycle: row.cycle, innings: snap.innings, afterOver: snap.over });
        post.push({ type: 'innings_end', matchId, cycle: row.cycle, innings: snap.innings, reason: snap.endReason, score: snap.score });
      }
      if (snap.matchEnd) {
        await voidUnplayed(q, { matchId, cycle: row.cycle });
        await q.query(
          `INSERT INTO match_results (match_id, cycle, meta, result) VALUES ($1, $2, $3::jsonb, $4::jsonb)
           ON CONFLICT (match_id, cycle) DO UPDATE SET result = EXCLUDED.result`,
          [matchId, row.cycle, JSON.stringify(publicMeta(meta)), JSON.stringify(match.result)],
        );
        post.push({ type: 'match_end', matchId, cycle: row.cycle, result: match.result });
      }

      // After an innings break the "current over" pointer moves to the next innings.
      const curInnings = snap.inningsEnd && snap.innings === 1 ? 1 : snap.innings;
      const curOver = snap.over;
      await q.query(
        `UPDATE matches SET last_seq = $2, cur_innings = $3, cur_over = $4, status = $5, result = $6::jsonb,
                sim_running = CASE WHEN $7 AND NOT loop THEN false ELSE sim_running END, updated_at = now()
          WHERE id = $1`,
        [matchId, seq, curInnings, curOver, snap.matchEnd ? 'completed' : 'live', snap.matchEnd ? JSON.stringify(match.result) : null, snap.matchEnd],
      );
      return { ball, entry, pre, post, snap, row };
    });

    this.states.set(matchId, out.entry);
    this.known.delete(matchId);
    for (const e of out.pre) await this.publish(matchId, e);
    await this.publish(matchId, out.ball);
    for (const e of out.post) await this.publish(matchId, e);
    this.events.emit('ball', { ball: out.ball, snap: out.snap, match: out.entry.match, meta: out.entry.meta, matchId });
    for (const e of out.post) this.events.emit(e.type, { ...e, match: out.entry.match, meta: out.entry.meta });
    return out.ball;
  }

  /** Persist a commentary line and broadcast it. */
  async setCommentary(matchId, seq, text, source) {
    await this.db.query('UPDATE balls SET commentary = $3, commentary_source = $4 WHERE match_id = $1 AND seq = $2', [matchId, seq, text, source]);
    await this.publish(matchId, { type: 'commentary', matchId, seq, text, source });
  }

  #onBus(channel, raw) {
    if (!channel.startsWith('match:')) return;
    if (!raw.startsWith('{"type":"ball"')) return; // cheap filter; balls are serialized with type first
    const matchId = channel.slice(6);
    const cached = this.states.get(matchId);
    if (!cached) return;
    let ball;
    try {
      ball = JSON.parse(raw);
    } catch {
      return;
    }
    if (ball.cycle !== cached.cycle || ball.seq !== cached.match.lastSeq + 1) return; // stale: rebuild lazily on next read
    try {
      applyDelivery(cached.match, ball);
      cached.match.lastSeq = ball.seq;
    } catch {
      this.states.delete(matchId);
    }
  }

  close() {
    this.unsubscribe();
  }
}
