# Architecture

```
            browser (React PWA)                       browser ...
   REST: /api/*        WS: /ws?matchId&since
          │                   │
          ▼                   ▼
   ┌──────────── nginx / platform load balancer (no sticky sessions) ────────────┐
   ▼                                                                             ▼
 app1 ─ Express API ─ WebSocket hub ─ AI services ─ [SimLoop if leader]       app2 (same image)
   │            │                    ▲                                           │
   │            └── publish ─► Redis pub/sub  kb:match:<id>, kb:presence ◄───────┘
   │                                 │ (each instance re-broadcasts to its own sockets)
   └───────────────► Postgres: users, matches, balls, predictions, chat, summaries ◄───┘
                      (single source of truth; advisory lock elects the simulator leader)
```

One Docker image serves both the API and the built web client. Every instance is identical and stateless apart from caches. Any instance can serve any request, and any instance can bowl a ball.

## The ball write path

Everything about a ball happens in `MatchService.bowl()` (`server/src/services/matches.js`). It runs as **one Postgres transaction**:

1. `SELECT … FROM matches WHERE id = $1 FOR UPDATE`. This row lock serialises every writer for the match: the simulator, an admin's "bowl now", or two instances in a race.
2. `seq = last_seq + 1`. Sequence numbers come from the database, never from a process, so they are gap-free and strictly increasing across restarts, failovers and match loops.
3. The simulator picks the delivery, and the shared engine `applyDelivery()` produces the scoreboard snapshot after it: runs, wickets, legal-ball overs, run rate, batter and bowler figures, events, and innings or match end.
4. `INSERT INTO balls (match_id, seq, data)`, then update `matches` (`last_seq`, `cur_innings`, `cur_over`, status).
5. On the over's last legal ball, the predictions for that over are scored in the same transaction (`scoreOver`): 10 points for the exact bucket, 3 for the adjacent one, 0 otherwise. Overs that were never played are voided.
6. COMMIT, then publish the exact JSON the client receives on `match:<id>`.

Publishing happens after the commit, so a fan can never see a ball that was rolled back. A ball that was committed but never published (the process died between commit and publish) is recovered by hub gap repair: the next ball arrives with a gap, so the hub reads the missing seqs from Postgres.

### Who bowls

`SimLoop` runs on whichever instance holds `pg_try_advisory_lock(727002)` on a dedicated connection. If that instance dies, its connection drops, Postgres releases the lock, and another instance takes it on its next poll, about one ball later. Migrations take a different lock (727001), so simultaneous boots don't race. With PGlite (single process) the lock is trivially held.

The demo match loops. When a game ends, the next `bowl()` starts a new **cycle** (new teams, toss and venue). `seq` keeps increasing across cycles, so `since` stays meaningful forever.

## Realtime hub (`server/src/realtime/hub.js`)

