-- How worth watching a finished match is (src/commentary/interest.ts), worked out when it ends: `interest` 0-100,
-- `pitch` a cheap model's one line on why, `interest_json` the signals and scores behind them. Null until scored.
-- For choosing matches to commentate only: a commentator never reads them.
ALTER TABLE matches ADD COLUMN interest INTEGER;
ALTER TABLE matches ADD COLUMN pitch TEXT;
ALTER TABLE matches ADD COLUMN interest_json TEXT;
