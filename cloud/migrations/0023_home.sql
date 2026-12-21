-- Orewar@home (docs/decisions-centaur.md): idle machines play ranked matches with local models, in a pool of their
-- own. The local model each side plays with, as its machine reports it (JSON: { model, digest }): on a team's row in
-- the queue, and on the two sides of the challenge the lobby pairs them into. NULL: not an @home row or match.
ALTER TABLE lobby ADD COLUMN home TEXT;
ALTER TABLE challenges ADD COLUMN home TEXT;
