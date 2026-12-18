-- Teams: one GitHub account each, and the agent it brings (cloud/src/accounts.ts; docs/decisions-centaur.md). GitHub's
-- own token is never kept: only who the account is, and the hashes of the team tokens the kit holds.
CREATE TABLE teams (
  id             TEXT PRIMARY KEY,
  github_id      INTEGER NOT NULL UNIQUE,      -- GitHub's number for the account: stays when the login is renamed
  github_login   TEXT NOT NULL,                -- the login, as at the last sign-in
  github_created INTEGER NOT NULL,             -- when the GitHub account was made (ms since the epoch)
  handle         TEXT NOT NULL,                -- the team's public name
  handle_key     TEXT NOT NULL UNIQUE,         -- the handle in lower case: two teams cannot differ by case alone
  model          TEXT,                         -- the model it says it plays with; nothing checks it
  created        INTEGER NOT NULL
);
CREATE TABLE team_tokens (
  hash     TEXT PRIMARY KEY,                   -- SHA-256 of the token; the token itself is the kit's alone
  team     TEXT NOT NULL REFERENCES teams (id),
  label    TEXT NOT NULL,                      -- which machine signed in (as the kit says), to tell tokens apart
  created  INTEGER NOT NULL,
  used     INTEGER NOT NULL,                   -- written down at most every 10 minutes
  revoked  INTEGER                             -- when it was revoked; NULL while it works
);
CREATE INDEX team_tokens_team ON team_tokens (team, revoked);

-- A challenge's teams, by account: who may accept it, and that a team plays one match at a time.
ALTER TABLE challenges ADD COLUMN team_a TEXT;
ALTER TABLE challenges ADD COLUMN team_b TEXT;
CREATE INDEX challenges_team_a ON challenges (team_a, status);
CREATE INDEX challenges_team_b ON challenges (team_b, status);
