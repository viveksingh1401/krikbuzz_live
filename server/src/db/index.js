/**
 * Database adapter. Production uses real Postgres (node-postgres pool); local dev and the
 * test-suite use PGlite, which is Postgres compiled to WASM and running in-process. Both
 * run the exact same SQL, so behaviour (constraints, row locks, JSONB) is identical.
 *
 * Interface:
 *   query(sql, params)        -> { rows, rowCount }
 *   tx(async (q) => ...)      -> runs fn inside BEGIN/COMMIT, ROLLBACK on throw
 *   acquireLeaderLock(key)    -> { acquired, release(), onLost(cb) }   (pg advisory lock)
 *   close()
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const SCHEMA = fs.readFileSync(path.join(here, 'schema.sql'), 'utf8');

export async function createDb(config, log) {
  const db = config.databaseUrl ? await createPgDb(config, log) : await createPgliteDb(config, log);
  await db.migrate();
  return db;
}

async function createPgDb(config, log) {
  const { default: pg } = await import('pg');
  // BIGINT (int8) -> JS number. Our ids and seqs stay far below 2^53.
  pg.types.setTypeParser(20, (v) => Number(v));
  const ssl = config.databaseSsl === 'no-verify' ? { rejectUnauthorized: false } : undefined;
  const pool = new pg.Pool({ connectionString: config.databaseUrl, max: config.dbPoolMax, ssl, idleTimeoutMillis: 30_000 });
  pool.on('error', (err) => log.error({ err }, 'postgres pool error'));

  return {
    kind: 'postgres',
    async query(sql, params) {
      return pool.query(sql, params);
    },
    async tx(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const out = await fn({ query: (s, p) => client.query(s, p) });
        await client.query('COMMIT');
        return out;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },
    async migrate() {
      // Serialize concurrent migrations from several instances booting at once.
      const client = await pool.connect();
      try {
        await client.query('SELECT pg_advisory_lock(727001)');
        await client.query(SCHEMA);
      } finally {
        await client.query('SELECT pg_advisory_unlock(727001)').catch(() => {});
        client.release();
      }
    },
    /**
     * Session-level advisory lock held on a dedicated connection. If this instance dies the
     * connection drops, Postgres releases the lock, and another instance takes over.
     */
    async acquireLeaderLock(key) {
      const client = new pg.Client({ connectionString: config.databaseUrl, ssl });
      let lostCb = () => {};
      let released = false;
      try {
        await client.connect();
        const { rows } = await client.query('SELECT pg_try_advisory_lock($1) AS ok', [key]);
        if (!rows[0].ok) {
          await client.end().catch(() => {});
          return { acquired: false, release: async () => {}, onLost: () => {} };
        }
      } catch (err) {
        await client.end().catch(() => {});
        throw err;
      }
      const lost = () => {
        if (!released) {
          released = true;
          lostCb();
        }
      };
      client.on('error', lost);
      client.on('end', lost);
      // keepalive so a dead connection is noticed
      const ping = setInterval(() => client.query('SELECT 1').catch(lost), 10_000);
      ping.unref();
      return {
        acquired: true,
        onLost(cb) {
          lostCb = cb;
        },
        async release() {
          released = true;
          clearInterval(ping);
          await client.end().catch(() => {});
        },
      };
    },
    async close() {
      await pool.end();
    },
  };
}

async function createPgliteDb(config, log) {
  const { PGlite } = await import('@electric-sql/pglite');
  const memory = config.pgliteDir === 'memory';
  if (!memory) fs.mkdirSync(config.pgliteDir, { recursive: true });
  const pglite = memory ? new PGlite() : new PGlite(config.pgliteDir);
  await pglite.waitReady;
  log.info({ dir: memory ? 'memory' : config.pgliteDir }, 'using embedded PGlite (set DATABASE_URL for Postgres)');

  // int8 parser so BIGINT columns come back as numbers, as with pg above.
  const parsers = { 20: (v) => Number(v) };
  const wrap = (r) => ({ rows: r.rows, rowCount: r.affectedRows ?? r.rows.length });

  return {
    kind: 'pglite',
    async query(sql, params) {
      return wrap(await pglite.query(sql, params, { parsers }));
    },
    async tx(fn) {
      return pglite.transaction(async (t) => fn({ query: async (s, p) => wrap(await t.query(s, p, { parsers })) }));
    },
    async migrate() {
      await pglite.exec(SCHEMA);
    },
    async acquireLeaderLock() {
      // Single process owns the embedded database, so it is always the leader.
      return { acquired: true, onLost: () => {}, release: async () => {} };
    },
    async close() {
      await pglite.close();
    },
  };
}
