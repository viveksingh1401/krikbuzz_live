#!/usr/bin/env node
/**
 * WebSocket load test, the same shape as the graders' test: N fans on one match.
 *
 *   node scripts/ws-loadtest.js [--url http://localhost:8080] [--clients 50] [--seconds 30]
 *                               [--match demo] [--drop 10]
 *
 * Checks, per client:
 *   - every ball arrives exactly once, seq strictly increasing with no gaps
 *   - fan-out latency (server bowl time -> client receive), corrected for clock skew
 *     using the hello frame's serverTime
 *   - reconnect: `--drop` clients disconnect halfway, wait ~2 balls, reconnect with
 *     ?since=<last seq> and must receive the missed balls, in order, before live ones
 * Exit code 1 if any check fails or p95 latency is over 1000 ms.
 * Uses only Node 22 built-ins (fetch, WebSocket).
 */
const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, arr) => (a.startsWith('--') ? [...acc, [a.slice(2), arr[i + 1] && !arr[i + 1].startsWith('--') ? arr[i + 1] : 'true']] : acc), []),
);
const base = (args.url || process.env.BASE_URL || 'http://localhost:8080').replace(/\/$/, '');
const N = Number(args.clients ?? 50);
const SECONDS = Number(args.seconds ?? 30);
const MATCH = args.match ?? 'demo';
const DROP = Math.min(N, Number(args.drop ?? Math.ceil(N / 5)));
const wsBase = base.replace(/^http/, 'ws');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (typeof WebSocket === 'undefined') {
  console.error('Needs Node 22+ (global WebSocket).');
  process.exit(2);
}

const pct = (arr, p) => {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
};

class Fan {
  constructor(i) {
    this.i = i;
    this.seqs = [];
    this.latencies = [];
    this.errors = [];
    this.offset = 0; // serverTime - localTime
    this.connects = 0;
    this.replayed = 0;
    this.replayPhase = false;
  }
  connect(since) {
    return new Promise((resolve, reject) => {
      const url = `${wsBase}/ws?matchId=${encodeURIComponent(MATCH)}${since != null ? `&since=${since}` : ''}`;
      const ws = new WebSocket(url);
      this.ws = ws;
      this.replayPhase = since != null;
      const t = setTimeout(() => reject(new Error(`fan ${this.i}: connect timeout`)), 10000);
      ws.onopen = () => {
        clearTimeout(t);
        this.connects++;
        resolve();
      };
      ws.onerror = () => {
        clearTimeout(t);
        reject(new Error(`fan ${this.i}: socket error`));
      };
      ws.onmessage = (ev) => this.onMessage(ev.data, Date.now());
    });
  }
  onMessage(raw, now) {
    let m;
    try {
      m = JSON.parse(raw);
    } catch {
      this.errors.push('non-JSON frame');
      return;
    }
    if (m.type === 'hello') {
      this.offset = m.serverTime - now;
      return;
    }
    if (m.type === 'replay_done') {
      this.replayPhase = false;
      return;
    }
    if (m.type !== 'ball') return;
    if (!Number.isInteger(m.seq)) this.errors.push('ball without integer seq');
    const prev = this.seqs[this.seqs.length - 1];
    if (prev != null && m.seq <= prev) this.errors.push(`out of order/duplicate: ${m.seq} after ${prev}`);
    else if (prev != null && m.seq !== prev + 1) this.errors.push(`gap: ${prev} -> ${m.seq}`);
    this.seqs.push(m.seq);
    if (this.replayPhase) this.replayed++;
    else if (m.ts) this.latencies.push(Math.max(0, now + this.offset - m.ts));
  }
  close() {
    try {
      this.ws?.close();
    } catch {}
  }
}

async function main() {
  const health = await fetch(`${base}/api/health`).then((r) => r.json()).catch((e) => ({ error: e.message }));
  if (health.status !== 'ok') throw new Error(`health check failed: ${JSON.stringify(health)}`);
  console.log(`Krikbuzz WS load test: ${N} clients on "${MATCH}" at ${wsBase}, ${SECONDS}s, ${DROP} reconnecting halfway`);

  const fans = Array.from({ length: N }, (_, i) => new Fan(i));
  const t0 = Date.now();
  const results = await Promise.allSettled(fans.map((f) => f.connect()));
  const failed = results.filter((r) => r.status === 'rejected');
  console.log(`connected ${N - failed.length}/${N} in ${Date.now() - t0} ms`);
  if (failed.length) failed.slice(0, 3).forEach((r) => console.log('  ', r.reason.message));

  await sleep((SECONDS * 1000) / 2);

  // Reconnect check: drop some fans, let balls pass, come back with ?since=.
  const dropped = fans.slice(0, DROP);
  const resumeFrom = dropped.map((f) => f.seqs[f.seqs.length - 1] ?? 0);
  dropped.forEach((f) => f.close());
  await sleep(6000);
  await Promise.all(dropped.map((f, k) => f.connect(resumeFrom[k]).catch((e) => f.errors.push(e.message))));

  await sleep((SECONDS * 1000) / 2);
  fans.forEach((f) => f.close());

  // ---- report ----
  const lat = fans.flatMap((f) => f.latencies);
  const counts = fans.map((f) => f.seqs.length);
  const errs = fans.flatMap((f) => f.errors.map((e) => `fan ${f.i}: ${e}`));
  const replayed = dropped.reduce((s, f) => s + f.replayed, 0);
  // Every fan connected at the same time should have the same last seq (within one ball).
  const lastSeqs = fans.map((f) => f.seqs[f.seqs.length - 1] ?? -1);
  const spread = Math.max(...lastSeqs) - Math.min(...lastSeqs);

  const p50 = pct(lat, 50);
  const p95 = pct(lat, 95);
  const p99 = pct(lat, 99);
  console.log(`balls received per client: min ${Math.min(...counts)}, max ${Math.max(...counts)}`);
  console.log(`fan-out latency (ms): p50 ${p50} · p95 ${p95} · p99 ${p99} · max ${lat.length ? Math.max(...lat) : null} (${lat.length} samples)`);
  console.log(`reconnects: ${DROP} clients replayed ${replayed} missed balls in total`);
  console.log(`final seq spread across clients: ${spread}`);
  const problems = [...errs];
  if (failed.length) problems.push(`${failed.length} clients failed to connect`);
  if (Math.min(...counts) === 0) problems.push('a client received no balls');
  if (p95 != null && p95 > 1000) problems.push(`p95 latency ${p95} ms > 1000 ms`);
  if (DROP && replayed === 0) problems.push('reconnecting clients replayed no missed balls');
  if (spread > 1) problems.push(`clients disagree on the last ball (spread ${spread})`);
  if (problems.length) {
    console.log(`\nFAIL (${problems.length})`);
    problems.slice(0, 20).forEach((p) => console.log(' -', p));
    process.exit(1);
  }
  console.log('\nPASS: every client got every ball once, in order; reconnects caught up before going live.');
  process.exit(0);
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
