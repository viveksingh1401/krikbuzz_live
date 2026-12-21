/**
 * Fan chat: rate limit -> moderation -> store -> broadcast.
 *
 * Two limits: the product rule (5 accepted messages per 10 seconds per fan) and a looser
 * cap on attempts, so nobody can hammer the moderation model with rejected messages. A
 * slot is reserved before moderation and handed back if the message is blocked, so a
 * blocked message never eats into the 5. Blocked messages are stored for the admin audit
 * log, never broadcast.
 */
import { tooManyRequests, unprocessable, notFound } from '../http/errors.js';

export class ChatService {
  constructor({ db, matches, moderation, limiter, config }) {
    this.db = db;
    this.matches = matches;
    this.moderation = moderation;
    this.limiter = limiter;
    this.config = config;
  }

  async post(user, matchId, text) {
    if (!(await this.matches.exists(matchId))) throw notFound('Match not found');
    const { rateLimit, rateWindowMs } = this.config.chat;
    const attempts = await this.limiter.hit(`chat-attempt:${user.id}`, rateLimit * 3, rateWindowMs);
    if (!attempts.allowed) throw tooManyRequests('Too many attempts, slow down', attempts.retryAfterMs);
    const rl = await this.limiter.hit(`chat:${user.id}`, rateLimit, rateWindowMs);
    if (!rl.allowed) {
      throw tooManyRequests(`Slow down: at most ${rateLimit} messages every ${rateWindowMs / 1000} seconds`, rl.retryAfterMs);
    }
    const verdict = await this.moderation.check(text);
    if (!verdict.allowed) {
      await this.limiter.undo(`chat:${user.id}`, rl.member);
      await this.db.query(
        `INSERT INTO chat_messages (match_id, user_id, text, status, moderation) VALUES ($1, $2, $3, 'blocked', $4::jsonb)`,
        [matchId, user.id, text, JSON.stringify(verdict)],
      );
      throw unprocessable('message_blocked', verdict.reason ?? 'Message blocked by moderation', { category: verdict.category, moderatedBy: verdict.source });
    }
    const { rows } = await this.db.query(
      `INSERT INTO chat_messages (match_id, user_id, text, status, moderation) VALUES ($1, $2, $3, 'visible', $4::jsonb) RETURNING id, created_at`,
      [matchId, user.id, text, JSON.stringify(verdict)],
    );
    const message = { id: rows[0].id, matchId, text, user: { id: user.id, name: user.name, role: user.role }, createdAt: rows[0].created_at };
    await this.matches.publish(matchId, { type: 'chat', matchId, message });
    return message;
  }

  async recent(matchId, { limit = 50, before = null } = {}) {
    const { rows } = await this.db.query(
      `SELECT c.id, c.text, c.created_at, u.id AS user_id, u.name, u.role FROM chat_messages c JOIN users u ON u.id = c.user_id
        WHERE c.match_id = $1 AND c.status = 'visible' AND ($2::bigint IS NULL OR c.id < $2)
        ORDER BY c.id DESC LIMIT $3`,
      [matchId, before, limit],
    );
    return rows.reverse().map((r) => ({ id: r.id, matchId, text: r.text, user: { id: r.user_id, name: r.name, role: r.role }, createdAt: r.created_at }));
  }

  async moderationLog(matchId, limit = 50) {
    const { rows } = await this.db.query(
      `SELECT c.id, c.text, c.moderation, c.created_at, u.name, u.email FROM chat_messages c JOIN users u ON u.id = c.user_id
        WHERE c.match_id = $1 AND c.status = 'blocked' ORDER BY c.id DESC LIMIT $2`,
      [matchId, limit],
    );
    return rows.map((r) => ({ id: r.id, text: r.text, verdict: r.moderation, user: r.name, email: r.email, createdAt: r.created_at }));
  }
}
