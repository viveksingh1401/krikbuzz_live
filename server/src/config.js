import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

const int = (v, d) => {
  const n = Number.parseInt(v ?? '', 10);
  return Number.isFinite(n) ? n : d;
};
const bool = (v, d) => (v == null || v === '' ? d : ['1', 'true', 'yes', 'on'].includes(String(v).toLowerCase()));

export function loadConfig(env = process.env) {
  const nodeEnv = env.NODE_ENV || 'development';
  return {
    nodeEnv,
    port: int(env.PORT, 8080),
    instanceId: env.INSTANCE_ID || `${os.hostname()}-${process.pid}`,
    trustProxy: bool(env.TRUST_PROXY, true),
    corsOrigin: env.CORS_ORIGIN || '*',
    staticDir: env.STATIC_DIR || path.resolve(here, '../../web/dist'),

    databaseUrl: env.DATABASE_URL || null,
    databaseSsl: env.DATABASE_SSL || null, // "no-verify" for providers with self-signed chains
    dbPoolMax: int(env.DB_POOL_MAX, 20),
    pgliteDir: env.PGLITE_DIR || path.resolve(here, '../../data/pglite'), // "memory" for in-memory

    redisUrl: env.REDIS_URL || null,

    jwtSecret: env.JWT_SECRET || null, // generated and stored in the DB if missing, so all instances share it
    jwtTtl: env.JWT_TTL || '7d',

    admin: {
      email: (env.ADMIN_EMAIL || 'admin@krikbuzz.live').toLowerCase(),
      password: env.ADMIN_PASSWORD || 'KrikbuzzAdmin#2026',
      name: env.ADMIN_NAME || 'Match Admin',
    },

    sim: {
      enabled: bool(env.SIM_ENABLED, true),
      intervalMs: Math.min(int(env.SIM_INTERVAL_MS, 2500), 3000),
      overs: int(env.SIM_OVERS, 20),
      demoMatchId: 'demo',
    },

    auth: {
      signupsPerIp: int(env.SIGNUPS_PER_IP_PER_10MIN, 300),
      failedLoginsPerWindow: int(env.FAILED_LOGINS_PER_5MIN, 10),
    },

    chat: {
      rateLimit: int(env.CHAT_RATE_LIMIT, 5),
      rateWindowMs: int(env.CHAT_RATE_WINDOW_MS, 10_000),
      maxLength: 280,
    },

    ask: {
      rateLimit: int(env.ASK_RATE_LIMIT, 12),
      rateWindowMs: 60_000,
    },

    ws: {
      replayBufferSize: int(env.WS_REPLAY_BUFFER, 2000),
      maxBufferedBytes: int(env.WS_MAX_BUFFERED_BYTES, 1_000_000),
      heartbeatMs: int(env.WS_HEARTBEAT_MS, 25_000),
    },

    llm: {
      provider: env.LLM_PROVIDER || null, // groq | gemini | openrouter | openai | mock | none ; default = first key found
      groqKey: env.GROQ_API_KEY || null,
      geminiKey: env.GEMINI_API_KEY || null,
      openrouterKey: env.OPENROUTER_API_KEY || null,
      openaiKey: env.OPENAI_API_KEY || null,
      openaiBaseUrl: env.OPENAI_BASE_URL || null,
      fastModel: env.LLM_FAST_MODEL || null,
      smartModel: env.LLM_SMART_MODEL || null,
      timeoutMs: int(env.LLM_TIMEOUT_MS, 6000),
      commentaryRpm: int(env.COMMENTARY_RPM, 24),
      commentaryWhenIdle: bool(env.COMMENTARY_WHEN_IDLE, false),
    },

    push: {
      publicKey: env.VAPID_PUBLIC_KEY || null,
      privateKey: env.VAPID_PRIVATE_KEY || null,
      subject: env.VAPID_SUBJECT || 'mailto:admin@krikbuzz.live',
    },
  };
}
