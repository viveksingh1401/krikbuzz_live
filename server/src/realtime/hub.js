/**
 * WebSocket hub: one per instance. Fans every match event out to the sockets connected
 * to this instance, and replays missed balls to reconnecting fans.
 *
 * Reconnect guarantee ("missed balls, in order, before live ones"):
 *   1. The socket joins the room first, in "replaying" mode: live events are queued.
 *   2. Missed balls (seq > since) are read from the in-memory ring buffer, or from
 *      Postgres if the fan has been away longer than the ring covers, and sent in order.
 *   3. The queue is drained, skipping any ball already sent (dedupe by seq).
 *   4. The socket switches to live mode.
 * Because the socket joins before the read, every ball lands in the read or the queue
 * (or both, deduped), never in neither.
 *
 * Ordering across instances: each room tracks the last seq it delivered. A ball that
 * arrives with a gap (a lost pub/sub message) triggers a fetch of the missing balls from
 * Postgres before delivery; a duplicate or older seq is dropped.
 */
import { WebSocketServer } from 'ws';
import { matchChannel } from './bus.js';

const PRESENCE_INTERVAL_MS = 5000;
const PRESENCE_TTL_MS = 15_000;

export class Hub {
  /**
   * @param {object} o
   * @param {{subscribe:Function,publish:Function}} o.bus
   * @param {{lastSeq:(id:string)=>Promise<number|null>, ballsSince:(id:string, since:number, until?:number)=>Promise<object[]>}} o.store
   */
  constructor({ bus, store, log, config, instanceId }) {
    this.bus = bus;
    this.store = store;
    this.log = log;
    this.instanceId = instanceId;
    this.ringSize = config.ws.replayBufferSize;
    this.maxBuffered = config.ws.maxBufferedBytes;
    this.heartbeatMs = config.ws.heartbeatMs;
    this.rooms = new Map();
    this.presence = new Map(); // instanceId -> { counts, at }
    this.lastPresence = new Map(); // matchId -> watching count last broadcast
    this.metrics = { connections: 0, totalConnections: 0, replays: 0, replayedBalls: 0, dbReplays: 0, gapFills: 0, slowConsumersDropped: 0, fanoutMs: [] };
    this.wss = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 4096, clientTracking: false });
    this.unsubscribe = bus.subscribe((channel, raw) => this.#onBus(channel, raw));
    this.timers = [
      setInterval(() => this.#heartbeat(), this.heartbeatMs),
      setInterval(() => this.#publishPresence(), PRESENCE_INTERVAL_MS),
    ];
    this.timers.forEach((t) => t.unref());
  }

  /** Handle an HTTP upgrade already validated by the caller. */
  handleUpgrade(req, socket, head, { matchId, since }) {
    this.wss.handleUpgrade(req, socket, head, (ws) => {
      this.attach(ws, matchId, since).catch((err) => {
        this.log.warn({ err: err.message, matchId }, 'ws attach failed');
        try {
          ws.close(1011, 'replay failed');
        } catch {
          /* ignore */
        }
      });
    });
  }

  #room(matchId) {
    let room = this.rooms.get(matchId);
    if (!room) {
      room = { matchId, clients: new Set(), ring: [], lastSeq: null, chain: Promise.resolve() };
      // Learn where the match is, so the first live ball can be gap-checked.
      room.chain = room.chain.then(async () => {
        if (room.lastSeq == null) room.lastSeq = (await this.store.lastSeq(matchId)) ?? 0;
      }).catch(() => {});
      this.rooms.set(matchId, room);
    }
    return room;
  }

  watching(matchId) {
    let total = 0;
    const now = Date.now();
    for (const [id, p] of this.presence) {
      if (id === this.instanceId) continue;
      if (now - p.at < PRESENCE_TTL_MS) total += p.counts[matchId] ?? 0;
    }
    return total + (this.rooms.get(matchId)?.clients.size ?? 0);
  }

  async attach(ws, matchId, since) {
    const room = this.#room(matchId);
    // Every socket starts in "replaying" mode so nothing is sent before the hello frame.
    const client = { ws, matchId, replaying: true, queue: [], lastSent: since ?? 0, alive: true };
    room.clients.add(client);
    this.metrics.connections++;
    this.metrics.totalConnections++;
    ws.on('pong', () => (client.alive = true));
    ws.on('close', () => {
      room.clients.delete(client);
      this.metrics.connections--;
    });
    ws.on('error', () => {});
    ws.on('message', (data) => this.#onClientMessage(client, data));

    // Wait for anything already being processed for this room, so lastSeq is known.
    await room.chain;
    const lastSeq = room.lastSeq ?? (await this.store.lastSeq(matchId)) ?? 0;
    this.#send(client, JSON.stringify({ type: 'hello', matchId, lastSeq, since: since ?? null, instance: this.instanceId, serverTime: Date.now(), watching: this.watching(matchId) }));

    let replayed = 0;
    if (since == null) {
    client.lastSent = lastSeq;
    } else {
    this.metrics.replays++;
     for (;;) {
        const page = await this.#ballsSince(room, client.lastSent);
    if (!page.length) break;
    for (const ball of page) {
      await this.#waitForRoom(ws);
      if (ws.readyState !== ws.OPEN) return;
      if (ball.seq <= client.lastSent) continue;
      this.#send(client, JSON.stringify(ball));
      client.lastSent = ball.seq;
      replayed++;
      this.metrics.replayedBalls++;
    }
  }
}
    // Drain what arrived live while we were replaying.
    while (client.queue.length) {
      const m = client.queue.shift();
      if (m.seq != null && m.isBall) {
        if (m.seq <= client.lastSent) continue;
        client.lastSent = m.seq;
      }
      this.#send(client, m.raw);
    }
    client.replaying = false;
    if (since != null) this.#send(client, JSON.stringify({ type: 'replay_done', lastSeq: client.lastSent, replayed: replayed }));
  }

  /** Balls after `since`, from the ring if it covers the range, else from Postgres. */
  async #ballsSince(room, since) {
    const ring = room.ring;
    if (ring.length && ring[0].seq <= since + 1) {
      return ring.filter((e) => e.seq > since).map((e) => e.ball);
    }
    this.metrics.dbReplays++;
     return this.store.ballsSince(room.matchId, since, null, 500);
  }
  async #waitForRoom(ws) {
  const deadline = Date.now() + 30_000;
  while (ws.readyState === ws.OPEN && ws.bufferedAmount > 256_000) {
    if (Date.now() > deadline) return ws.terminate();
    await new Promise((r) => setTimeout(r, 20));
  }
}

  #onClientMessage(client, data) {
    let msg;
    try {
      msg = JSON.parse(String(data));
    } catch {
      return;
    }
    if (msg?.type === 'ping') this.#send(client, JSON.stringify({ type: 'pong', t: msg.t ?? null, serverTime: Date.now() }));
  }

  #onBus(channel, raw) {
    if (channel === 'presence') return this.#onPresence(raw);
    if (!channel.startsWith('match:')) return;
    const matchId = channel.slice(6);
    const room = this.rooms.get(matchId);
    if (!room) return; // nobody here watches this match
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    // Serialize per room so balls are delivered strictly in seq order.
    room.chain = room.chain
      .then(() => (msg.type === 'ball' ? this.#onBall(room, msg, raw) : this.#onEvent(room, msg, raw)))
      .catch((err) => this.log.warn({ err: err.message, matchId }, 'room processing failed'));
  }

  async #onBall(room, ball, raw) {
    if (room.lastSeq != null) {
      if (ball.seq <= room.lastSeq) return; // duplicate
      if (ball.seq > room.lastSeq + 1) {
        this.metrics.gapFills++;
        const missing = await this.store.ballsSince(room.matchId, room.lastSeq, ball.seq - 1);
        for (const m of missing) this.#deliverBall(room, m, JSON.stringify(m));
      }
    }
    this.#deliverBall(room, ball, raw);
  }

  #deliverBall(room, ball, raw) {
    if (room.lastSeq != null && ball.seq <= room.lastSeq) return;
    room.lastSeq = ball.seq;
    room.ring.push({ seq: ball.seq, ball });
    if (room.ring.length > this.ringSize) room.ring.splice(0, room.ring.length - this.ringSize);
    this.#broadcast(room, raw, ball.seq, true);
    if (ball.ts) {
      const ms = Date.now() - ball.ts;
      const arr = this.metrics.fanoutMs;
      arr.push(ms);
      if (arr.length > 500) arr.shift();
    }
  }

  #onEvent(room, msg, raw) {
    if (msg.type === 'commentary') {
      // Keep the ring in sync so replays include the commentary line.
      const entry = room.ring.find((e) => e.seq === msg.seq);
      if (entry) entry.ball = { ...entry.ball, commentary: msg.text, commentarySource: msg.source };
    }
    if (msg.type === 'match_reset') room.ring = [];
    this.#broadcast(room, raw, null, false);
  }

  #broadcast(room, raw, seq, isBall) {
    for (const client of room.clients) {
      if (client.replaying) {
        client.queue.push({ raw, seq, isBall });
        continue;
      }
      if (isBall) {
        if (seq <= client.lastSent) continue;
        client.lastSent = seq;
      }
      this.#send(client, raw);
    }
  }

  #send(client, raw) {
    const ws = client.ws;
    if (ws.readyState !== ws.OPEN) return;
    // A fan whose socket cannot keep up is cut loose; their client reconnects with
    // its last seq and catches up via replay, instead of stalling everyone else.
    if (ws.bufferedAmount > this.maxBuffered) {
      this.metrics.slowConsumersDropped++;
      ws.terminate();
      return;
    }
    ws.send(raw);
  }

  /** Send a one-off event to everyone on this instance watching a match (no bus). */
  localBroadcast(matchId, obj) {
    const room = this.rooms.get(matchId);
    if (room) this.#broadcast(room, JSON.stringify(obj), null, false);
  }

  #heartbeat() {
    for (const room of this.rooms.values()) {
      for (const c of room.clients) {
        if (!c.alive) {
          c.ws.terminate();
          continue;
        }
        c.alive = false;
        try {
          c.ws.ping();
        } catch {
          /* ignore */
        }
      }
    }
  }

  #publishPresence() {
    const counts = {};
    for (const [id, room] of this.rooms) counts[id] = room.clients.size;
    this.bus.publish('presence', JSON.stringify({ instance: this.instanceId, counts, at: Date.now() })).catch(() => {});
  }

  #onPresence(raw) {
    let p;
    try {
      p = JSON.parse(raw);
    } catch {
      return;
    }
    this.presence.set(p.instance, { counts: p.counts, at: Date.now() });
    if (p.instance !== this.instanceId) return;
    // Once per interval (on our own heartbeat), tell local fans how many are watching.
    for (const [matchId, room] of this.rooms) {
      const watching = this.watching(matchId);
      if (this.lastPresence.get(matchId) !== watching && room.clients.size) {
        this.lastPresence.set(matchId, watching);
        this.#broadcast(room, JSON.stringify({ type: 'presence', matchId, watching }), null, false);
      }
    }
  }

  stats() {
    const sorted = [...this.metrics.fanoutMs].sort((a, b) => a - b);
    const pct = (p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] : null);
    return {
      instance: this.instanceId,
      connections: this.metrics.connections,
      totalConnections: this.metrics.totalConnections,
      rooms: [...this.rooms.values()].map((r) => ({ matchId: r.matchId, clients: r.clients.size, lastSeq: r.lastSeq, ring: r.ring.length })),
      replays: this.metrics.replays,
      replayedBalls: this.metrics.replayedBalls,
      dbReplays: this.metrics.dbReplays,
      gapFills: this.metrics.gapFills,
      slowConsumersDropped: this.metrics.slowConsumersDropped,
      ballToSocketMs: { p50: pct(50), p95: pct(95), p99: pct(99), samples: sorted.length },
    };
  }

  async close() {
    this.timers.forEach(clearInterval);
    this.unsubscribe();
    for (const room of this.rooms.values()) for (const c of room.clients) c.ws.terminate();
    this.rooms.clear();
  }
}

export { matchChannel };
