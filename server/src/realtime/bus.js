/**
 * Pub/sub bus that carries every realtime event between instances.
 *
 * Messages are the exact JSON strings sent to browsers, so an instance serializes a ball
 * once and every instance fans that same string out to its sockets without re-encoding.
 *
 * LocalBus: one process, delivered synchronously in publish order.
 * RedisBus: N processes behind a load balancer. Redis delivers messages from one
 *           publisher connection in order, and the hub also repairs gaps from Postgres.
 */
const PREFIX = 'kb:';

export class LocalBus {
  constructor() {
    this.kind = 'local';
    this.handlers = new Set();
  }

  subscribe(handler) {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  async publish(channel, message) {
    for (const h of this.handlers) {
      try {
        h(channel, message);
      } catch {
        /* a broken handler must not stop fan-out */
      }
    }
  }

  async close() {
    this.handlers.clear();
  }
}

export class RedisBus {
  constructor({ url, log, Redis }) {
    this.kind = 'redis';
    this.log = log;
    this.handlers = new Set();
    const opts = { maxRetriesPerRequest: null, enableAutoPipelining: true, lazyConnect: false };
    this.pub = new Redis(url, opts);
    this.sub = new Redis(url, { ...opts, enableAutoPipelining: false });
    this.pub.on('error', (err) => log.warn({ err: err.message }, 'redis pub error'));
    this.sub.on('error', (err) => log.warn({ err: err.message }, 'redis sub error'));
    this.sub.on('pmessage', (_pattern, channel, message) => {
      const ch = channel.slice(PREFIX.length);
      for (const h of this.handlers) {
        try {
          h(ch, message);
        } catch {
          /* ignore */
        }
      }
    });
    this.ready = this.sub.psubscribe(`${PREFIX}*`);
  }

  /** The publisher connection doubles as a general Redis client (rate limits, presence). */
  get client() {
    return this.pub;
  }

  subscribe(handler) {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  async publish(channel, message) {
    await this.pub.publish(PREFIX + channel, message);
  }

  async close() {
    await Promise.allSettled([this.pub.quit(), this.sub.quit()]);
  }
}

export async function createBus({ redisUrl, log }) {
  if (!redisUrl) return new LocalBus();
  const { default: Redis } = await import('ioredis');
  const bus = new RedisBus({ url: redisUrl, log, Redis });
  await bus.ready;
  log.info('connected to Redis pub/sub');
  return bus;
}

/** Helper used by services: publish an event object to everyone watching a match. */
export function matchChannel(matchId) {
  return `match:${matchId}`;
}
