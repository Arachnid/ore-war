-- Rated series: prepared setups played against each other over many free games (src/server/series.ts), uploaded by
-- the owner. `summary` is the series without its games (JSON, a SeriesSummary); the whole file is in R2 under
-- `file_key`. Pairs marked `rated` in the summary count towards the model ratings, in the order of `created`.
CREATE TABLE series (
  id        TEXT PRIMARY KEY,
  created   INTEGER NOT NULL,     -- ms since the epoch
  summary   TEXT NOT NULL,
  file_key  TEXT NOT NULL
);
CREATE INDEX series_created ON series (created DESC, id);
