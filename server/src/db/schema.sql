-- Krikbuzz Live schema. Idempotent: safe to run on every boot.

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id            BIGSERIAL PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One row per match. For the looping demo match each full game is a "cycle";
-- seq keeps increasing across cycles so reconnect-with-since always works.
CREATE TABLE IF NOT EXISTS matches (
  id              TEXT PRIMARY KEY,
  title           TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'live', 'completed')),
  loop            BOOLEAN NOT NULL DEFAULT false,
  sim_running     BOOLEAN NOT NULL DEFAULT false,
  sim_interval_ms INT NOT NULL DEFAULT 2500,
  max_overs       INT NOT NULL DEFAULT 20,
  cycle           INT NOT NULL DEFAULT 0,
  cycle_start_seq BIGINT NOT NULL DEFAULT 0,
  last_seq        BIGINT NOT NULL DEFAULT 0,
  cur_innings     INT NOT NULL DEFAULT 0,
  cur_over        INT NOT NULL DEFAULT -1,
  meta            JSONB NOT NULL DEFAULT '{}'::jsonb,
  result          JSONB,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS balls (
  match_id          TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  seq               BIGINT NOT NULL,
  cycle             INT NOT NULL,
  innings           SMALLINT NOT NULL,
  over_no           SMALLINT NOT NULL,
  data              JSONB NOT NULL,
  commentary        TEXT,
  commentary_source TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, seq)
);
CREATE INDEX IF NOT EXISTS balls_cycle_idx ON balls (match_id, cycle, seq);

CREATE TABLE IF NOT EXISTS predictions (
  id            BIGSERIAL PRIMARY KEY,
  match_id      TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  user_id       BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cycle         INT NOT NULL,
  innings       SMALLINT NOT NULL,
  over_no       SMALLINT NOT NULL,
  bucket        TEXT NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
  status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'scored', 'void')),
  points        INT NOT NULL DEFAULT 0,
  actual_runs   INT,
  actual_bucket TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  scored_at     TIMESTAMPTZ,
  -- the "one prediction per fan per over" rule lives in the database, not just in code
  UNIQUE (match_id, cycle, user_id, innings, over_no)
);
CREATE INDEX IF NOT EXISTS predictions_over_idx ON predictions (match_id, cycle, innings, over_no, status);
CREATE INDEX IF NOT EXISTS predictions_user_idx ON predictions (match_id, user_id);

CREATE TABLE IF NOT EXISTS chat_messages (
  id         BIGSERIAL PRIMARY KEY,
  match_id   TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  user_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text       TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'visible' CHECK (status IN ('visible', 'blocked')),
  moderation JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS chat_match_idx ON chat_messages (match_id, status, id DESC);

CREATE TABLE IF NOT EXISTS innings_summaries (
  match_id   TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  cycle      INT NOT NULL,
  innings    SMALLINT NOT NULL,
  summary    JSONB NOT NULL,
  source     TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, cycle, innings)
);

CREATE TABLE IF NOT EXISTS match_results (
  match_id   TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  cycle      INT NOT NULL,
  meta       JSONB NOT NULL,
  result     JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, cycle)
);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint   TEXT PRIMARY KEY,
  match_id   TEXT,
  user_id    BIGINT,
  keys       JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
