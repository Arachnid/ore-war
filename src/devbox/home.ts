// `orewar home`: Ore Wars at home. A signed-in team's machine plays ranked matches with a local model whenever it is
// idle (idle.ts): nobody at it, its GPU free, on mains power. It queues in the @home pool (only other @home machines),
// plays each turn with the game's own agent loop (the one the site's models play with), talking to the local model
// over the chat-completions protocol, and records the local model on the @home board as this machine reports it.
//
//   orewar home --model <name> [--endpoint <url>] [--idle-minutes 10] [--gpu-busy 20] [--context <tokens>]
//   orewar home --model <name> --check      what it would play with, and whether the machine is idle now
//
// When someone comes back: out of the queue at once; in a match, the local model stops thinking and each turn is
// ended as it opens, so the bots play on their own programs (nothing is conceded) until the machine is idle again or
// the match ends. Ctrl-C does the same and then stops. Its debrief turn is ended at once: a local model's notes are
// not kept here.
import { createHash, randomBytes } from 'node:crypto';
import { ChatAdapter } from '../harness/adapters/chat';
import { LlmAgent, type Toolbox } from '../harness/agent';
import { DEFAULT_BUDGETS } from '../harness/match';
import type { Observation } from '../harness/observe';
import type { Budgets } from '../config';
import { AGENT_VERSION } from '../harness/releases';
import type { WaitReply } from '../harness/team';
import type { ToolDef } from '../harness/adapters/types';
import { KIT_HEADER, LOBBY_LEAVE_PATH, LOBBY_PATH, LOBBY_WAIT_PATH, challengeDoorPath, type LobbyReply } from '../server/api';
import { IDLE_DEFAULTS, idleNow, systemProbes, type IdleRules, type Probes } from './idle';
import { DEFAULT_ENDPOINT, findModel, type LocalModel } from './local-model';

export interface HomeOptions {
  model: string;
  endpoint?: string;
  idle?: Partial<IdleRules>;
  /** The local model's context window, in tokens: the conversation is kept within it. */
  contextTokens?: number;
  /** Only say what it would do, and stop. */
  check?: boolean;
  /** Stop after one match (for tests, and for a person who wants just one). */
  once?: boolean;
  /** How often the machine is looked at while it waits for it to be idle (ms). */
  pollMs?: number;
  probes?: Probes;
  /** In place of the global fetch, for the local model (tests). */
  fetchModel?: typeof fetch;
  /** Set to stop: out of the queue, or turns ended in the match, and then out. */
  signal?: AbortSignal;
  pause?: (ms: number) => Promise<void>;
}
export interface HomeAccount { site: string; token: string; handle: string }
type Say = (text: string) => void;

const sleep = (ms: number): Promise<void> => new Promise((ok) => setTimeout(ok, ms));
const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');
/** A local model's reasoning in a turn, for spectators once the match is public (the note `orewar wait --note` sends). */
const NOTE_CHARS = 1_000;

