/**
 * Sliding-window rate limiter: at most `limit` hits per `windowMs` per key.
 * In-memory for a single instance; Redis sorted sets when scaled out so the limit holds
 * no matter which instance a request lands on.
 */
export class MemoryRateLimiter {
  constructor() {
    this.hits = new Map();
    this.sweep = setInterval(() => this.#gc(), 60_000);
    this.sweep.unref();
  }

  async hit(key, limit, windowMs, now = Date.now()) {
    const arr = (this.hits.get(key) ?? []).filter((t) => t > now - windowMs);
    if (arr.length >= limit) {
      this.hits.set(key, arr);
      return { allowed: false, remaining: 0, retryAfterMs: Math.max(1, arr[0] + windowMs - now) };
    }
    const member = now + Math.random() / 1000; // unique, still sorts by time
    arr.push(member);
    this.hits.set(key, arr);
    return { allowed: true, remaining: limit - arr.length, retryAfterMs: 0, member };
  }

  /** Give back a slot taken by hit() (e.g. the message was rejected by moderation). */
  async undo(key, member) {
    const arr = this.hits.get(key);
    if (!arr) return;
    const i = arr.indexOf(member);
    if (i >= 0) arr.splice(i, 1);
  }

  #gc() {
    const now = Date.now();
    for (const [k, arr] of this.hits) if (!arr.length || arr[arr.length - 1] < now - 600_000) this.hits.delete(k);
  }

  close() {
    clearInterval(this.sweep);
  }
}

// Atomic check-and-add in Redis: drop old entries, count, add if under the limit.
const LUA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local member = ARGV[4]
redis.call('ZREMRANGEBYSCORE', key, 0, now - window)
local count = redis.call('ZCARD', key)
if count >= limit then
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  return {0, tonumber(oldest[2]) + window - now}
end
redis.call('ZADD', key, now, member)
redis.call('PEXPIRE', key, window)
return {1, 0}
`;

export class RedisRateLimiter {
  constructor(redis) {
    this.redis = redis;
    this.seq = 0;
  }

  async hit(key, limit, windowMs, now = Date.now()) {
    const member = `${now}-${process.pid}-${++this.seq}`;
    const [ok, retry] = await this.redis.eval(LUA, 1, `kb:rl:${key}`, now, windowMs, limit, member);
    return ok === 1
      ? { allowed: true, retryAfterMs: 0, member }
      : { allowed: false, remaining: 0, retryAfterMs: Math.max(1, Number(retry)) };
  }

  async undo(key, member) {
    if (member != null) await this.redis.zrem(`kb:rl:${key}`, member);
  }

  close() {}
}
