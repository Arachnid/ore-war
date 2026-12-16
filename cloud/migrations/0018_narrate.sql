-- Players asked to summarise their thinking in plain text (cloud/devbox/NARRATE.md, added to the box's AGENTS.md):
-- for models whose reasoning never comes back through the gateway, so spectators and the commentator can follow
-- them. On for OpenAI's, whose chat completions return no reasoning at any setting (checked 2026-12-16); Claude and
-- Gemini return thinking summaries (cloud/src/devbox.ts asks for them), Grok and the open-weights models their reasoning.
ALTER TABLE players ADD COLUMN narrate INTEGER NOT NULL DEFAULT 0;
UPDATE players SET narrate = 1 WHERE model LIKE 'openai/%';
