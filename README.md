# Krikbuzz Live

A real-time cricket match centre with AI. It has a live scoreboard, a ball-by-ball feed with AI commentary, over-by-over predictions with a live leaderboard, moderated fan chat, and **Ask the match**, a Q&A feature that answers only from what is stored for that match and refuses the rest.

A simulated match runs all the time at `/match/demo`. It bowls a ball every 2.5 s, plays two full T20 innings, declares a result, and starts again.

| | |
|---|---|
| **Live demo** | `<your deployed URL>` (open `/match/demo`) |
| **Admin login** | `admin@krikbuzz.live` / `KrikbuzzAdmin#2026` (local default; set `ADMIN_PASSWORD` in production) |
| **Stack** | Node 22, Express 5, `ws`, Postgres, Redis, React 19 and Vite; OpenAI-compatible LLM (Groq, Gemini, OpenRouter or OpenAI) |

## Quick start

```bash
npm install
npm run build        # builds the web client into web/dist
npm start            # http://localhost:8080 -> open /match/demo
```

No database, Redis, or API key is needed to run locally:

- **Storage:** with no `DATABASE_URL`, the server uses **PGlite**, which is real Postgres compiled to WASM and running in-process. It uses the same SQL and schema as production.
- **Messaging:** with no `REDIS_URL`, it uses an in-process bus.
- **AI:** with no LLM key, commentary, Ask and moderation use their deterministic layers, so everything still works and every answer stays grounded.

Add an LLM key to switch AI on:

```bash
GROQ_API_KEY=gsk_... npm start          # or GEMINI_API_KEY / OPENROUTER_API_KEY / OPENAI_API_KEY
```

For frontend work with hot reload, run `npm run dev` (API on :8080) and `npm run dev:web` (Vite on :5173, proxied to the API) in two terminals.

### Two instances (G1)

```bash
docker compose up --build    # nginx :8080 -> app1 + app2, Postgres, Redis
```

Both instances serve HTTP and WebSockets, and either one can take any request, so no sticky sessions are needed.

- A ball bowled on one instance reaches fans on the other through Redis pub/sub.
- Exactly one instance runs the simulator, chosen by a Postgres advisory lock.
- If you stop that instance (`docker compose stop app2`), the other takes the lock within a ball and the match carries on. Fans that were on the stopped instance reconnect and replay what they missed. This has been tested with no gaps and no duplicates.

## Tests

```bash
npm test                                   # 62 unit + integration tests (node:test, in-memory PGlite)
node scripts/contract-check.js <baseUrl>   # black-box check of the whole API contract against any deployment
node scripts/ws-loadtest.js --url <baseUrl> --clients 50 --seconds 30
```

| Suite | Covers |
|---|---|
| `shared/test/scorecard.test.js` | The cricket engine: extras, free hits, strike rotation, overs, innings and match end, chase result |
| `server/test/contract.test.js` | Every endpoint in the contract, its status codes, and role enforcement (401 vs 403) |
| `server/test/realtime.test.js` | 50 concurrent clients; reconnect with `since` returns missed balls in order before live ones; `since=0`; bad upgrades; **two hubs on a shared bus with gap repair** |
| `server/test/predictions.test.js` | Lock at over start; one prediction per fan per over (including a concurrent race); 10/3/0 scoring; voided overs; ranking |
| `server/test/ai.test.js` | Commentary never blocks the feed (slow or failing LLM); ungrounded commentary is rejected; Ask refuses invented stats; moderation returns 422; rate limit returns 429 |
| `server/test/unit/*` | Simulator invariants, grounding checker, moderation rules (English and Hinglish), sliding-window limiter |

Results against the Docker two-instance stack, measured through nginx on a laptop:

- **Contract check:** 17/17 pass.
- **Load test:** 100 clients connected in 170 ms, and every client received every ball once, in order.
- **Fan-out latency:** p50 2 ms, p95 14 ms, p99 18 ms.
- **Reconnects:** 20 clients dropped mid-match and replayed their 40 missed balls before going live.

CI (`.github/workflows/ci.yml`) runs the test suite and the build. It then starts the Docker stack and runs the contract check and a 50-client load test through the load balancer.

## API

