---
agent:
  instructions: "Use this search API to find relevant content across this site with keywords or natural-language queries, instead of crawling individual pages. Results are returned in Markdown."
  endpoint: "https://developers.cloudflare.com/.well-known/search?q={query}"
  method: "GET"
  documentation: "https://developers.cloudflare.com/ai-search/how-to/search-for-agents/"
description: Claude Haiku 5.5 is a fast, cost-efficient model for high-volume, latency-sensitive tasks such as classification, extraction, routing, and subagent work.
title: Claude Haiku 5.5
image: https://developers.cloudflare.com/og-docs.png
---

[Skip to content](#main-content)

> Documentation Index  
> Fetch the complete documentation index at: https://developers.cloudflare.com/llms.txt  
> Use this file to discover all available pages before exploring further.

![Anthropic logo](https://examples.aig.cloudflare.com/provider-icons/anthropic/brand-9001490b567aa2dc.svg)![Anthropic logo](https://examples.aig.cloudflare.com/provider-icons/anthropic/brand-dark-1a8cb0f898489f73.svg)

# Claude Haiku 5.5

Text Generation • Anthropic

Model ID

`anthropic/claude-haiku-5.5` Copy

Use with the [Workers AI binding](https://developers.cloudflare.com/ai-gateway/usage/worker-binding-methods/), the AI Gateway [REST API](https://developers.cloudflare.com/ai-gateway/usage/rest-api/), or the [Unified API](https://developers.cloudflare.com/ai-gateway/usage/chat-completion/).

Calling the provider directly? Use the provider's model name instead, including with [provider-native endpoints](https://developers.cloudflare.com/ai-gateway/usage/providers/) or the provider's own SDK. For example, Anthropic's name for `anthropic/claude-opus-4.8` is `claude-opus-4-8`.

- Third-party
- Zero data retention

Claude Haiku 5.5 is a fast, cost-efficient model for high-volume, latency-sensitive tasks such as classification, extraction, routing, and subagent work.

| Model Info | |
| --- | --- |
| Context Window [↗](https://developers.cloudflare.com/workers-ai/platform/glossary/) | 1,000,000 tokens |
| Terms and License | [link ↗](https://www.anthropic.com/legal/commercial-terms) |
| More information | [link ↗](https://platform.claude.com/docs/en/models/haiku-5-5/overview) |
| Zero data retention | Yes |
| Request formats | Anthropic Messages |

## Providers

These providers serve this model, in order of preference. To choose providers for a request, use the provider ID with [multi-provider routing](https://developers.cloudflare.com/ai-gateway/features/routing/multi-provider-routing/).

| Provider | ID | Pricing |
| --- | --- | --- |
| ![](https://examples.aig.cloudflare.com/provider-icons/anthropic/brand-9001490b567aa2dc.svg)![](https://examples.aig.cloudflare.com/provider-icons/anthropic/brand-dark-1a8cb0f898489f73.svg) [Anthropic ↗](https://www.anthropic.com/) | `anthropic` | <ul><li>Short-context input: $0.10 per 1M tokens</li><li>Short-context output: $0.50 per 1M tokens</li><li>Long-context input: $0.50 per 1M tokens</li><li>Long-context output: $2.50 per 1M tokens</li><li>Long-context cache write: $0.625 per 1M tokens</li><li>Long-context cached input: $0.05 per 1M tokens</li><li>Short-context cache write: $0.125 per 1M tokens</li><li>Short-context cached input: $0.01 per 1M tokens</li></ul> |
| ![](https://examples.aig.cloudflare.com/provider-icons/google/brand-475df4ceb2e4354e.svg)![](https://examples.aig.cloudflare.com/provider-icons/google/brand-dark-553c4f8d640e5a3c.svg) [Google ↗](https://ai.google/) | `google-vertex-ai` | <ul><li>Short-context input: $0.10 per 1M tokens</li><li>Short-context output: $0.50 per 1M tokens</li><li>Long-context input: $0.50 per 1M tokens</li><li>Long-context output: $2.50 per 1M tokens</li><li>Long-context cache write: $0.625 per 1M tokens</li><li>Long-context cached input: $0.05 per 1M tokens</li><li>Short-context cache write: $0.125 per 1M tokens</li><li>Short-context cached input: $0.01 per 1M tokens</li></ul> |