- **Rooms:** there is one room per match per instance, holding a ring buffer of the last 2000 balls (more than a full T20 game) and `lastSeq`.
- **Strict ordering:** bus messages for a room are processed on a promise chain, so a slow DB gap-fill can't let a later ball overtake an earlier one.
- **Dedupe and gap repair:** a ball with `seq <= lastSeq` is dropped. If `seq > lastSeq + 1`, the missing balls are read from Postgres and delivered first.
- **Join and resume:** see [WALKTHROUGH.md](WALKTHROUGH.md#1-how-does-a-reconnecting-fan-get-the-balls-they-missed).
- **Backpressure:** each message is serialised once (the raw bus string is forwarded as-is). A socket whose `bufferedAmount` passes 1 MB is terminated rather than allowed to grow memory; its client reconnects and resumes with `since`.
- **Liveness:** the server pings every 25 s and terminates sockets that miss a pong. Clients treat 20 s of silence as a dead socket.
- **Presence:** each instance publishes its local watcher counts, and the hubs sum them, so "1,234 watching" is cluster-wide.
- **Metrics:** ball→socket latency p50/p95/p99, replays, DB replays, gap fills and slow-consumer drops are at `/api/health/details`.

## Client (`web/`)

`useMatchStream` loads the current game over REST and folds the balls through **the same `applyDelivery` engine the server uses**, then streams over WebSocket. The client never trusts its own arithmetic over the server's: each ball carries the server's snapshot, and a mismatch or a gap triggers a resync.

- **Reconnect:** exponential backoff with jitter. It reconnects immediately on `online` or `visibilitychange`.
- **Offline:** the last game state is kept in `localStorage`, and the service worker caches the shell and match JSON, so the scorecard opens with no network.
- **Accessibility:** a polite live region announces wickets, boundaries and over ends; every tab and chart works from the keyboard; charts have table views; and the UI respects `prefers-reduced-motion`.

## AI pipeline (`server/src/ai/`)

| Feature | Model use | Guardrail | Fallback |
|---|---|---|---|
| **Commentary** (every ball) | Fast model, one line, given **only that ball's facts** (`commentaryFacts`) | Every number must appear in the facts; no player name outside the facts; must not contradict the ball (for example, saying "six" on a single, or "out" with no wicket) | Deterministic template from the ball data |
| **Ask the match** | Smart model, JSON mode, given **only the fact sheet** (`buildFacts`) | Scope guard → stats router → LLM → number and name grounding → one retry with feedback → refusal | Refusal text, never a guess |
| **Moderation** | Fast model classifier that allows banter and blocks abuse | A rules layer runs first: English and Hinglish abuse stems, leetspeak and letter-repeat normalisation, threats, hate, links, phone numbers, spam | Fails open on the AI layer only; the rules always apply |
| **Innings summary** (G2) | Smart model: headline plus exactly 3 highlights | Same number and name grounding | Deterministic summary from the scorecard |

**Commentary never blocks the feed.** The ball is committed and published first. Commentary is generated afterwards, with a timeout, a token budget (`COMMENTARY_RPM`) and provider failover, then stored and pushed as a separate `commentary` message keyed by seq. The ball and its score appear at once; the commentary line fills in a moment later (usually well under a second for the template, a second or two for the LLM). Commentary is skipped when nobody is watching, which saves budget.

`LlmClient` speaks the OpenAI chat-completions protocol to Groq, Gemini, OpenRouter, OpenAI, or any compatible base URL. It resolves models from `/models`, fails over between configured providers, and puts a provider on cooldown after 429 or 5xx responses.

## Data model (`server/src/db/schema.sql`)

| Table | Key | Notes |
|---|---|---|
| `users` | `id`, unique `email` | scrypt hash, `role` ∈ {fan, admin}; the role is read from the DB on each request (with a 30 s cache), not trusted from the JWT |
| `matches` | `id` | `last_seq`, `cycle`, `cycle_start_seq`, `cur_innings`, `cur_over`, sim settings, `meta` JSONB (teams, squads, venue, toss) |
| `balls` | (`match_id`, `seq`) | `data` JSONB (delivery and snapshot), `commentary`, `commentary_source` |
| `predictions` | unique (`match_id`, `cycle`, `user_id`, `innings`, `over_no`) | The unique constraint is the "one per fan per over" rule, so it holds under concurrent requests |
| `chat_messages` | `id` | Blocked messages are stored with their category for the admin log |
| `innings_summaries`, `match_results`, `push_subscriptions`, `settings` | | `settings` holds the generated JWT secret and VAPID keys, so all instances share them |

## Security

- **Roles:** roles are enforced in server middleware. `/simulate` returns 401 without a token and 403 for fans, and the role comes from the database, so a stale token can't keep admin rights.
- **Passwords:** scrypt hashing with constant-time compare. Unknown emails still run a dummy hash, so their timing matches real ones.
- **Rate limits:** chat (5 per 10 s; blocked messages don't use up the allowance, but repeated abuse is limited separately), Ask (12 per minute), failed logins (per IP and email), and signups per IP. These limits live in Redis when it is configured, so they hold across instances.
- **Hardening:** zod validation on every body, a 16 KB JSON limit, a Helmet CSP, and no secrets in the client bundle.

## Trade-offs

- **PGlite in dev and tests, not SQLite.** The SQL, `FOR UPDATE` and JSONB in tests are exactly what production runs, and there's no setup.
- **Scoring inside the ball transaction.** This is simple and atomic: the leaderboard can never disagree with the balls. It is also the first thing to move out at large scale (see the walkthrough).
- **Pub/sub, not Streams.** A message is lost if an instance is briefly disconnected from Redis. That is acceptable because Postgres is the source of truth, and gap repair plus client `since` resume recover anything missed.
