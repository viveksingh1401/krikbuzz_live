# Walkthrough answers

## 1. How does a reconnecting fan get the balls they missed?

**Short version:** the client remembers the last `seq` it applied and reconnects with `/ws?matchId=demo&since=<that seq>`. Before going live, the server sends every ball after it, in order, exactly once.

**Client** (`web/src/lib/useMatchStream.js`):

1. It applies a ball only if `seq === lastSeq + 1`. A duplicate is ignored. A gap or anything inconsistent triggers a REST resync, and live messages are queued meanwhile.
2. On disconnect it retries with exponential backoff plus jitter (0.5 s growing to 10 s, ×0.5–1.5 random). It also retries immediately when the browser fires `online` or the tab becomes visible. Twenty seconds without a frame counts as a dead socket, which catches half-open mobile connections.
3. While offline, it shows the last saved score from `localStorage` with a banner ("you won't miss a ball").

**Server** (`Hub.attach`, `server/src/realtime/hub.js`):

1. The socket joins the room **in replay mode**. Live balls that arrive during the replay are **queued** for this client, not sent.
2. It waits for the room's processing chain, so `lastSeq` is settled, then sends `hello {lastSeq, serverTime}`.
3. It sends the missed balls `seq > since`:
   - from the room's **in-memory ring buffer** (the last 2000 balls) when the ring covers the range;
   - otherwise from **Postgres** (`SELECT … WHERE seq > $since ORDER BY seq`).
4. It **drains the queue**, skipping anything with `seq <=` the last seq sent. This is what makes the hand-off from replay to live gap-free and duplicate-free even when a ball is bowled mid-replay.
5. It sends `replay_done`, and the socket is live.

Even across instances the order holds. Balls enter each room through one promise chain. A ball that skips ahead (`seq > lastSeq + 1`), for example after a missed pub/sub message, makes the hub fetch the gap from Postgres and deliver it first.

**Proven by:**

- `server/test/realtime.test.js`: reconnect mid-match while balls keep coming, `since=0` replaying the whole history from the DB, and two hubs on a shared bus with a dropped message repaired from storage.
- `scripts/ws-loadtest.js`: 20 of 100 clients disconnect, miss about 2 balls each, reconnect, and must receive them in order before the next live ball.
- The Docker failover test: the instance holding the fan's socket and the simulator was stopped. The fan reconnected through nginx to the other instance in 0.5 s, and the match carried on from the next seq with no gaps or duplicates.

## 2. How do we stop the AI inventing stats?

The model is never the source of a number. It only phrases facts we computed, and anything it writes that we can't trace back to those facts is thrown away.

**Ask the match** (`server/src/ai/ask.js`):

1. **Scope guard.** Questions about careers, records, other matches, weather or gossip get a fixed refusal before any model call: *"Sorry, I can't answer that from this match's data…"*. "Who will win?" gets the current situation, not a prediction.
2. **Deterministic router first.** The common questions (score, top scorer, best bowler, run rate, required rate, who's batting, a player's figures, last wicket, partnerships, extras…) are answered directly from the stats engine. These answers are exact, need no LLM, and carry the `source: "stats"` badge.
3. **The LLM only for the long tail**, given a **fact sheet** built from the stored balls (`buildFacts`): innings cards, runs per over, leaders, partnerships, yet-to-bat lists, all as of a stated over. The prompt says to answer only from the sheet or to say it cannot answer.
4. **Grounding check on the output** (`grounding.js`):
   - every number in the answer, including number words, must appear in the fact sheet;
   - every capitalised name must be a player, team or venue in the facts.
5. If the check fails, there is **one retry with the specific problem as feedback** ("40 is not in the facts"). If it fails again, the user gets the **refusal**, never the unchecked answer.
6. Each answer carries `grounded`, `source` and `asOf` (the over it reflects), and the UI shows them.

**Commentary** gets the same number and name check, plus `commentaryContradictions`: a line that says FOUR on a single, or OUT with no wicket, is rejected. The model only ever sees that ball's facts, and if it fails the deterministic template line from the ball data is used instead. Innings summaries go through the same checks, with a deterministic fallback.

**Proven by** `server/test/ai.test.js`. A fake LLM scripted to invent a number or a player has its answers refused or replaced by the template. Slow or failing LLM calls never delay a ball.

## 3. What breaks first at 100k fans?

Today, 100 clients see p95 fan-out of 14 ms across two instances (see the README). Here is the order in which I expect things to fail at 100k, and what I'd do about each.

**1. Reconnect storms and initial page loads (the database).** One instance restart or network blip makes tens of thousands of clients reconnect. Each page load also does `GET /matches/demo` plus `/balls?since=<cycle start>` (up to about 250 balls). That is 100k fairly heavy queries against a pool of 20 connections per instance.

- *Already in place:* jittered backoff spreads reconnects over seconds; WebSocket replay is served from the in-memory ring, not the DB; DB replay only happens when the ring doesn't cover the range.
- *Next:* serve `/balls` from the ring or an in-memory cache with `Cache-Control: max-age=1` behind a CDN (the response for a given `since` is immutable apart from the tail); put PgBouncer in front of Postgres; add read replicas for REST.

**2. Prediction scoring inside the ball transaction.** At 100k predictors per over, `scoreOver` updates 100k rows while holding the match row lock. That ball commits late, and the next one waits.

- *Next:* move scoring out of the transaction. Write an `over_completed` outbox row atomically with the ball, score asynchronously in batches, and keep the leaderboard in a Redis sorted set (`ZINCRBY` per scored user, `ZREVRANGE` for the top 10, `ZREVRANK` for "me"). The leaderboard is already cached and only pushed on over completion, so reads are fine.

**3. Chat fan-out.** Chat is O(messages × watchers). If 1% of 100k fans each send 1 message per 10 s, that is 100 messages/s × 100k sockets = 10M frames/s. Balls are 1 frame every 2.5 s, so chat is what saturates CPU and bandwidth.

- *Already in place:* per-user rate limit (5 per 10 s), with moderation before broadcast.
- *Next:* shard chat into rooms of about 1–2k fans. Each socket gets its own room, while scores stay global. Batch chat into one frame every 250 ms, and add server-side slow mode when the room rate passes a threshold.

**4. WebSocket memory and CPU per instance.** Node with `ws` holds roughly 20–50k idle sockets per instance (about 10–30 KB each including TLS). A ball is serialised once and the same string is written to every socket, so per-ball cost is dominated by syscalls.

- *Next:* scale horizontally (the architecture already supports N instances with no sticky sessions), terminate TLS at the load balancer, and turn on `perMessageDeflate` only if bandwidth costs more than CPU.

**5. Ask and the LLM provider.** 100k fans asking questions would exceed any LLM rate limit.

- *Already in place:* the stats router answers the common questions with no model call; answers are cached per (match, seq, normalised question), so 10k identical questions during one ball cost one computation; per-user limit of 12 per minute; and when the provider is unavailable, users get the stats answer or a refusal, never an error.
- *Next:* a global LLM concurrency semaphore across instances (a Redis token bucket), plus pre-computing answers to the top questions on each ball.

**Not a bottleneck:** commentary and summaries are per ball, not per fan, so their cost is constant whatever the audience size. Redis pub/sub carries one ball message every 2.5 s per match.
