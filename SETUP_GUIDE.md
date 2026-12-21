# Krikbuzz Live: setup and submission guide

This guide takes you from the zip file to a live link you can submit. Follow it top to bottom.

The code is finished and tested: 62 automated tests pass, a 17-check API contract test passes, and a 100-client load test passes. What's left are the steps that need **your own accounts**:

| # | Step | Time | Needs |
|---|---|---|---|
| 1 | Run it on your computer | 10 min | Node.js 22 |
| 2 | Get a free AI key (Groq) | 5 min | Email to sign up |
| 3 | Put the code on GitHub | 10 min | GitHub account |
| 4 | Deploy it to get the live link | 15–20 min | Render account (paid plan, see step 4) |
| 5 | Check the live link | 5 min | |
| 6 | Submit | | |

---

## Step 1: Run it on your computer

### 1.1 Install the tools (once)

- **Node.js 22 or newer**: https://nodejs.org (pick the LTS installer). To check, run `node -v` in a terminal; it should print `v22.x` or higher.
- **Git**: https://git-scm.com/downloads. To check, run `git --version`.
- *Optional:* **Docker Desktop** (https://www.docker.com/products/docker-desktop), needed only for step 1.4.

### 1.2 Unzip and start

1. Unzip `krikbuzz-live.zip` somewhere simple, for example `Desktop\krikbuzz-live`.
2. Open a terminal **in that folder**. On Windows, open the folder in Explorer, click the address bar, type `cmd` and press Enter.
3. Run:

```bash
npm install
npm run build
npm start
```

4. Open **http://localhost:8080/match/demo**. You should see a live match with a new ball every 2.5 seconds.

You don't need a database or anything else for this. Locally, the app uses a built-in Postgres (PGlite) and saves its data in the `data/` folder.

To stop the server, press `Ctrl + C` in the terminal.

### 1.3 Try everything

| Try this | Where |
|---|---|
| Live score, ball-by-ball feed, scorecard, charts | `/match/demo` |
| Create a fan account, predict the next over, see the leaderboard | **Predict** and **Ranks** tabs |
| Chat (try an insult: it gets blocked; send 6 messages fast: the 6th is rate-limited) | **Chat** tab |
| Ask the match: "Who is the top scorer?", or "What did Kohli eat?" (it refuses) | **Ask** tab (the mic button supports voice) |
| Admin control room: bowl a six or a wicket, pause, change speed, restart | Log in as admin, then go to `/admin` |

**Admin login (local default):** `admin@krikbuzz.live` / `KrikbuzzAdmin#2026`

### 1.4 (Optional) Run the two-server version with Docker

This is the "good to have" G1 setup: two app servers behind a load balancer, sharing Postgres and Redis.

```bash
docker compose up --build
```

Then open http://localhost:8080 as before. To show that it survives a server dying, run `docker compose stop app2` while the match is running: the match keeps going. Run `docker compose down` to stop everything.

---

## Step 2: Get a free AI key (Groq)

Without a key, the app still works. Commentary comes from templates, and Ask the match answers common questions from the stats. **With a key, you get real AI commentary, AI answers to any question, AI moderation, and AI innings summaries.** The judges look for these, so do this step.

1. Go to **https://console.groq.com** and sign up (free).
2. In the left menu, open **API Keys**, click **Create API Key**, and copy the key (it starts with `gsk_`).
3. In the project folder, make a copy of `.env.example` and name it `.env`.
4. Open `.env` in Notepad and add this line (with your key):

```
GROQ_API_KEY=gsk_your_key_here
```

5. Restart the server (`Ctrl + C`, then `npm start`).
6. To check that the key works, log in as admin, open `/admin`, and look at the **System** card. **AI mode** should start with `groq:` followed by a model name, not `deterministic (no key)`. Within a few balls, commentary lines in the feed get an **AI** badge.

> **Never share `.env` or upload it to GitHub.** It's already excluded by `.gitignore`. If a key ever leaks, delete it in the Groq console and make a new one.

*Alternative:* a Google Gemini key also works. Get one at https://aistudio.google.com ("Get API key") and use `GEMINI_API_KEY=...` instead.

---

## Step 3: Put the code on GitHub

The judges look at the commit history, and the zip already contains it (in the hidden `.git` folder). Push it as it is; don't start a new repository from scratch.

1. Sign in at https://github.com and click **New repository**.
   - Name: `krikbuzz-live`
   - Public or private, whichever the competition asks for.
   - **Don't** tick "Add a README" or ".gitignore"; the repository must be empty.
2. In the project folder, run the commands below. Replace `YOUR-USERNAME`, and set your own name and email on the two `config` lines.

```bash
git config user.name "Your Name"
git config user.email "you@example.com"
git remote add origin https://github.com/YOUR-USERNAME/krikbuzz-live.git
git branch -M main
git push -u origin main
```

3. Refresh the GitHub page; you should see the code.
4. Open the **Actions** tab. The CI workflow runs the tests and the two-server Docker test automatically on every push, and you want a green tick there.

> If `git remote add` says "remote origin already exists", run `git remote set-url origin https://github.com/YOUR-USERNAME/krikbuzz-live.git` instead.

---

## Step 4: Deploy it to get the live link (Render)

Render builds the app from GitHub and runs it. The project includes `render.yaml`, which sets up everything in one go:

- 2 app servers
- a Postgres database
- Redis

**About cost:** the demo match has to be **live all the time**, and Render's free web plan sleeps after 15 minutes without visitors. So `render.yaml` uses the paid **Starter** plan for the app and the **basic** Postgres plan; Redis ("Key Value") is free. Check the current prices at https://render.com/pricing before you start; you can delete everything after the competition to stop the charges.

*Cheaper option:* in `render.yaml`, change `numInstances: 2` to `numInstances: 1`, then commit and push. All the mandatory features still work. The two-server feature (G1) is still demonstrated by the Docker setup and the CI run.

### Deploy

1. Sign up at **https://render.com** using **Sign in with GitHub**.
2. Click **New +**, then **Blueprint**.
3. Choose your `krikbuzz-live` repository. Render reads `render.yaml` and lists 3 resources: `krikbuzz-live`, `krikbuzz-redis` and `krikbuzz-db`.
4. Render asks for values it can't guess. Fill them in:
   - `ADMIN_PASSWORD`: choose a strong password. **Write it down**; the judges need it to test the admin-only endpoint.
   - `GROQ_API_KEY`: the key from step 2.
   - `GEMINI_API_KEY`: leave it empty, unless you use Gemini instead of Groq.
5. Click **Apply**. The first build takes about 5–10 minutes. You can watch it under the `krikbuzz-live` service, in **Logs**.
6. When it says **Live**, your link is at the top of the service page, something like `https://krikbuzz-live.onrender.com` (yours may differ). Open `https://<your-link>/match/demo`.

### Notes

- **Updating the app later:** push to GitHub (`git push`) and Render redeploys automatically.
- **Changing the admin password later:** change `ADMIN_PASSWORD` in Render (service, then **Environment**) and save. The app restarts and uses the new password.
- **Other platforms:** `fly.toml` (Fly.io) is also included, with instructions inside the file. Any host that can run a Dockerfile works, but you need to give it `DATABASE_URL` (Postgres) and, for more than one server, `REDIS_URL`.

---

## Step 5: Check the live link

Run these on your computer, in the project folder. Replace the URL with yours, and the password with the one from step 4.

**Windows (cmd):**
```bat
set ADMIN_PASSWORD=your-admin-password
node scripts/contract-check.js https://krikbuzz-live.onrender.com
node scripts/ws-loadtest.js --url https://krikbuzz-live.onrender.com --clients 50 --seconds 30
```

**Mac/Linux:**
```bash
ADMIN_PASSWORD=your-admin-password node scripts/contract-check.js https://krikbuzz-live.onrender.com
node scripts/ws-loadtest.js --url https://krikbuzz-live.onrender.com --clients 50 --seconds 30
```

You want both to end with **PASS**, or with `17 passed, 0 failed`. The load test is the same kind of test the judges run: 50 fans connected at once.

The contract check adds 2 test fans, 1 prediction and a few chat messages, and bowls 1 extra ball. That's harmless.

---

## Step 6: Submit

Put these in the submission form:

- **Live link:** `https://<your-link>` (the demo match is at `/match/demo`)
- **Repository:** `https://github.com/YOUR-USERNAME/krikbuzz-live`
- **Admin login for the judges:** `admin@krikbuzz.live` / *(your ADMIN_PASSWORD)*
- **Docs:** `README.md`, `docs/ARCHITECTURE.md`, and `docs/WALKTHROUGH.md`

**For the walkthrough / interview,** read `docs/WALKTHROUGH.md` beforehand. It answers the three questions they will ask:

1. How does a reconnecting fan get the balls they missed?
2. How do we stop the AI from inventing stats?
3. What breaks first at 100k fans?

`docs/ARCHITECTURE.md` explains how the whole system fits together.

---

## Troubleshooting

| Problem | Fix |
|---|---|
| `npm` or `node` is "not recognized" | Install Node.js 22, then **open a new terminal** |
| `npm start` says the port is in use | Something else is using port 8080. Close it, or run on another port: `set PORT=3000 && npm start` (Windows) or `PORT=3000 npm start` (Mac/Linux) |
| The page is blank or shows an old version | Run `npm run build` again, then hard-refresh the browser with `Ctrl + Shift + R` |
| Admin shows "AI mode: deterministic" | The key is missing or wrong. Check that `.env` (locally) or the Render Environment tab contains `GROQ_API_KEY=gsk_...`, then restart |
| The AI feels slow or some commentary has no AI badge | That's by design: the free Groq tier has rate limits, so the app sends a share of balls to the AI and uses templates for the rest. The feed never waits for the AI |
| Render build fails | Open **Logs** on the service and read the first red error. The most common cause is pushing without `package-lock.json`, so make sure it's on GitHub |
| Render shows the app as unhealthy | Check that the database finished creating (`krikbuzz-db` should say *Available*), then use **Manual Deploy**, then **Deploy latest commit** |
| `git push` asks for a password | GitHub needs a token, not your password: https://github.com/settings/tokens, **Generate new token (classic)**, tick **repo**, and paste the token as the password. Or install **GitHub Desktop** and push from there |
| You want to reset local data | Stop the server and delete the `data/` folder |

## Where things are

```
README.md               overview, API reference, WebSocket protocol, test results
SETUP_GUIDE.md          this file
docs/                   architecture and walkthrough answers
server/                 API, WebSocket hub, simulator, AI services, tests
web/                    the website (React)
shared/                 cricket scoring engine used by both
scripts/                contract check, load test, icon generator
Dockerfile, docker-compose.yml, render.yaml, fly.toml, .github/workflows/ci.yml
```
