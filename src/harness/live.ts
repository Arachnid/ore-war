// What an agent is doing while the match waits for it: the last few things its harness shows it saying, thinking
// and running in the wake-up in hand, as near to live as the harness can be read. Spectators see it while the game
// is paused on that agent; once the wake-up is over its whole transcript is in the replay, and this is forgotten.
// Types and pure helpers only, with nothing from Node, so the runner, the Worker and the viewer can all use it.

/** One thing an agent did in the wake-up in hand. `say`: text it wrote; `think`: its reasoning; `tool`: a tool it
 *  called (`text` is what it called it with, `out` the end of what came back). Long text keeps its end, the newest. */
export interface LiveStep {
  kind: 'say' | 'think' | 'tool';
  text: string;
  tool?: string;
  /** For a tool: still running, done, or failed. */
  state?: 'running' | 'done' | 'error';
  out?: string;
}

/** A faction's wake-up as it stands. `working` until its turn is over; then `done` (it may still wait on others). */
export interface AgentActivity {
  faction: number;
  /** The tick it was woken at. */
  tick: number;
  state: 'working' | 'done';
  /** Wall clock (ms since 1970) when it was woken, and when this was said. */
  since: number; at: number;
  /** Game commands (`orewar` calls) used so far this wake-up, of `budget`. */
  commands: number; budget: number;
  /** The newest steps, oldest first: at most LIVE.steps. */
  steps: LiveStep[];
  /** Set while the game is held for an outage of its model's provider (MatchSetup.pause): what lost the wake-up. It
   *  is woken again after a wait. */
  paused?: string;
}

export const LIVE = {
  /** Steps kept: enough to see what it is doing now and what led there. */
  steps: 6,
  /** Characters kept of a text or of what it was called with, and of a tool's output. */
  text: 600, call: 240, out: 300,
  /** How often the harness is read while a turn runs. */
  pollMs: 1500,
} as const;

/** The end of a long text, which is the newest part of one still being written. */
export function tail(text: string, n: number): string {
  const t = text.trim();
  return t.length <= n ? t : '…' + t.slice(t.length - n + 1);
}

const head = (text: string, n: number): string => (text.length <= n ? text : text.slice(0, n - 1) + '…');

/** What a tool was called with, in a line: a shell command as it was typed, a file by its path, anything else as JSON. */
export function callText(tool: string, input: unknown): string {
  const o = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
  const s = (k: string) => (typeof o[k] === 'string' ? (o[k] as string) : undefined);
  const said = s('command') ?? s('filePath') ?? s('file_path') ?? s('path') ?? s('pattern') ?? s('url') ?? s('description');
  if (said !== undefined) return head(said.trim(), LIVE.call);
  const json = JSON.stringify(input ?? {});
  return head(json === '{}' ? '' : json, LIVE.call);
}

/** The newest `LIVE.steps` steps, oldest first, kept to their sizes. */
export function newest(steps: LiveStep[]): LiveStep[] {
  return steps.filter((s) => s.kind === 'tool' || s.text).slice(-LIVE.steps);
}
