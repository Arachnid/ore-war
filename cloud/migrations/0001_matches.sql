-- The index of matches. The replay itself is in R2 under `replay_key`.
CREATE TABLE matches (
  id               TEXT PRIMARY KEY,
  created          INTEGER NOT NULL,            -- ms since the epoch
  finished         INTEGER,                     -- null while the match is live
  status           TEXT NOT NULL,               -- 'running' (starting, prep or playing) | 'done' | 'failed'
  map              TEXT NOT NULL,
  seed             INTEGER NOT NULL,
  ticks            INTEGER NOT NULL DEFAULT 0,
  tick_cap         INTEGER,
  factions         TEXT NOT NULL,               -- JSON: [{name, adapter, model, place}]
  spend            TEXT,                        -- JSON, as the runner reported it
  public           INTEGER NOT NULL DEFAULT 1,
  replay_key       TEXT,                        -- R2 key, once a replay is saved
  stop_token_hash  TEXT NOT NULL,               -- SHA-256 of the stop token; the token itself is never stored
  error            TEXT
);
CREATE INDEX matches_gallery ON matches (public, status, finished DESC, id DESC);
CREATE INDEX matches_live ON matches (status, created);

-- One row per accepted or attempted creation, for the per-address rate limit. `ip_hash` is a salted SHA-256.
CREATE TABLE creations (
  ip_hash  TEXT NOT NULL,
  at       INTEGER NOT NULL
);
CREATE INDEX creations_ip ON creations (ip_hash, at);
