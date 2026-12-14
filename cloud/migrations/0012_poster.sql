-- The match's poster (src/commentary/poster.ts): a JPEG still of its liveliest moment, for lists, its page and link
-- previews. Null until made.
ALTER TABLE matches ADD COLUMN poster_key TEXT;
