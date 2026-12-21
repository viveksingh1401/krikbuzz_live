/**
 * Wires every service together. Tests build the same context with an in-memory database
 * and a fake LLM, so contract tests exercise the real code paths.
 */
import { createDb } from './db/index.js';
import { createBus } from './realtime/bus.js';
import { Hub } from './realtime/hub.js';
import { MatchService } from './services/matches.js';
import { PredictionService, LeaderboardService } from './services/predictions.js';
import { AuthService } from './services/auth.js';
import { Settings } from './services/settings.js';
import { MemoryRateLimiter, RedisRateLimiter } from './services/rateLimit.js';
import { ChatService } from './services/chat.js';
import { PushService } from './services/push.js';
import { SimLoop } from './sim/loop.js';
import { LlmClient } from './ai/llm.js';
import { CommentaryService } from './ai/commentary.js';
import { AskService } from './ai/ask.js';
import { ModerationService } from './ai/moderation.js';
import { SummaryService } from './ai/summary.js';

export async function createContext(config, { log, llm = null, rng = Math.random, db = null, bus = null } = {}) {
  db ??= await createDb(config, log);
  bus ??= await createBus({ redisUrl: config.redisUrl, log });
  const settings = new Settings(db);
  const limiter = bus.kind === 'redis' ? new RedisRateLimiter(bus.client) : new MemoryRateLimiter();

  const auth = new AuthService({ db, config, log });
  await auth.init(settings);

  const matches = new MatchService({ db, bus, log, config, rng });
  await matches.ensureDemo();

  const hub = new Hub({ bus, store: matches, log, config, instanceId: config.instanceId });
  const predictions = new PredictionService({ db });
  const leaderboard = new LeaderboardService({ db });

  if (!llm) {
    llm = new LlmClient({ config, log });
    if (llm.configured) llm.resolveModels().catch(() => {});
  }
  const commentary = new CommentaryService({ llm, matches, hub, config, log });
  const ask = new AskService({ llm, matches, log });
  const moderation = new ModerationService({ llm, log });
  const summaries = new SummaryService({ db, llm, matches, log });
  const chat = new ChatService({ db, matches, moderation, limiter, config });
  const push = new PushService({ db, config, log, matches });
  await push.init(settings);

  commentary.attach();
  summaries.attach();
  push.attach();

  // Leaderboard changes after every over: drop caches on every instance, then publish the
  // new top 10 once (from the instance that scored it) so fans see it without polling.
  bus.subscribe((channel, raw) => {
    if (channel.startsWith('match:') && raw.includes('"type":"over_complete"')) leaderboard.invalidate(channel.slice(6));
  });
  matches.events.on('over_complete', async ({ matchId, scored }) => {
    if (!scored) return;
    try {
      leaderboard.invalidate(matchId);
      const top = await leaderboard.top(matchId, 10);
      await matches.publish(matchId, { type: 'leaderboard', matchId, top });
    } catch (err) {
      log.warn({ err: err.message }, 'leaderboard publish failed');
    }
  });

  const simLoop = new SimLoop({ db, matches, log });

  const ctx = {
    config, log, db, bus, settings, limiter, auth, matches, hub, predictions, leaderboard,
    llm, commentary, ask, moderation, summaries, chat, push, simLoop,
    start() {
      if (config.sim.enabled) simLoop.start();
    },
    async stop() {
      await simLoop.stop();
      await hub.close();
      matches.close();
      limiter.close();
      await bus.close();
      await db.close();
    },
  };
  return ctx;
}
