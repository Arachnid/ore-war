-- Whether a match counts towards the model ratings (src/server/ratings.ts). Set when the match is created from
-- what its request allows, and cleared at the end if it did not finish with a result or was stopped by hand.
-- The ratings themselves are not stored: they are worked out from these rows.
ALTER TABLE matches ADD COLUMN rated INTEGER NOT NULL DEFAULT 0;
CREATE INDEX matches_rated ON matches (rated, status, finished, id);
