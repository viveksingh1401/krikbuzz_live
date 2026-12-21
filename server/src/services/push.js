/**
 * Web Push for wickets (bonus). VAPID keys come from env, or are generated once and stored
 * in Postgres so every instance signs with the same key. Only the instance that bowled the
 * ball sends, so each subscriber gets one notification per wicket.
 */
import * as webpushModule from 'web-push';

const webpush = webpushModule.default ?? webpushModule;

export class PushService {
  constructor({ db, config, log, matches }) {
    this.db = db;
    this.config = config;
    this.log = log;
    this.matches = matches;
    this.publicKey = null;
    this.enabled = false;
    this.stats = { sent: 0, failed: 0, removed: 0 };
  }

  async init(settings) {
    try {
      let { publicKey, privateKey } = this.config.push;
      if (!publicKey || !privateKey) {
        const stored = await settings.getOrCreate('vapid_keys', () => JSON.stringify(webpush.generateVAPIDKeys()));
        ({ publicKey, privateKey } = JSON.parse(stored));
      }
      webpush.setVapidDetails(this.config.push.subject, publicKey, privateKey);
      this.publicKey = publicKey;
      this.enabled = true;
    } catch (err) {
      this.log.warn({ err: err.message }, 'web push disabled');
    }
  }

  attach() {
    this.matches.events.on('ball', ({ ball, meta }) => {
      if (!ball.wicket || !this.enabled) return;
      const team = meta?.teams?.[ball.battingTeam];
      const out = ball.wicket.playerOut;
      const bs = out === ball.batter ? ` ${ball.batterScore.runs} (${ball.batterScore.balls})` : '';
      this.notify(ball.matchId, {
        title: `WICKET! ${out}${bs}`,
        body: `${team?.code ?? ball.battingTeam} ${ball.score.runs}/${ball.score.wickets} (${ball.score.overs} ov) · ${ball.wicket.kind}${ball.wicket.fielder ? `, ${ball.wicket.fielder}` : ''} · b ${ball.bowler}`,
        url: `/match/${ball.matchId}`,
        tag: `wicket-${ball.matchId}`,
        seq: ball.seq,
      }).catch((err) => this.log.warn({ err: err.message }, 'push fan-out failed'));
    });
  }

  async subscribe({ subscription, matchId, userId }) {
    await this.db.query(
      `INSERT INTO push_subscriptions (endpoint, match_id, user_id, keys) VALUES ($1, $2, $3, $4::jsonb)
       ON CONFLICT (endpoint) DO UPDATE SET match_id = EXCLUDED.match_id, user_id = COALESCE(EXCLUDED.user_id, push_subscriptions.user_id), keys = EXCLUDED.keys`,
      [subscription.endpoint, matchId, userId ?? null, JSON.stringify(subscription.keys)],
    );
  }

  async unsubscribe(endpoint) {
    await this.db.query('DELETE FROM push_subscriptions WHERE endpoint = $1', [endpoint]);
  }

  async notify(matchId, payload) {
    const { rows } = await this.db.query('SELECT endpoint, keys FROM push_subscriptions WHERE match_id = $1 LIMIT 5000', [matchId]);
    const body = JSON.stringify(payload);
    const queue = [...rows];
    const worker = async () => {
      while (queue.length) {
        const r = queue.shift();
        try {
          await webpush.sendNotification({ endpoint: r.endpoint, keys: r.keys }, body, { TTL: 60, urgency: 'high', topic: 'wicket' });
          this.stats.sent++;
        } catch (err) {
          this.stats.failed++;
          if (err.statusCode === 404 || err.statusCode === 410) {
            this.stats.removed++;
            await this.unsubscribe(r.endpoint).catch(() => {});
          }
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(20, queue.length) }, worker));
  }
}
