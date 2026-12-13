// What the harness needs from a model endpoint, whatever the provider.
export type Block =
  | { type: 'text'; text: string }
  | { type: 'image'; pngBase64: string }
  /** `badJson` is set, and `input` null, when the model's arguments did not parse. */
  | { type: 'tool_use'; id: string; name: string; input: unknown; badJson?: string }
  /** `pngBase64`: a picture that came with the result, for models that take images. */
  | { type: 'tool_result'; id: string; text: string; isError?: boolean; pngBase64?: string }
  /** A provider's own block (for example its reasoning), sent back to that provider exactly as it came. */
  | { type: 'opaque'; provider: string; data: unknown };

export interface Msg { role: 'user' | 'assistant'; content: Block[] }
export interface ToolDef { name: string; description: string; schema: Record<string, unknown> }
export type Stop = 'end' | 'tool_use' | 'max_tokens' | 'refusal';
export interface CompleteRequest { system: string; messages: Msg[]; tools: ToolDef[]; maxTokens: number }
export interface Completion { content: Block[]; stop: Stop; usage: { input: number; output: number; /** parts of `input` served from, and written to, the provider's prompt cache */ cacheRead?: number; cacheWrite?: number } }
export interface ModelAdapter { complete(req: CompleteRequest): Promise<Completion> }

/** One faction's model, as written in a config file. No key is ever in the file. */
export interface EndpointConfig {
  /** "gateway": a model, called through Cloudflare AI Gateway. "scripted": the built-in baseline, no model. */
  adapter: 'gateway' | 'scripted';
  /** Its name in Cloudflare's catalogue, such as "anthropic/claude-opus-5.5"; "custom-{slug}/{model}" for a custom
   *  provider set up on the gateway. With `baseUrl`, whatever that endpoint calls it. */
  model?: string;
  /** An endpoint of your own that speaks chat completions, called directly and not through the gateway. */
  baseUrl?: string;
  /** With `baseUrl`: name of the environment variable that holds its key, if it wants one. */
  apiKeyEnv?: string;
  vision?: boolean;
  /** Sent as reasoning_effort ('low' | 'medium' | 'high' ...). Left out by default. */
  effort?: string;
  /** Name of the output-limit field. Default max_completion_tokens through the gateway, max_tokens with `baseUrl`. */
  maxTokensParam?: string;
  timeoutMs?: number;
}
