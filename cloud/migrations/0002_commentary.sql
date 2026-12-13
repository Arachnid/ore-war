-- A match's commentary: notes and shots written by a commentator model once the match is over.
-- The files are in R2 beside the replay, under `notes_key` and `shots_key`.
ALTER TABLE matches ADD COLUMN commentary TEXT NOT NULL DEFAULT 'none';   -- 'none' (not asked for) | 'running' (asked for, not over yet) | 'done' | 'failed'
ALTER TABLE matches ADD COLUMN commentary_spend TEXT;                     -- JSON: {model, usd, toolCalls, outputTokens}; null without a commentary
ALTER TABLE matches ADD COLUMN commentary_error TEXT;                     -- why it failed, or was cut short
ALTER TABLE matches ADD COLUMN notes_key TEXT;                            -- R2 key, once the notes are saved
ALTER TABLE matches ADD COLUMN shots_key TEXT;                            -- R2 key, once the shots are saved: the match has a cut
