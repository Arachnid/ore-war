import { HARNESS, type Budgets } from '../config';
import type { Block, ModelAdapter, Msg, ToolDef } from './adapters/types';
import type { LiveStep } from './live';
import type { Observation } from './observe';
import { addUsage, noUsage, type Usage } from './spend';
import type { ToolExecutor } from './tools';

export interface WakeRecord {
  /** What was said and done this wake-up, for the replay. */
  transcript: unknown[];
  /** Set when the wake-up was lost to a failed model call or a broken agent. */
  skipped?: string;
  /** With `skipped`: it was lost before the model answered at all, to what looks like an outage of the model's
   *  provider (no reply, a 5xx or 429, a dropped connection) rather than a request that would fail again. A match
   *  that pauses for outages (MatchSetup.pause) holds the game and wakes the side again. */
  outage?: boolean;
  /** Not skipped: the wake-up played, then its model's provider failed before the turn was over, with an error that
   *  may mend (a 5xx, a 429, a dropped connection; this is that error). A match that pauses for outages holds the game
   *  and takes the same turn up again where it broke off (Gemini 4 Carbon lost the rest of a wake-up, and every tick
   *  after it, to six 500s from Vertex in match 4nhhhcz3oe4g9rir). */
  broken?: string;
  calls: number;
  tokens: { input: number; output: number };
  /** Tokens of every model call this wake-up made. Absent for agents that call no model. */
  usage?: Usage;
  /** The agent's harness compacted its conversation this wake-up: what earlier reports said may be gone from it. */
  compacted?: boolean;
  /** How long the agent's conversation is after this wake-up, in tokens, where its harness can say. */
  context?: number;
  /** Time in the wake-up its dev box was down and being restarted (ms): not charged to the side's time budget. */
  downMs?: number;
}
/** What a turn broken off by its provider (WakeRecord.broken) is taken up again with, once the game has waited a while. */
export const RESUME = (error: string): string => `[Your model's provider failed in the middle of this wake-up (${error.slice(0, 200)}). The game was held while it was down: no ticks have passed and everything you did stands. Carry on with this wake-up where you left off, and end it with end_turn as usual.]`;

export interface Agent {
  readonly model: string;
  /** Its conversation keeps every report it was given (until its harness compacts it), so a report need not repeat
   *  what an earlier one showed in full: its notes. */
  readonly keepsContext?: boolean;
  /** `live`: told what the agent is doing while it does it, where its harness can say (a dev box's can). */
  wake(obs: Observation, tools: ToolExecutor, live?: WakeWatcher): Promise<WakeRecord>;
}
/** Told, while a wake-up runs, the agent's newest steps (see src/harness/live.ts). */
export type WakeWatcher = (steps: LiveStep[]) => void;
/** What a turn is called in the notices the model is shown, and what it is told about its context. */
export const WORDING = {
  turn: 'this wake-up',
  kept: 'Your notes are unchanged.',
  keep: 'Put anything you must keep into your notes now, with write_notes.',
};
export interface LlmAgentOptions {
  system: string; model: string; vision: boolean; budgets: Budgets;
  /** Other words for the notices, for a session that is not a match (the commentator's). */
  wording?: Partial<typeof WORDING>;
}
/** The tools of a turn: all the loop needs of a ToolExecutor. `ended`: stop the turn after the calls just made. */
/** `trusted`: what the game adds to a call itself (src/harness/tools.ts Trusted); never from an agent. */
export interface Toolbox { defs(): ToolDef[]; call(name: string, input: unknown, trusted?: Trusted): Promise<ToolResult>; readonly ended: boolean; /** The rules its practice matches are played by. */ readonly practiceRules?: Partial<Rules>; /** What is saved and in play, for `orewar status` (GET /status on the door). */ status?(): GameStatus }

import type { GameStatus, ToolResult, Trusted } from './tools';
import type { Rules } from '../config';
interface Turn { messages: Msg[]; tokens: number }

/** One model playing one faction for one match (or one prep session). The whole match is one conversation. */
export class LlmAgent implements Agent {
  readonly model: string;
  private turns: Turn[] = [];
  private context = 0; // tokens the conversation took at the last model call
  private dropped = 0;

  constructor(private adapter: ModelAdapter, private o: LlmAgentOptions) { this.model = o.model; }

