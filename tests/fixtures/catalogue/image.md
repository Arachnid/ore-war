---
agent:
  instructions: "Use this search API to find relevant content across this site with keywords or natural-language queries, instead of crawling individual pages. Results are returned in Markdown."
  endpoint: "https://developers.cloudflare.com/.well-known/search?q={query}"
  method: "GET"
  documentation: "https://developers.cloudflare.com/ai-search/how-to/search-for-agents/"
description: FLUX.1 Kontext [max] is Black Forest Labs' highest-quality Kontext model for text-to-image generation and context-aware image editing.
title: FLUX.1 Kontext [max]
image: https://developers.cloudflare.com/og-docs.png
---

[Skip to content](#main-content)

> Documentation Index  
> Fetch the complete documentation index at: https://developers.cloudflare.com/llms.txt  
> Use this file to discover all available pages before exploring further.

![Black Forest Labs logo](https://examples.aig.cloudflare.com/provider-icons/black-forest-labs/brand-cab96c2ab01e195d.svg)![Black Forest Labs logo](https://examples.aig.cloudflare.com/provider-icons/black-forest-labs/brand-dark-7edcf11d64fc5132.svg)

# FLUX.1 Kontext \[max]

Text-to-Image • Black Forest Labs

Model ID

`black-forest-labs/flux-1-kontext-max` Copy

Use with the [Workers AI binding](https://developers.cloudflare.com/ai-gateway/usage/worker-binding-methods/), the AI Gateway [REST API](https://developers.cloudflare.com/ai-gateway/usage/rest-api/), or the [Unified API](https://developers.cloudflare.com/ai-gateway/usage/chat-completion/).

Calling the provider directly? Use the provider's model name instead, including with [provider-native endpoints](https://developers.cloudflare.com/ai-gateway/usage/providers/) or the provider's own SDK. For example, Anthropic's name for `anthropic/claude-opus-4.8` is `claude-opus-4-8`.

- Third-party

FLUX.1 Kontext \[max] is Black Forest Labs' highest-quality Kontext model for text-to-image generation and context-aware image editing.

| Model Info | |
| --- | --- |
| Terms and License | [link ↗](https://blackforestlabs.ai/terms-of-service/) |
| More information | [link ↗](https://docs.bfl.ml/api-reference/models/edit-or-create-an-image-with-flux1-kontext-[max]) |

## Providers

These providers serve this model, in order of preference. To choose providers for a request, use the provider ID with [multi-provider routing](https://developers.cloudflare.com/ai-gateway/features/routing/multi-provider-routing/).

| Provider | ID | Pricing |
| --- | --- | --- |
| ![](https://examples.aig.cloudflare.com/provider-icons/black-forest-labs/brand-cab96c2ab01e195d.svg)![](https://examples.aig.cloudflare.com/provider-icons/black-forest-labs/brand-dark-7edcf11d64fc5132.svg) [Black Forest Labs ↗](https://blackforestlabs.ai/) | `black-forest-labs` | <ul><li>Per image: $0.08</li></ul> |

