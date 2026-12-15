-- What happened in a finished match, for its page when it has no commentary: a tagline of at most 8 words and a
-- short paragraph, written by the same cheap-model call that scores its interest (cloud/src/interest.ts). Null until
-- scored, or when the model gave none. A commentator never reads them. The `pitch` column (0013) is no longer written.
ALTER TABLE matches ADD COLUMN auto_tagline TEXT;
ALTER TABLE matches ADD COLUMN auto_story TEXT;
