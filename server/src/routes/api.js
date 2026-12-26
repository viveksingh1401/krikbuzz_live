import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import express from 'express';
import { z } from 'zod';
import { BUCKETS } from '@krikbuzz/shared/cricket';
import { ah, badRequest, notFound, tooManyRequests } from '../http/errors.js';
import { parse } from '../http/validate.js';
import { PredictionService } from '../services/predictions.js';

const signupSchema = z.object({
  email: z.string().trim().toLowerCase().email('must be a valid email').max(254),
  password: z.string().min(8, 'must be at least 8 characters').max(128),
  name: z.string().trim().min(1, 'is required').max(40, 'must be 40 characters or fewer'),
});
const loginSchema = z.object({
  email: z.string().trim().toLowerCase().min(1, 'is required').max(254),
  password: z.string().min(1, 'is required').max(128),
});
const predictionSchema = z.object({
  innings: z.coerce.number().int().min(1).max(2),
  over: z.coerce.number().int().min(0).max(49),
  bucket: z.enum(BUCKETS, { errorMap: () => ({ message: `must be one of ${BUCKETS.join(', ')}` }) }),
});
const chatSchema = z.object({ text: z.string().trim().min(1, 'cannot be empty').max(280, 'must be 280 characters or fewer') });
const askSchema = z.object({ question: z.string().trim().min(2, 'is too short').max(300, 'must be 300 characters or fewer') });
const simulateSchema = z.object({
  action: z.enum(['ball', 'start', 'pause', 'resume', 'stop', 'restart', 'speed']).default('ball'),
  count: z.coerce.number().int().min(1).max(60).default(1),
  outcome: z.enum(['dot', '1', '2', '3', '4', '6', 'wicket', 'wide', 'noball', 'legbye', 'bye']).optional(),
  intervalMs: z.coerce.number().int().min(200).max(3000).optional(),
});
const createMatchSchema = z.object({
  id: z.string().trim().toLowerCase().optional(),
  title: z.string().trim().max(80).optional(),
  teams: z.array(z.string().toUpperCase()).length(2).optional(),
  overs: z.coerce.number().int().min(1).max(50).default(20),
  loop: z.boolean().default(false),
  start: z.boolean().default(true),
});
const seqParam = (v, name = 'since') => {
  if (v == null || v === '') return null;
  if (!/^\d+$/.test(String(v))) throw badRequest(`${name} must be a non-negative integer`);
  return Number(v);
};

