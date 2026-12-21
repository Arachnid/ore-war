-- The lobby: teams waiting for a ranked match (cloud/src/lobby.ts; docs/decisions-centaur.md). A row is a team in the
-- queue; once paired it names the challenge its match is in, until the team has been told.
CREATE TABLE lobby (
  team    TEXT PRIMARY KEY REFERENCES teams (id),
  joined  INTEGER NOT NULL,      -- when it joined the queue (ms since the epoch): the longer it waits, the wider the band
  heard   INTEGER NOT NULL,      -- when its `orewar wait` last asked: a team not heard from lately is not paired
  seat    TEXT NOT NULL,         -- SHA-256 of the token the kit made for its seat at the match's door
  mu      REAL NOT NULL,         -- its skill when it joined, to pair it with a team near it
  code    TEXT                   -- the challenge it was paired into; NULL while it waits
);
CREATE INDEX lobby_waiting ON lobby (code, heard);

-- A challenge the lobby paired, for the ladder (rather than one sent by link).
ALTER TABLE challenges ADD COLUMN ranked INTEGER NOT NULL DEFAULT 0;
CREATE INDEX challenges_ranked ON challenges (ranked, status);
