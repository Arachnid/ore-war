-- A commentary's production: its spoken lines voiced (cloud/src/studio.ts). The clips are in R2 under
-- `voice_prefix`; the voiced shots file replaces the match's `shots_key` once every line has its clip.
ALTER TABLE matches ADD COLUMN production TEXT NOT NULL DEFAULT 'none';   -- 'none' | 'voicing' | 'done' | 'failed'
ALTER TABLE matches ADD COLUMN production_error TEXT;                      -- why it failed; safe to show
ALTER TABLE matches ADD COLUMN production_spend TEXT;                      -- JSON: {model, characters, usd}
ALTER TABLE matches ADD COLUMN voice_prefix TEXT;                          -- R2 prefix of the clips, once voiced
