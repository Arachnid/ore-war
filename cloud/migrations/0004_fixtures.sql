-- Scheduled matches ("fixtures"): an admin queues a match request and a time; the Worker's cron starts each one
-- when its time comes (cloud/src/fixtures.ts). The request holds no secret: models are paid for by the account.
CREATE TABLE fixtures (
  id        TEXT PRIMARY KEY,
  created   INTEGER NOT NULL,            -- ms since the epoch
  run_at    INTEGER NOT NULL,            -- when to start it
  status    TEXT NOT NULL,               -- 'scheduled' | 'starting' (claimed by a cron run) | 'started' | 'failed' | 'cancelled'
  request   TEXT NOT NULL,               -- JSON: the match request as validated when it was scheduled
  public    INTEGER NOT NULL DEFAULT 1,
  claimed   INTEGER,                     -- when a cron run took it
  match_id  TEXT,                        -- the match it became
  error     TEXT                         -- why it did not start
);
CREATE INDEX fixtures_due ON fixtures (status, run_at);
