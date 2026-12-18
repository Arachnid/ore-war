-- Strangers' text (docs/decisions-centaur.md): a team can refuse direct messages from the other side, and the public
-- text of a finished ranked match is read by a moderation model before the match is listed.

-- 0: the team takes no direct messages (`orewar team --dms off`).
ALTER TABLE teams ADD COLUMN dms INTEGER NOT NULL DEFAULT 1;
-- Whether each side of a challenge takes none, as its team had it set when it joined the challenge.
ALTER TABLE challenges ADD COLUMN quiet_a INTEGER NOT NULL DEFAULT 0;
ALTER TABLE challenges ADD COLUMN quiet_b INTEGER NOT NULL DEFAULT 0;

-- What moderation made of a team match's public text: NULL not read yet, 'ok' (listed), or why it is not listed
-- ('flagged: ...', 'hidden: ...' by the admin, 'unchecked: ...' when it could not be read).
ALTER TABLE matches ADD COLUMN moderation TEXT;
CREATE INDEX matches_moderation ON matches (moderation, status);

-- Reports of a match's text, from its page: for the admin to read. `ip_hash` as in `creations`, for the rate limit.
CREATE TABLE reports (
  match    TEXT NOT NULL,
  at       INTEGER NOT NULL,
  ip_hash  TEXT NOT NULL,
  reason   TEXT NOT NULL
);
CREATE INDEX reports_at ON reports (at);
CREATE INDEX reports_ip ON reports (ip_hash, at);
