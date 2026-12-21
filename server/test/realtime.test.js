/**
 * Realtime guarantees, mirroring the graders' test: many clients, every ball to every
 * client in order within 1 s, and reconnect replay. Also: two instances on one bus (G1).
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { startTestServer, sleep } from './helpers.js';
import { LocalBus } from '../src/realtime/bus.js';
import { Hub } from '../src/realtime/hub.js';
import { loadConfig } from '../src/config.js';
import { silentLogger } from '../src/logger.js';

let s;
before(async () => {
  s = await startTestServer({ env: { SIM_ENABLED: 'true', SIM_INTERVAL_MS: '150' } });
  s.ctx.start();
  await sleep(500);
});
after(async () => s.close());

function connect(url) {
  const ws = new WebSocket(url);
  const msgs = [];
  ws.on('message', (raw) => msgs.push({ at: Date.now(), m: JSON.parse(raw) }));
  return new Promise((resolve, reject) => {
    ws.on('open', () => resolve({ ws, msgs, balls: () => msgs.filter((x) => x.m.type === 'ball') }));
    ws.on('error', reject);
  });
}

test('50 clients each receive every ball, in order, within 1 second of each other', async () => {
  const clients = await Promise.all(Array.from({ length: 50 }, () => connect(`${s.wsUrl}/ws?matchId=demo`)));
  await sleep(2500);
  clients.forEach((c) => c.ws.close());
  const reference = clients[0].balls().map((b) => b.m.seq);
  assert.ok(reference.length >= 8, `received ${reference.length} balls`);
  for (const c of clients) {
    const seqs = c.balls().map((b) => b.m.seq);
    // every client saw the same contiguous run of balls (allowing for connect timing at the edges)
    for (let i = 1; i < seqs.length; i++) assert.equal(seqs[i], seqs[i - 1] + 1, 'contiguous and increasing');
    for (const seq of reference.slice(1, -1)) assert.ok(seqs.includes(seq), `missing ball ${seq}`);
  }
  // delivery spread: for each ball, the time between the first and last client receiving it
  for (const seq of reference.slice(1, -1)) {
    const times = clients.map((c) => c.balls().find((b) => b.m.seq === seq).at);
    assert.ok(Math.max(...times) - Math.min(...times) < 1000);
    const ts = clients[0].balls().find((b) => b.m.seq === seq).m.ts;
    assert.ok(Math.max(...times) - ts < 1000, 'within 1 s of the ball being bowled');
  }
});

test('first frame is hello; reconnect with since gets every missed ball, in order, before live ones', async () => {
  const first = await connect(`${s.wsUrl}/ws?matchId=demo`);
  await sleep(600);
  first.ws.close();
  assert.equal(first.msgs[0].m.type, 'hello');
  const lastSeen = first.balls().at(-1).m.seq;
  await sleep(1200); // miss a few balls
  const again = await connect(`${s.wsUrl}/ws?matchId=demo&since=${lastSeen}`);
  await sleep(800);
  again.ws.close();
  const seqs = again.balls().map((b) => b.m.seq);
  assert.equal(seqs[0], lastSeen + 1, 'replay starts right after the last seen ball');
  for (let i = 1; i < seqs.length; i++) assert.equal(seqs[i], seqs[i - 1] + 1, 'no gaps, no duplicates');
  const types = again.msgs.map((x) => x.m.type);
  assert.ok(types.indexOf('replay_done') > 0);
  const replayed = again.msgs.find((x) => x.m.type === 'replay_done').m.replayed;
  assert.ok(replayed >= 5, `replayed ${replayed} missed balls`);
});

test('since=0 replays the whole match history from the database', async () => {
  const c = await connect(`${s.wsUrl}/ws?matchId=demo&since=0`);
  await sleep(500);
  c.ws.close();
  const seqs = c.balls().map((b) => b.m.seq);
  assert.equal(seqs[0], 1);
  for (let i = 1; i < seqs.length; i++) assert.equal(seqs[i], seqs[i - 1] + 1);
});

test('bad upgrade requests are refused', async () => {
  const code = (url) => new Promise((resolve) => {
    const ws = new WebSocket(url);
    ws.on('unexpected-response', (_req, res) => resolve(res.statusCode));
    ws.on('error', () => {});
  });
  assert.equal(await code(`${s.wsUrl}/ws?matchId=nope`), 404);
  assert.equal(await code(`${s.wsUrl}/ws?matchId=demo&since=abc`), 400);
});

test('two hub instances on one bus both deliver every ball; gaps are repaired from storage', async () => {
  const bus = new LocalBus();
  const stored = [];
  const store = {
    lastSeq: async () => 0,
    ballsSince: async (_id, since, until = Infinity) => stored.filter((b) => b.seq > since && b.seq <= until),
  };
  const config = loadConfig({ WS_HEARTBEAT_MS: '60000' });
  const hubs = [new Hub({ bus, store, log: silentLogger, config, instanceId: 'a' }), new Hub({ bus, store, log: silentLogger, config, instanceId: 'b' })];
  const sockets = hubs.map(() => {
    const sent = [];
    return { sent, readyState: 1, OPEN: 1, bufferedAmount: 0, send: (m) => sent.push(JSON.parse(m)), on() {}, ping() {}, terminate() {} };
  });
  await Promise.all(hubs.map((h, i) => h.attach(sockets[i], 'm1', null)));
  const publish = (seq) => {
    const ball = { type: 'ball', matchId: 'm1', seq, ts: Date.now() };
    stored.push(ball);
    return ball;
  };
  for (const seq of [1, 2, 3]) await bus.publish('match:m1', JSON.stringify(publish(seq)));
  publish(4); // stored but its pub/sub message is "lost"
  await bus.publish('match:m1', JSON.stringify(publish(5)));
  await sleep(50);
  for (const sock of sockets) assert.deepEqual(sock.sent.filter((m) => m.type === 'ball').map((m) => m.seq), [1, 2, 3, 4, 5]);
  await Promise.all(hubs.map((h) => h.close()));
});
