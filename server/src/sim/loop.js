/**
 * Drives every match whose sim is switched on. Only the leader instance runs it: leadership
 * is a Postgres advisory lock held on a dedicated connection, so when the leader dies its
 * connection drops, the lock frees, and another instance takes over within a few seconds.
 * Ball state lives in Postgres, so the new leader continues from the exact same seq.
 */
const LEADER_LOCK_KEY = 727_002;

export class SimLoop {
  constructor({ db, matches, log, pollMs = 2000 }) {
    this.db = db;
    this.matches = matches;
    this.log = log;
    this.pollMs = pollMs;
    this.leader = null;
    this.loops = new Map(); // matchId -> { stop }
    this.stopped = false;
    this.ballsBowled = 0;
  }

  get isLeader() {
    return Boolean(this.leader);
  }

  start() {
    this.#tick();
    this.timer = setInterval(() => this.#tick(), this.pollMs);
    this.timer.unref?.();
  }

  async #tick() {
    if (this.stopped || this.ticking) return;
    this.ticking = true;
    try {
      if (!this.leader) {
        const lock = await this.db.acquireLeaderLock(LEADER_LOCK_KEY);
        if (lock.acquired) {
          this.leader = lock;
          this.log.info('this instance is now the simulator leader');
          lock.onLost(() => {
            this.log.warn('lost simulator leadership');
            this.leader = null;
            this.#stopAll();
          });
        }
      }
      if (!this.leader) return;
      const { rows } = await this.db.query('SELECT id FROM matches WHERE sim_running = true');
      const want = new Set(rows.map((r) => r.id));
      for (const id of want) if (!this.loops.has(id)) this.#run(id);
      for (const [id, l] of this.loops) if (!want.has(id)) l.stop();
    } catch (err) {
      this.log.warn({ err: err.message }, 'sim tick failed');
    } finally {
      this.ticking = false;
    }
  }

  #run(matchId) {
    let stopped = false;
    let timer = null;
    const handle = {
      stop: () => {
        stopped = true;
        clearTimeout(timer);
        this.loops.delete(matchId);
      },
    };
    this.loops.set(matchId, handle);
    const step = async () => {
      if (stopped || this.stopped || !this.leader) return handle.stop();
      const started = Date.now();
      let interval = 2500;
      try {
        const row = await this.matches.getRow(matchId);
        if (!row?.sim_running) return handle.stop();
        interval = row.sim_interval_ms;
        await this.matches.bowl(matchId);
        this.ballsBowled++;
      } catch (err) {
        this.log.warn({ err: err.message, matchId }, 'bowl failed');
      }
      // Fixed cadence: the next ball is due `interval` after this one started.
      timer = setTimeout(step, Math.max(0, interval - (Date.now() - started)));
    };
    step();
  }

  #stopAll() {
    for (const l of [...this.loops.values()]) l.stop();
  }

  async stop() {
    this.stopped = true;
    clearInterval(this.timer);
    this.#stopAll();
    if (this.leader) await this.leader.release();
    this.leader = null;
  }
}