/** A request to the site, as the kit makes one: JSON, the kit's release, a token. */
async function call(url: string, token: string, body?: unknown, method: 'GET' | 'POST' = 'POST'): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(url, { method, headers: { [KIT_HEADER]: String(AGENT_VERSION), authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { status: res.status, json: (await res.json().catch(() => ({}))) as Record<string, unknown> };
}
const said = (r: { status: number; json: Record<string, unknown> }): string => String(r.json.error ?? r.json.text ?? `the site answered ${r.status}`);

/** The game's commands, through the match's door, as the agent loop wants a toolbox. end_turn is kept here, not sent:
 *  the turn is ended by the next `wait`, which carries its next_wake and the model's words for spectators with it. */
class DoorTools implements Toolbox {
  ended = false;
  nextWake: number | undefined;
  constructor(private door: string, private seat: string, private tools: ToolDef[]) {}
  defs(): ToolDef[] { return this.tools; }
  async call(name: string, input: unknown) {
    if (name === 'end_turn') {
      const n = (input as { next_wake?: unknown } | null)?.next_wake;
      this.nextWake = typeof n === 'number' ? n : undefined;
      this.ended = true;
      return { text: 'Turn ended.' };
    }
    const r = await call(`${this.door}/call`, this.seat, { name, input }).catch((e: Error) => ({ status: 0, json: { text: `the game could not be reached: ${e.message}`, isError: true } as Record<string, unknown> }));
    const isError = !!r.json.isError || r.status !== 200;
    return { text: String(r.json.text ?? ''), ...(isError ? { isError: true as const } : {}) };
  }
}

/** Plays at home until stopped (or, with `once`, one match). Answers the exit code. */
export async function home(account: HomeAccount | null, o: HomeOptions, say: Say): Promise<number> {
  const pause = o.pause ?? sleep, probes = o.probes ?? systemProbes(), rules: IdleRules = { ...IDLE_DEFAULTS, ...o.idle };
  if (!account) { say('Sign your team in first: `orewar login`. Your machine plays as your team, in the @home pool.'); return 2; }
  let local: LocalModel;
  try { local = await findModel(o.endpoint ?? DEFAULT_ENDPOINT, o.model, o.fetchModel); }
  catch (e) { say((e as Error).message); return 2; }
  const now = await idleNow(probes, rules);
  if (o.check) {
    say([
      `Would play as ${account.handle} on ${account.site}, with ${local.model}${local.digest ? ` (weights ${local.digest.slice(0, 12)})` : ''} at ${local.endpoint}.`,
      `Input: ${now.input.value === null ? '—' : `${Math.floor(now.input.value)} s since the last`} (${now.input.how}).`,
      `GPU: ${now.gpu?.value === null || !now.gpu ? '—' : `${Math.round(now.gpu.value)}% busy`} (${now.gpu?.how ?? 'not read'}).`,
      `Power: ${now.mains.value === false ? 'battery' : 'mains'} (${now.mains.how}).`,
      now.idle ? 'The machine is idle now: it would join the queue.' : `Not idle now: ${now.why}. It would wait.`,
    ].join('\n'));
    return 0;
  }
  say(`orewar home: ${account.handle} plays with ${local.model} whenever this machine is idle (${rules.idleMinutes} min without input, GPU under ${rules.gpuBusyPercent}%, on mains). Ctrl-C to stop.`);

  let told = '';
  const tell = (text: string): void => { if (text !== told) { told = text; say(text); } };
  for (;;) {
    if (o.signal?.aborted) return 0;
    const state = await idleNow(probes, rules);
    if (!state.idle) { tell(`Waiting: ${state.why}.`); await pause(o.pollMs ?? 30_000); continue; }
    const played = await queueAndPlay(account, local, o, probes, rules, pause, say);
    if (played === 'error') return 1;
    if (o.once && played === 'played') return 0;
    told = '';
  }
}

/** Joins the queue and, once paired, plays the match. Answers what came of it. */
async function queueAndPlay(account: HomeAccount, local: LocalModel, o: HomeOptions, probes: Probes, rules: IdleRules, pause: (ms: number) => Promise<void>, say: Say): Promise<'played' | 'left' | 'error'> {
  const seat = randomBytes(32).toString('base64url');
  const joined = await call(account.site + LOBBY_PATH, account.token, { seat: sha256(seat), home: { model: local.model, digest: local.digest } }).catch((e: Error) => ({ status: 0, json: { error: e.message } as Record<string, unknown> }));
  if (joined.status !== 200) {
    say(`Not in the queue: ${said(joined)}`);
    // A refusal that waiting will not cure (signed out, an out-of-date kit, a young GitHub account) stops here.
    if (joined.status === 401 || joined.status === 426 || joined.status === 409 && /GitHub account/.test(said(joined))) return 'error';
    await pause(60_000);
    return 'left';
  }
  say(String((joined.json as LobbyReply).text ?? 'In the @home queue.'));
  let code = (joined.json as LobbyReply).code;
  while (!code) {
    const state = await idleNow(probes, rules);
    if (!state.idle || o.signal?.aborted) {
      await call(account.site + LOBBY_LEAVE_PATH, account.token, {}).catch(() => null);
      say(`Out of the queue: ${o.signal?.aborted ? 'stopping' : state.why}.`);
      return 'left';
    }
    const r = await call(account.site + LOBBY_WAIT_PATH, account.token, {}).catch(() => null);
    const reply = (r?.json ?? {}) as LobbyReply;
    if (r && r.status === 200 && reply.code) { code = reply.code; say(reply.text ?? `Paired: challenge ${code}.`); break; }
    if (r && r.status === 200 && reply.over) { say(reply.text ?? 'Out of the queue.'); return 'left'; }
    await pause(Math.max(1, reply.retry ?? 3) * 1000);
  }
  return play(account, local, code, seat, o, probes, rules, pause, say);
}

/** One match: each turn played by the local model while the machine is idle, ended as it opens while it is not. */
async function play(account: HomeAccount, local: LocalModel, code: string, seat: string, o: HomeOptions, probes: Probes, rules: IdleRules, pause: (ms: number) => Promise<void>, say: Say): Promise<'played' | 'error'> {
  const door = account.site + challengeDoorPath(code);
  let seen = 0, failures = 0, agent: LlmAgent | null = null, note = '', away = false, nextWake: number | undefined;
  for (;;) {
    const r = await call(`${door}/wait`, seat, { seen, ...(note ? { note } : {}), ...(nextWake !== undefined ? { next_wake: nextWake } : {}) }).catch(() => null);
    if (!r || r.status >= 500) { if (++failures > 30) { say('The site cannot be reached: the match plays on without this machine.'); return 'error'; } await pause(Math.min(15_000, 1000 * failures)); continue; }
    failures = 0;
    const w = r.json as WaitReply;
    if (r.status !== 200) { say(`The match's door refused: ${said(r)}`); return 'error'; }
    // A next_wake the game would not take: the turn is ended without it.
    if (w.error) { say(`Turn ${seen}: ${w.error}`); nextWake = undefined; continue; }
    note = ''; nextWake = undefined;
    if (w.over) { say(w.over); return 'played'; }
    if (w.waiting || w.turn === undefined) { if (w.retry) await pause(w.retry * 1000); continue; }
    seen = w.turn;
    // The debrief: nothing to keep at home, so it is ended at once.
    if (w.debrief) continue;
    const state = await idleNow(probes, rules, true);
    if (!state.idle || o.signal?.aborted) {
      if (!away) say(`Turn ${w.turn}: ${o.signal?.aborted ? 'stopping' : state.why}, so the local model sleeps; the bots play on their programs.`);
      away = true;
      continue; // the next wait ends the turn
    }
    if (away) say(`Turn ${w.turn}: idle again, the local model is back.`);
    away = false;
    if (!agent) {
      const rulebook = await call(`${door}/rules`, seat, undefined, 'GET').catch(() => null);
      const budgets: Budgets = { ...DEFAULT_BUDGETS, ...(o.contextTokens ? { contextTokens: o.contextTokens, maxTokensPerCall: Math.min(DEFAULT_BUDGETS.maxTokensPerCall, Math.floor(o.contextTokens / 4)) } : {}) };
      agent = new LlmAgent(new ChatAdapter({ url: local.endpoint, model: local.model, timeoutMs: 15 * 60_000, ...(o.fetchModel ? { fetch: o.fetchModel } : {}) }), { system: String(rulebook?.json.text ?? ''), model: local.model, vision: false, budgets });
    }
    const tools = await call(`${door}/tools`, seat, undefined, 'GET').catch(() => null);
    const box = new DoorTools(door, seat, ((tools?.json.tools ?? []) as ToolDef[]));
    const record = await agent.wake({ tick: 0, text: w.report ?? '', data: {} } as unknown as Observation, box as never);
    if (record.skipped) say(`Turn ${w.turn}: ${record.skipped}`);
    nextWake = box.nextWake;
    // What the model said this turn, for spectators once the match is over.
    note = record.transcript.flatMap((m) => {
      const msg = m as { role?: string; content?: { type?: string; text?: string }[] };
      return msg.role === 'assistant' && Array.isArray(msg.content) ? msg.content.filter((b) => b.type === 'text' && b.text).map((b) => b.text!) : [];
    }).join('\n').trim().slice(0, NOTE_CHARS);
    say(`Turn ${w.turn}: ${record.calls} command${record.calls === 1 ? '' : 's'}.`);
  }
}