export function apiRouter(ctx) {
  const { auth, matches, predictions, leaderboard, chat, ask, summaries, push, limiter, hub, simLoop, llm, commentary, moderation, config, db, bus } = ctx;
  const r = express.Router();
  const requireUser = auth.middleware({ required: true });
  const optionalUser = auth.middleware({ required: false });
  const requireAdmin = auth.middleware({ required: true, role: 'admin' });
  const ipKey = (req) => req.ip || req.socket.remoteAddress || 'unknown';

  const loadMatch = ah(async (req, _res, next) => {
    if (!(await matches.exists(req.params.id))) throw notFound('Match not found');
    next();
  });

  // ---- health ----
  r.get('/health', (_req, res) => res.json({ status: 'ok' }));
  r.get('/health/details', ah(async (_req, res) => {
    let dbOk = true;
    try {
      await db.query('SELECT 1');
    } catch {
      dbOk = false;
    }
    res.json({
      status: dbOk ? 'ok' : 'degraded',
      instance: config.instanceId,
      uptimeSec: Math.round(process.uptime()),
      database: { kind: db.kind, ok: dbOk },
      bus: bus.kind,
      simulatorLeader: simLoop.isLeader,
      websockets: hub.stats(),
      ai: { providers: llm.describe(), mode: llm.configured ? 'llm' : 'deterministic', stats: llm.stats, commentary: commentary.stats, ask: ask.stats, moderation: moderation.stats },
    });
  }));

  // ---- auth ----
  r.post('/auth/signup', ah(async (req, res) => {
    const body = parse(signupSchema, req.body);
    const rl = await limiter.hit(`signup:${ipKey(req)}`, config.auth.signupsPerIp, 10 * 60_000);
    if (!rl.allowed) throw tooManyRequests('Too many sign-ups from this network, try again later', rl.retryAfterMs);
    res.status(201).json(await auth.signup(body));
  }));
  r.post('/auth/login', ah(async (req, res) => {
    const body = parse(loginSchema, req.body);
    // Brute-force guard: only failed attempts count (a successful login hands its slot back).
    const key = `login:${ipKey(req)}:${body.email}`;
    const rl = await limiter.hit(key, config.auth.failedLoginsPerWindow, 5 * 60_000);
    if (!rl.allowed) throw tooManyRequests('Too many failed login attempts, try again in a few minutes', rl.retryAfterMs);
    const acctKey = `login-acct:${body.email}`;
    const acct = await limiter.hit(acctKey, 50, 5 * 60_000);
       if (!acct.allowed) throw tooManyRequests('Too many failed login attempts, try again in a few minutes', acct.retryAfterMs);
    const result = await auth.login(body);
    await limiter.undo(key, rl.member);
    await limiter.undo(acctKey, acct.member);
    res.json(result);
  }));
  r.get('/auth/me', requireUser, (req, res) => res.json({ user: req.user }));

  // ---- matches & balls ----
  r.get('/matches', ah(async (_req, res) => {
    const list = await matches.list();
    res.json({ matches: list.map((m) => ({ ...m, watching: hub.watching(m.id) })) });
  }));
  r.post('/matches', requireAdmin, ah(async (req, res) => {
    const body = parse(createMatchSchema, req.body);
    const created = await matches.create(body);
    if (body.start) await matches.setSim(created.id, { running: true });
    res.status(201).json({ match: await matches.details(created.id) });
  }));
  r.get('/matches/:id', loadMatch, ah(async (req, res) => {
    const m = await matches.details(req.params.id);
    res.json({ match: { ...m, watching: hub.watching(m.id) } });
  }));
 r.get('/matches/:id/balls', loadMatch, ah(async (req, res) => {
  const id = req.params.id;
  const since = seqParam(req.query.since) ?? 0;
  let left = req.query.limit != null ? Math.min(5000, Math.max(1, seqParam(req.query.limit, 'limit') ?? 5000)) : Infinity;
  const PAGE = 500;
  let page = await matches.ballsSince(id, since, null, Math.min(PAGE, left));
  const emptySeq = page.length ? null : await matches.lastSeq(id);

  async function* body() {
    let last = emptySeq;
    let sep = '';
    yield '{"balls":[';
    while (page.length) {
      yield sep + page.map((b) => JSON.stringify(b)).join(',');
      sep = ',';
      last = page.at(-1).seq;
      left -= page.length;
      page = left > 0 ? await matches.ballsSince(id, last, null, Math.min(PAGE, left)) : [];
    }
    yield `],"lastSeq":${last}}`;
  }

  res.set('Cache-Control', 'no-store').type('json');
  await pipeline(Readable.from(body()), res).catch(() => res.destroy());
}));
  r.get('/matches/:id/summaries', loadMatch, ah(async (req, res) => {
    const cycle = req.query.cycle != null ? seqParam(req.query.cycle, 'cycle') : null;
    res.json({ summaries: await summaries.list(req.params.id, cycle) });
  }));

  // ---- predictions ----
  r.post('/matches/:id/predictions', requireUser, loadMatch, ah(async (req, res) => {
    const body = parse(predictionSchema, req.body);
    const prediction = await predictions.create(req.user, req.params.id, body);
    res.status(201).json({ prediction });
  }));
  r.get('/matches/:id/predictions/me', requireUser, loadMatch, ah(async (req, res) => {
    res.json(await predictions.mine(req.user.id, req.params.id));
  }));
  r.get('/matches/:id/predictions/open', loadMatch, ah(async (req, res) => {
    const row = await matches.getRow(req.params.id);
    const next = PredictionService.nextOpen(row);
    const crowd = next ? await predictions.crowd(req.params.id, row.cycle, next.innings, next.over) : null;
    res.json({ cycle: row.cycle, current: { innings: row.cur_innings, over: row.cur_over }, next, crowd, buckets: BUCKETS });
  }));

  // ---- leaderboard ----
  r.get('/matches/:id/leaderboard', optionalUser, loadMatch, ah(async (req, res) => {
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
    const top = await leaderboard.top(req.params.id, limit);
    const me = req.user ? await leaderboard.me(req.params.id, req.user.id) : null;
    res.json({ leaderboard: top, me });
  }));

  // ---- chat ----
  r.get('/matches/:id/chat', loadMatch, ah(async (req, res) => {
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
    const before = req.query.before ? seqParam(req.query.before, 'before') : null;
    res.json({ messages: await chat.recent(req.params.id, { limit, before }) });
  }));
  r.post('/matches/:id/chat', requireUser, loadMatch, ah(async (req, res) => {
    const { text } = parse(chatSchema, req.body);
    res.status(201).json({ message: await chat.post(req.user, req.params.id, text) });
  }));

  // ---- ask ----
  r.post('/matches/:id/ask', optionalUser, loadMatch, ah(async (req, res) => {
    const { question } = parse(askSchema, req.body);
    const who = req.user ? `u${req.user.id}` : `ip${ipKey(req)}`;
    const rl = await limiter.hit(`ask:${who}`, config.ask.rateLimit, config.ask.rateWindowMs);
    if (!rl.allowed) throw tooManyRequests('You are asking too fast, try again shortly', rl.retryAfterMs);
    res.json(await ask.ask(req.params.id, question));
  }));

  // ---- admin ----
  r.post('/matches/:id/simulate', requireAdmin, loadMatch, ah(async (req, res) => {
    const body = parse(simulateSchema, req.body ?? {});
    const id = req.params.id;
    const balls = [];
    switch (body.action) {
      case 'ball':
        for (let i = 0; i < body.count; i++) balls.push(await matches.bowl(id, { forced: i === 0 ? body.outcome ?? null : null }));
        break;
      case 'start':
      case 'resume':
        await matches.setSim(id, { running: true, intervalMs: body.intervalMs });
        break;
      case 'pause':
      case 'stop':
        await matches.setSim(id, { running: false });
        break;
      case 'speed':
        if (!body.intervalMs) throw badRequest('intervalMs is required for speed');
        await matches.setSim(id, { intervalMs: body.intervalMs });
        break;
      case 'restart':
        await matches.restart(id);
        await matches.publish(id, { type: 'match_reset', matchId: id });
        balls.push(await matches.bowl(id));
        break;
      default:
        throw badRequest('unknown action');
    }
    const row = await matches.getRow(id);
    res.json({ ok: true, action: body.action, balls, lastSeq: Number(row.last_seq), sim: { running: row.sim_running, intervalMs: row.sim_interval_ms } });
  }));
  r.get('/matches/:id/moderation', requireAdmin, loadMatch, ah(async (req, res) => {
    res.json({ blocked: await chat.moderationLog(req.params.id) });
  }));

  // ---- push ----
  r.get('/push/key', (_req, res) => res.json({ enabled: push.enabled, publicKey: push.publicKey }));
  r.post('/push/subscribe', optionalUser, ah(async (req, res) => {
    const schema = z.object({
      matchId: z.string().min(1).max(60).default('demo'),
      subscription: z.object({ endpoint: z.string().url().max(1000), keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }) }),
    });
    const body = parse(schema, req.body);
    if (!(await matches.exists(body.matchId))) throw notFound('Match not found');
    await push.subscribe({ subscription: body.subscription, matchId: body.matchId, userId: req.user?.id });
    res.status(201).json({ ok: true });
  }));
  r.post('/push/unsubscribe', ah(async (req, res) => {
    const { endpoint } = parse(z.object({ endpoint: z.string().url().max(1000) }), req.body);
    await push.unsubscribe(endpoint);
    res.json({ ok: true });
  }));

  r.use((_req, res) => res.status(404).json({ error: 'not_found', message: 'No such API route' }));
  return r;
}