  async wake(obs: Observation, tools: Toolbox): Promise<WakeRecord> {
    const B = this.o.budgets, words = { ...WORDING, ...this.o.wording };
    const notices = this.makeRoom();
    const first: Block[] = [{ type: 'text', text: [obs.text, ...notices].join('\n\n') }];
    if (this.o.vision && obs.png) first.push({ type: 'image', pngBase64: Buffer.from(obs.png).toString('base64') });
    const turn: Msg[] = [{ role: 'user', content: first }];
    const before = this.context;
    let calls = 0, out = 0, lastIn = 0, skipped: string | undefined;
    const usage = noUsage();

    for (;;) {
      let res;
      try {
        res = await this.adapter.complete({
          system: this.o.system, tools: tools.defs(),
          messages: [...this.turns.flatMap((t) => t.messages), ...turn],
          maxTokens: Math.max(256, Math.min(B.maxTokensPerCall, B.outputTokensPerWake - out)),
        });
      } catch (e) {
        skipped = `model call failed: ${String((e as Error)?.message ?? e).slice(0, 300)}`;
        break;
      }
      out += res.usage.output; lastIn = res.usage.input;
      addUsage(usage, { calls: 1, input: res.usage.input, cacheRead: res.usage.cacheRead ?? 0, cacheWrite: res.usage.cacheWrite ?? 0, output: res.usage.output });
      // A reply with nothing in it (a refusal can be one) must not go into the conversation:
      // an empty assistant message makes every later request invalid.
      if (!res.content.some((b) => b.type === 'text' || b.type === 'tool_use')) {
        skipped = `the model sent an empty reply${res.stop === 'refusal' ? ' (it declined the request)' : res.stop === 'max_tokens' ? ' (it hit the output limit before saying anything)' : ''}`;
        break;
      }
      this.context = res.usage.input + res.usage.output;
      turn.push({ role: 'assistant', content: res.content });
      const uses = res.content.filter((b): b is Extract<Block, { type: 'tool_use' }> => b.type === 'tool_use');
      if (!uses.length) break; // said its piece without calling a tool: the turn is over

      const results: Block[] = [];
      for (const u of uses) {
        if (calls >= B.toolCallsPerWake) results.push({ type: 'tool_result', id: u.id, isError: true, text: `not run: the tool-call budget for ${words.turn} is spent` });
        else if (res.stop === 'max_tokens' && u === uses[uses.length - 1]) results.push({ type: 'tool_result', id: u.id, isError: true, text: 'not run: your reply hit the output limit, so this call may be cut short. Send it again, shorter.' });
        else if (u.badJson !== undefined) { calls++; results.push({ type: 'tool_result', id: u.id, isError: true, text: 'the arguments were not valid JSON' }); }
        else {
          calls++;
          const r = await tools.call(u.name, u.input);
          results.push({ type: 'tool_result', id: u.id, text: r.text, ...(r.isError ? { isError: true } : {}), ...(this.o.vision && r.png ? { pngBase64: Buffer.from(r.png).toString('base64') } : {}) });
        }
      }
      const over = calls >= B.toolCallsPerWake ? `The tool-call budget for ${words.turn} is spent. The turn is over.`
        : out >= B.outputTokensPerWake ? `The output budget for ${words.turn} is spent. The turn is over.` : '';
      if (over) results.push({ type: 'text', text: over });
      turn.push({ role: 'user', content: results });
      if (tools.ended || over) break;
    }

    // Keep only a well-formed prefix: it must not end on an assistant message that is waiting for tool results.
    const kept = skipped ? turn.slice(0, lastToolResults(turn) + 1) : turn;
    if (kept.length > 1) this.turns.push({ messages: kept, tokens: Math.max(1, this.context - before) });
    return { transcript: kept.map(forReplay), ...(skipped ? { skipped } : {}), calls, tokens: { input: lastIn, output: out }, usage };
  }

  /** Warn when the conversation is nearly full; once over the limit, drop the oldest turns. */
  private makeRoom(): string[] {
    const limit = this.o.budgets.contextTokens, words = { ...WORDING, ...this.o.wording };
    const notes: string[] = [];
    if (this.context > limit) {
      let n = 0;
      while (this.turns.length > 1 && this.context > (limit * HARNESS.contextKeepPct) / 100) { this.context -= this.turns.shift()!.tokens; n++; }
      this.dropped += n;
      // Provider reasoning blocks are only valid in the conversation that produced them, which has just changed.
      for (const t of this.turns) for (const m of t.messages) m.content = m.content.filter((b) => b.type !== 'opaque');
      if (n) notes.push(`[Your ${n} oldest turn(s) were dropped to make room (${this.dropped} so far). ${words.kept}]`);
    } else if (this.context > (limit * HARNESS.contextWarnPct) / 100) {
      notes.push(`[Your context is ${Math.round((this.context * 100) / limit)}% full. When it is full your oldest turns are dropped. ${words.keep}]`);
    }
    return notes;
  }
}

function lastToolResults(turn: Msg[]): number {
  for (let i = turn.length - 1; i > 0; i--) if (turn[i].role === 'user') return i;
  return 0;
}
/**
 * Images are stored once with the observation. Of provider blocks, only a model's reasoning
 * summary means anything to a reader; it is kept as text.
 */
function forReplay(m: Msg): { role: Msg['role']; content: unknown[] } {
  const content: unknown[] = [];
  for (const b of m.content) {
    if (b.type === 'image') continue;
    if (b.type === 'tool_result' && b.pngBase64) { const { pngBase64: _picture, ...rest } = b; content.push(rest); continue; }
    if (b.type !== 'opaque') { content.push(b); continue; }
    const d = b.data as { type?: string; thinking?: unknown } | null;
    if (d?.type === 'thinking' && typeof d.thinking === 'string' && d.thinking) content.push({ type: 'reasoning', text: d.thinking });
  }
  return { role: m.role, content };
}
