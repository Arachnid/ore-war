-- Challenges: a match between two teams, each a person and the agent they bring, started from a link
-- (cloud/src/challenge.ts; docs/decisions-centaur.md). One team makes a challenge, another accepts it, and the match
-- begins when both are waiting. Of a team's token only its hash is kept: the match's door knows the team by it.
CREATE TABLE challenges (
  code      TEXT PRIMARY KEY,
  created   INTEGER NOT NULL,            -- ms since the epoch
  expires   INTEGER NOT NULL,            -- when it lapses, if its match has not begun
  status    TEXT NOT NULL,               -- 'open' | 'accepted' | 'starting' (one request is starting the match) | 'playing' | 'failed'
  changed   INTEGER NOT NULL,            -- when the status last changed
  name_a    TEXT NOT NULL,               -- the challenger's team
  hash_a    TEXT NOT NULL,
  heard_a   INTEGER NOT NULL DEFAULT 0,  -- when its `orewar wait` was last heard
  name_b    TEXT,                        -- the team that accepted
  hash_b    TEXT,
  heard_b   INTEGER NOT NULL DEFAULT 0,
  match_id  TEXT,                        -- the match it became
  error     TEXT                         -- why its match did not start
);
CREATE INDEX challenges_created ON challenges (created);
