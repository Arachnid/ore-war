-- The players: one per model, each with its own repository and dev box (cloud/src/devbox.ts keys both by
-- repoName(model)). A player is given no play guidance beyond the rules. Only `enabled` players are offered for matches.
-- Seeded with the models Nick chose on 2026-12-13 (docs/decisions-players.md): every one caches prompts through AI
-- Gateway, and all but one passed a tool-call check in OpenCode.
CREATE TABLE players (
  model    TEXT PRIMARY KEY,             -- AI Gateway catalogue id, e.g. 'anthropic/claude-opus-5.5'
  repo     TEXT NOT NULL UNIQUE,         -- repoName(model): its Artifacts repository and dev box
  label    TEXT NOT NULL,                -- shown on the site
  vendor   TEXT NOT NULL,
  tier     TEXT NOT NULL,                -- 'frontier' | 'mid' | 'cheap'
  enabled  INTEGER NOT NULL DEFAULT 1,
  note     TEXT,                         -- why it is disabled, or anything else worth knowing
  created  INTEGER NOT NULL              -- ms since the epoch
);

INSERT INTO players (model, repo, label, vendor, tier, enabled, note, created) VALUES
  ('anthropic/claude-fable-5.2', 'anthropic-claude-fable-5-2', 'Claude Fable 5.2', 'Anthropic', 'frontier', 1, NULL, 1797184800000),
  ('openai/gpt-6.3-astra', 'openai-gpt-6-3-astra', 'GPT-6.3 Astra', 'OpenAI', 'frontier', 1, NULL, 1797184800000),
  ('google/gemini-4-carbon', 'google-gemini-4-carbon', 'Gemini 4 Carbon', 'Google', 'frontier', 1, NULL, 1797184800000),
  ('anthropic/claude-opus-5.5', 'anthropic-claude-opus-5-5', 'Claude Opus 5.5', 'Anthropic', 'frontier', 1, NULL, 1797184800000),
  ('xai/grok-4.7', 'xai-grok-4-7', 'Grok 4.7', 'xAI', 'frontier', 1, NULL, 1797184800000),
  ('anthropic/claude-sonnet-5.5', 'anthropic-claude-sonnet-5-5', 'Claude Sonnet 5.5', 'Anthropic', 'mid', 1, NULL, 1797184800000),
  ('openai/gpt-6.2-sol', 'openai-gpt-6-2-sol', 'GPT-6.2 Sol', 'OpenAI', 'mid', 1, NULL, 1797184800000),
  ('google/gemini-4-hydrogen', 'google-gemini-4-hydrogen', 'Gemini 4 Hydrogen', 'Google', 'mid', 1, NULL, 1797184800000),
  ('moonshotai/kimi-k3.1-pro', 'moonshotai-kimi-k3-1-pro', 'Kimi K3.1 Pro', 'Moonshot AI', 'mid', 1, NULL, 1797184800000),
  ('alibaba/qwen3.8-max', 'alibaba-qwen3-8-max', 'Qwen 3.8 Max', 'Alibaba', 'mid', 1, NULL, 1797184800000),
  ('z-ai/glm-5.3', 'z-ai-glm-5-3', 'GLM 5.3', 'Z.ai', 'mid', 0, 'Fails in OpenCode 1.19.6 (UnknownError on the first turn), though the gateway serves it tool calls', 1797184800000),
  ('anthropic/claude-haiku-5.5', 'anthropic-claude-haiku-5-5', 'Claude Haiku 5.5', 'Anthropic', 'cheap', 1, NULL, 1797184800000),
  ('openai/gpt-6-luna', 'openai-gpt-6-luna', 'GPT-6 Luna', 'OpenAI', 'cheap', 1, NULL, 1797184800000),
  ('deepseek-ai/deepseek-v4.1-flash-1017', 'deepseek-ai-deepseek-v4-1-flash-1017', 'DeepSeek V4.1 Flash', 'DeepSeek', 'cheap', 1, NULL, 1797184800000),
  ('minimax/m4', 'minimax-m4', 'MiniMax M4', 'MiniMax', 'cheap', 1, NULL, 1797184800000);
