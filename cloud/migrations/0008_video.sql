-- A commentary's shareable video, made by the render service (cloud/src/renderer.ts) from the cut as voiced.
ALTER TABLE matches ADD COLUMN video TEXT NOT NULL DEFAULT 'none';   -- 'none' | 'rendering' | 'done' | 'failed'
ALTER TABLE matches ADD COLUMN video_error TEXT;                     -- why it failed; safe to show
ALTER TABLE matches ADD COLUMN video_key TEXT;                       -- R2 key of the MP4, once made
