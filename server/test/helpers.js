import { loadConfig } from '../src/config.js';
import { silentLogger } from '../src/logger.js';
import { createContext } from '../src/context.js';
import { createServer } from '../src/app.js';

/** Deterministic PRNG so simulated matches are reproducible in tests. */
export function seeded(seed = 42) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A scriptable stand-in for the LLM client. `script[task]` returns the completion text. */
export function fakeLlm(script = {}, { available = true } = {}) {
  const calls = [];
  return {
    calls,
    available,
    configured: available,
    stats: {},
    describe: () => [{ name: 'fake' }],
    async complete(opts) {
      calls.push(opts);
      const fn = script[opts.task];
      if (!fn) throw new Error(`no script for ${opts.task}`);
      const text = typeof fn === 'function' ? await fn(opts) : fn;
      if (text instanceof Error) throw text;
      return { text, provider: 'fake', model: 'fake-1', ms: 1 };
    },
  };
}

export async function startTestServer({ env = {}, llm = fakeLlm({}, { available: false }), rng = seeded(7) } = {}) {
  const config = loadConfig({ PGLITE_DIR: 'memory', SIM_ENABLED: 'false', SIM_INTERVAL_MS: '2500', LOG_LEVEL: 'silent', ...env });
  const ctx = await createContext(config, { log: silentLogger, llm, rng });
  const server = createServer(ctx);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const url = `http://127.0.0.1:${port}`;
  const api = async (method, path, body, token) => {
    const res = await fetch(url + path, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
    return { status: res.status, data, headers: res.headers };
  };
  let n = 0;
  const signup = async (name = 'Fan') => {
    const r = await api('POST', '/api/auth/signup', { email: `fan${++n}-${Date.now()}@test.dev`, password: 'password123', name: `${name} ${n}` });
    return r.data;
  };
  const admin = async () => (await api('POST', '/api/auth/login', { email: config.admin.email, password: config.admin.password })).data;
  return {
    url,
    wsUrl: url.replace('http', 'ws'),
    ctx,
    api,
    signup,
    admin,
    async close() {
      await new Promise((r) => server.close(r));
      await ctx.stop();
    },
  };
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
