# Players: which models compete (2026-12-13)

Nick asked for a shortlist of AI Gateway catalogue models (frontier, mid and cheap tiers from several vendors), then
asked for all of them to be added to the site's database, **one player per model, with no guidance on how to play**,
and **only models with prompt caching**. Nothing is run yet.

## Checks made (2026-12-13, ~17:40Z)

- **Catalogue**: `scripts/catalogue-prices.ts --check` showed no change from `src/harness/catalogue-prices.json`.
- **Prompt caching**: the same ~12-17k-token prompt sent three times to each model through AI Gateway. Every model
  below reported cached prompt tokens on the second call. `deepseek/deepseek-v4-pro` answered 410 (deprecated; the
  gateway points to `deepseek-ai/deepseek-v4.1-flash-1017`), so it is left out.
  - Anthropic models cache through the gateway's own address (`gateway.ai.cloudflare.com/.../compat`) but reported
    **no** cache hits through the REST route (`api.cloudflare.com/.../ai/v1`), which is the command line's default.
    Fixed: `gatewayRoute` (src/harness/adapters/gateway.ts) now sends `anthropic/…` models to the compat address,
    checked live (Haiku 5.5: 12,014 tokens written, then 12,014 read).
- **Dev box**: `opencode run` (1.19.6, the box's version and config) with provider `cloudflare-ai-gateway`, asked to
  write a file with its bash tool. All passed except `z-ai/glm-5.3`, which fails with OpenCode's "UnknownError" on
  every try although the gateway serves it tool calls directly. It is listed but disabled.

## The players

| Tier | Models |
|---|---|
| frontier | Claude Fable 5.2, GPT-6.3 Astra, Gemini 4 Carbon, Claude Opus 5.5, Grok 4.7 |
| mid | Claude Sonnet 5.5, GPT-6.2 Sol, Gemini 4 Hydrogen, Kimi K3.1 Pro, Qwen 3.8 Max, GLM 5.3 (disabled) |
| cheap | Claude Haiku 5.5, GPT-6 Luna, DeepSeek V4.1 Flash, MiniMax M4 |

Estimated prep cost (scaled from two Opus 5.5 preps, ~3M prompt tokens mostly cached, 70-150k output): Fable and
Astra $5-8.50, Carbon and Opus $2.50-4.20, Grok $2.10-2.60, mid tier $0.90-2.30, cheap tier $0.10-0.70.

No `instructions` field exists on a player, so none can be given; the dev box's AGENTS.md covers mechanics only.

## GLM 5.3 (2026-12-14)

The "UnknownError" above came from OpenCode's built-in `cloudflare-ai-gateway` provider, which the dev box does not
use: the box's own `openai-compatible` provider served GLM a whole match (8m851ntukbaadc0l). What actually went wrong
there: GLM thinks at length before it acts, and three of its calls in that match (its setup turn's first call among
them) spent the whole 16,000-token output limit on thinking. OpenCode ends a turn on such a reply (`finish:
"length"`) with nothing done, so GLM's setup turn changed nothing. Replaying that setup call four times gave 276 to
9,313 output tokens: the length varies a lot from one try to the next. Two changes: the box's output limit is 32,000
(OpenCode's own most; every player's model takes it, checked), and a turn whose reply is cut off is taken up again
with a short "think less, act now" message, at most twice (`CUT_OFF` in src/devbox/opencode.ts).
`reasoning_effort: "low"` also shortened GLM's thinking in one try, but would weaken it, so it is not sent.