All bodies are JSON. Send `Authorization: Bearer <token>` where auth is needed. Errors look like `{ "error": "<code>", "message": "..." }`.

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/api/health` | | `{"status":"ok"}` |
| POST | `/api/auth/signup` | | `{email,password,name}` → 201 `{token,user}`; 409 if the email is taken |
| POST | `/api/auth/login` | | `{email,password}` → `{token,user}`; 401 on bad credentials |
| GET | `/api/auth/me` | fan | `{user}` |
| GET | `/api/matches` | | `{matches:[...]}` with live score and watcher count |
| GET | `/api/matches/:id` | | Match details: teams, squads, venue, toss, cycle |
| GET | `/api/matches/:id/balls?since=<seq>` | | `{balls:[...], lastSeq}`: every ball with `seq > since`, in order |
| GET | `/api/matches/:id/summaries` | | AI innings summaries (headline and 3 highlights) |
| POST | `/api/matches/:id/predictions` | fan | `{innings, over, bucket}` with bucket one of `0-5`, `6-10`, `11+`. Returns 201. 409 `prediction_locked` once the over has started; 409 `already_predicted`; 400 if invalid |
| GET | `/api/matches/:id/predictions/open` | | The next over open for prediction, plus the crowd split |
| GET | `/api/matches/:id/predictions/me` | fan | My predictions and points |
| GET | `/api/matches/:id/leaderboard` | optional | `{leaderboard:[{rank,name,points,exact,...}], me}` |
| GET | `/api/matches/:id/chat` | | Recent messages |
| POST | `/api/matches/:id/chat` | fan | `{text}` → 201. 422 `message_blocked` (with category); 429 `rate_limited` plus `Retry-After` |
| POST | `/api/matches/:id/ask` | optional | `{question}` → `{answer, refused, grounded, source, asOf}` |
| POST | `/api/matches/:id/simulate` | **admin** | `{action}`, where action is `ball` (default; optional `outcome`, `count`), `pause`, `resume`, `speed` (`intervalMs`), or `restart`. Returns 401 without a token and 403 for fans |
| POST | `/api/matches` | admin | Create an exhibition match |
| GET | `/api/matches/:id/moderation` | admin | Blocked-message log |
| GET/POST | `/api/push/key`, `/api/push/subscribe`, `/api/push/unsubscribe` | | Web Push for wicket alerts |

`over` is 0-based, the same as `ball.over`, so the UI shows `over + 1`.

### WebSocket `/ws?matchId=<id>&since=<seq>`

Messages from the server, in order:

1. `{"type":"hello","matchId","lastSeq","serverTime","watching","instance"}`
2. If `since` was given, every missed ball (`seq > since`) in order, then `{"type":"replay_done","lastSeq","replayed"}`.
3. Live messages:
   - `{"type":"ball","seq",...}`: the full delivery plus the score snapshot after it, with `seq` strictly increasing.
   - `commentary` (`{seq, text, source}`): arrives separately so the AI never delays a ball.
   - `chat`, `leaderboard`, `innings_summary`, `match_start`, `match_end`, `presence`.

The client may send `{"type":"ping"}`; the server pings every 25 s and drops dead sockets.

## Repository layout

```
shared/cricket/     pure scoring engine (the server and the browser use the same code)
server/src/
  db/               schema.sql, pg / PGlite adapter, advisory-lock leader election
  services/         auth, matches (the single write path), predictions, chat, push, rate limits
  realtime/         WebSocket hub (replay, ordering, gap repair, backpressure), Redis/local bus
  sim/              ball simulator and fictional teams
  ai/               LLM client, grounding checks, commentary, Ask, moderation, summaries
  routes/api.js     HTTP API
web/src/            React client: pages, components, useMatchStream (reconnect and resume)
scripts/            contract-check, ws-loadtest, gen-icons
docs/               ARCHITECTURE.md, WALKTHROUGH.md
```

**New here? Read [`SETUP_GUIDE.md`](SETUP_GUIDE.md)** for a step-by-step guide from zip file to live link.

## Docs

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md): components, data model, the ball write path, realtime, the AI pipeline, and the trade-offs.
- [`docs/WALKTHROUGH.md`](docs/WALKTHROUGH.md): answers to the three walkthrough questions (reconnect, AI grounding, 100k fans).

## Configuration

See [`.env.example`](.env.example). Everything is optional for local runs. Production needs `DATABASE_URL`, needs `REDIS_URL` when running more than one instance, and should set `JWT_SECRET`, `ADMIN_PASSWORD` and one LLM key.

## Deploy

- **Render:** `render.yaml` is a Blueprint for 2 instances, Postgres, and Key Value (Redis). Set `GROQ_API_KEY` and `ADMIN_PASSWORD`.
- **Fly.io:** `fly.toml` (instructions inside). Machines never auto-stop, so the demo match stays live.
- **Any Docker host:** the `Dockerfile` builds one image that serves both the API and the client on `:8080`.

Teams, players and venues are fictional. All match data comes from the simulator.
