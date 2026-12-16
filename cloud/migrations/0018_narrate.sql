-- How a dev box asks a player's model to think, so that its thinking comes back to us (checked through the gateway
-- 2026-12-16, with the bodies OpenCode sends):
-- effort: the reasoning effort sent with each call (low, medium or high), or NULL to send none and leave the model at
--   its own default. Claude thinks unasked but returns nothing of it; given an effort it returns a summary. "high" is
--   Anthropic's default (the thinking measured at it matched the thinking with none sent), so Claude's are set to it.
--   For other models an effort changes how hard they think: left unset.
-- narrate: asked to summarise its thinking in plain text (cloud/devbox/NARRATE.md, added to the box's AGENTS.md), for
--   models whose reasoning never comes back at any setting: OpenAI's.
ALTER TABLE players ADD COLUMN effort TEXT CHECK (effort IN ('low', 'medium', 'high'));
ALTER TABLE players ADD COLUMN narrate INTEGER NOT NULL DEFAULT 0;
UPDATE players SET effort = 'high' WHERE model LIKE 'anthropic/%';
UPDATE players SET narrate = 1 WHERE model LIKE 'openai/%';
