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

/** One faction's model, as written in a config file. The key itself is never in the file. */
export interface EndpointConfig {
  adapter: 'openai' | 'anthropic' | 'scripted';
  model?: string;
  baseUrl?: string;
  /** Name of the environment variable that holds the key. */
  apiKeyEnv?: string;
  vision?: boolean;
  /** Anthropic: 'low' | 'medium' | 'high' | 'xhigh' | 'max', or 'none' to leave it out. Default 'high'. */
  effort?: string;
  /** Anthropic: false leaves the thinking setting out, for models that reject it. */
  thinking?: boolean;
  /** Anthropic: let the API re-run a request another model in the family when a safety classifier declines it. */
  refusalFallback?: boolean;
  /** OpenAI-compatible: name of the output-limit field, for servers that want max_completion_tokens. */
  maxTokensParam?: string;
  timeoutMs?: number;
}
