// Where model calls go. Every model is reached the same way, through Cloudflare AI Gateway, which logs each call,
// meters it and pays the provider from the account's Unified Billing credits: so there are no provider keys here,
// and one adapter (chat.ts) for every model.
//
// Three ways in, all taking the same request:
//   - the REST API, https://api.cloudflare.com/client/v4/accounts/{account}/ai/v1, with a Cloudflare API token
//     (Workers AI Read). The default from a command line.
//   - the gateway's own address, https://gateway.ai.cloudflare.com/v1/{account}/{gateway}/compat, with a token that
//     may run the gateway. The only route that reaches a custom provider ("custom-{slug}/{model}").
//   - an address given outright (AI_GATEWAY_URL). The hosted runner uses one that its Worker answers from the
//     account's AI binding, so the runner holds no token at all.
import { ChatAdapter, type ChatOptions } from './chat';
import type { ModelAdapter } from './types';

export interface GatewayConfig {
  /** The gateway's name in the account. */
  gateway: string;
  /** With `token`: the Cloudflare account whose gateway it is. */
  accountId?: string;
  /** A Cloudflare API token. Sent only to Cloudflare; never logged. */
  token?: string;
  /** An address to use instead of Cloudflare's, as far as the path before /chat/completions. */
  url?: string;
}

const REST = 'https://api.cloudflare.com/client/v4/accounts';
const COMPAT = 'https://gateway.ai.cloudflare.com/v1';
const ID = /^[A-Za-z0-9_-]{1,64}$/;
// Printable and without spaces: it goes into a request header as it is.
const TOKEN = /^[\x21-\x7e]{8,512}$/;
/** A model in Cloudflare's catalogue ("anthropic/claude-opus-5.5", "@cf/meta/llama-4") or at a custom provider. */
export const MODEL_ID = /^(@cf\/)?[A-Za-z0-9][A-Za-z0-9._-]{0,63}\/[A-Za-z0-9][A-Za-z0-9._:/@-]{0,99}$/;

/** The gateway named by the environment, or null when none is. Throws on a half-made or malformed setting,
 *  naming the variable and never its value. */
export function gatewayFromEnv(env: Record<string, string | undefined>): GatewayConfig | null {
  const accountId = env.CLOUDFLARE_ACCOUNT_ID, token = env.CLOUDFLARE_API_TOKEN, gateway = env.AI_GATEWAY_ID || 'default', url = env.AI_GATEWAY_URL;
  if (!ID.test(gateway)) throw new Error('AI_GATEWAY_ID must be the name of a gateway (letters, digits, "-" and "_")');
  if (token && !TOKEN.test(token)) throw new Error('CLOUDFLARE_API_TOKEN must be a Cloudflare API token (printable characters, no spaces)');
  if (url) {
    let parsed: URL;
    try { parsed = new URL(url); } catch { throw new Error('AI_GATEWAY_URL must be a web address'); }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new Error('AI_GATEWAY_URL must be an http or https address');
    return { gateway, url, ...(token ? { token } : {}) };
  }
  if (!accountId && !token) return null;
  if (!accountId) throw new Error('CLOUDFLARE_API_TOKEN is set but CLOUDFLARE_ACCOUNT_ID is not: the AI Gateway needs both');
  if (!token) throw new Error('CLOUDFLARE_ACCOUNT_ID is set but CLOUDFLARE_API_TOKEN is not: the AI Gateway needs both');
  if (!ID.test(accountId)) throw new Error('CLOUDFLARE_ACCOUNT_ID must be a Cloudflare account id');
  return { gateway, accountId, token };
}

const isCompat = (url: string): boolean => url.startsWith(`${COMPAT}/`);

/** Models that go to the gateway's own address rather than the REST API. The REST API does not know custom
 *  providers; and it drops Anthropic's cache_control marks, so an Anthropic model gets no cache hits there and a prep
 *  costs about five times as much (checked 2026-12-13: 0 cached tokens on REST, the whole prompt on compat). */
const viaCompat = (model: string): boolean => model.startsWith('custom-') || model.startsWith('anthropic/');

/** Where one model's calls go on this gateway, and the headers that go with every one. */
export function gatewayRoute(g: GatewayConfig, model: string, metadata?: Record<string, string | number>): { url: string; headers: Record<string, string> } {
  const tags = metadata ? Object.entries(metadata).slice(0, 5) : []; // the gateway takes five entries at most
  const url = (g.url ?? (viaCompat(model) ? `${COMPAT}/${g.accountId}/${g.gateway}/compat` : `${REST}/${g.accountId}/ai/v1`)).replace(/\/+$/, '');
  return {
    url,
    headers: {
      // On the gateway's own address `authorization` would be read as a provider's key, so the token has its own header.
      ...(g.token ? (isCompat(url) ? { 'cf-aig-authorization': `Bearer ${g.token}` } : { authorization: `Bearer ${g.token}` }) : {}),
      ...(isCompat(url) ? {} : { 'cf-aig-gateway-id': g.gateway }),
      // Shown beside the call in the gateway's log, so a match's calls and cost can be found there.
      ...(tags.length ? { 'cf-aig-metadata': JSON.stringify(Object.fromEntries(tags)) } : {}),
    },
  };
}

export interface ModelChoice extends Pick<ChatOptions, 'effort' | 'maxTokensParam' | 'timeoutMs' | 'retryDelayMs' | 'fetch'> {
  model: string;
  metadata?: Record<string, string | number>;
  /** An endpoint of the caller's own that speaks chat completions (a model on this machine, say), and its key.
   *  Such a call does not go through the gateway. Command line only. */
  baseUrl?: string;
  apiKey?: string;
}

/** The adapter for one model: through the gateway, unless the model has an endpoint of its own. */
export function makeAdapter(c: ModelChoice, gateway: GatewayConfig | null): ModelAdapter {
  const { model, metadata, baseUrl, apiKey, ...rest } = c;
  if (baseUrl) return new ChatAdapter({ ...rest, model, url: baseUrl, headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {}, secrets: apiKey ? [apiKey] : [] });
  if (!gateway) throw new Error(`${model}: no AI Gateway is set to call it through`);
  const route = gatewayRoute(gateway, model, metadata);
  return new ChatAdapter({ maxTokensParam: 'max_completion_tokens', ...rest, model, ...route, secrets: gateway.token ? [gateway.token] : [], cache: true });
}
