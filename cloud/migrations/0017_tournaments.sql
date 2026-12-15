-- Tournaments (src/server/tournament.ts, cloud/src/tournaments.ts). A series has a name; each tournament of it is
-- named by the series and the month it starts ("Open Weights Cup Dec 2026"). Its games are played through the
-- fixtures queue, one fixture per game, which the cron makes as each game's turn comes.
CREATE TABLE tournament_series (
  slug         TEXT PRIMARY KEY,          -- 'open-weights-cup'
  name         TEXT NOT NULL,
  description  TEXT,
  created      INTEGER NOT NULL
);
CREATE TABLE tournaments (
  id         TEXT PRIMARY KEY,
  series     TEXT NOT NULL,               -- tournament_series.slug
  month      TEXT NOT NULL,               -- '2026-12'; a second that month '2026-12-2'
  status     TEXT NOT NULL,               -- 'scheduled' | 'running' | 'paused' | 'done' | 'cancelled'
  start_at   INTEGER NOT NULL,            -- ms since the epoch
  created    INTEGER NOT NULL,
  config     TEXT NOT NULL,               -- JSON TournamentConfig
  withdrawn  TEXT NOT NULL DEFAULT '[]',  -- JSON Withdrawal[]
  winner     TEXT,                        -- the winning model, once over
  finished   INTEGER,
  UNIQUE (series, month)
);
CREATE TABLE tournament_games (
  id          TEXT PRIMARY KEY,
  tournament  TEXT NOT NULL,
  stage       TEXT NOT NULL,              -- 'prior' | 'swiss' | 'playoff'
  round       INTEGER NOT NULL,
  slot        INTEGER NOT NULL,
  a           TEXT NOT NULL,              -- models by catalogue id
  b           TEXT,                       -- null for a bye
  status      TEXT NOT NULL,              -- 'waiting' | 'scheduled' | 'live' | 'done' | 'void' | 'dropped'
  winner      TEXT,                       -- null for a draw or while undecided
  match_id    TEXT,
  fixture_id  TEXT,
  replay_of   TEXT,                       -- the void game this plays again
  started     INTEGER,                    -- when its fixture was queued
  note        TEXT,
  created     INTEGER NOT NULL
);
CREATE INDEX tournament_games_of ON tournament_games (tournament);
CREATE INDEX tournament_games_match ON tournament_games (match_id);
-- The tournament game a fixture plays, so the fixtures desk can say so.
ALTER TABLE fixtures ADD COLUMN tournament_game TEXT;
-- What each side took from its enemies (src/replay/tally.ts), JSON {destroyed: number[], captured: number[]} by
-- faction, worked out from the replay when the match is scored: the tournament tiebreak.
ALTER TABLE matches ADD COLUMN tally TEXT;
