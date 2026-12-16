// The agent feed's model: each faction's wake-ups, turned from what the replay recorded into
// display items. Pure (no DOM), so Node tests and a commentary agent can read it as the panel does.
//
// Transcripts come in three shapes. The model harness records its own provider-neutral blocks
// (text, reasoning, tool_use, tool_result: the same for the Anthropic and OpenAI adapters); the
// scripted agent records its tool log ({ name, input, result }). Raw provider messages (Anthropic
// thinking / tool_use_id, OpenAI tool_calls / role "tool") are read too, so a replay written by
// another harness still shows something sensible. Anything else is shown as JSON.
//
// Everything here is model-written text: the panel must put it on the page as text only.
import type { Command } from '../../src/sim/types';
import type { Replay, WakeLine } from '../../src/replay/format';
import { PRICES, addUsage, noUsage, usd, type Usage } from '../../src/harness/spend';

export type FeedItem =
  | { kind: 'reasoning'; text: string }
  | { kind: 'text'; text: string }
  /** Something the harness told the agent during the turn (budget spent, context nearly full). */
  | { kind: 'notice'; text: string }
  | { kind: 'call'; id?: string; name: string; summary: string; args: string; result?: string; isError?: boolean }
  | { kind: 'raw'; text: string };

export interface Dm { tick: number; from: number; to: number; text: string; /** tick of the recipient's wake-up that showed it, if any */ read?: number; /** sent with the sender's concession */ parting?: true }
export interface DiffLine { op: ' ' | '+' | '-'; text: string }
export interface WakeEntry {
  /** Position in this faction's list of wake-ups. */
  index: number; tick: number; faction: number;
  observation: { text: string; image?: string };
  skipped?: string;
  commands: string[];
  dmsSent: Dm[]; dmsReceived: Dm[];
  /** Captured enemy wrecks its agent read at this wake-up. */
  studied: { id: number; from: number; design: string }[];
  notes: string; notesChanged: boolean;
  usage?: Usage; cost: number | null;
  /** This faction's spend up to and including this wake-up. */
  total: { usage: Usage; cost: number | null };
  /** The transcript as display items; worked out on first use. */
  readonly items: FeedItem[];
  /** The notes against the previous wake-up's, line by line; null when too big to compare. Worked out on first use. */
  readonly notesDiff: DiffLine[] | null;
}

const PREVIEW = 80;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/** Shorten text to n characters for a one-line preview. */
export function preview(text: string, n = PREVIEW): string {
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length > n ? one.slice(0, n - 1) + '…' : one;
}

/** Tool arguments for reading: one line per argument, with long text (a program's source) laid out as written. */
export function formatArgs(input: unknown): string {
  if (input === undefined) return '';
  if (!isObj(input)) return typeof input === 'string' ? input : JSON.stringify(input, null, 2) ?? String(input);
  return Object.entries(input).map(([k, v]) => {
    if (typeof v === 'string' && v.includes('\n')) return `${k}:\n${v.replace(/^/gm, '  ')}`;
    return `${k}: ${JSON.stringify(v)}`;
  }).join('\n');
}
function summarise(input: unknown): string {
  if (!isObj(input)) return input === undefined ? '' : preview(JSON.stringify(input) ?? '', 60);
  return preview(Object.entries(input).map(([k, v]) => `${k}: ${typeof v === 'string' ? (v.includes('\n') ? '…' : JSON.stringify(v)) : JSON.stringify(v)}`).join(', '), 60);
}
function call(name: string, input: unknown, id?: string, badJson?: string): Extract<FeedItem, { kind: 'call' }> {
  if (badJson !== undefined) return { kind: 'call', id, name, summary: 'arguments that were not valid JSON', args: badJson };
  return { kind: 'call', id, name, summary: summarise(input), args: formatArgs(input) };
}
/** Text of a tool result in any of the shapes providers use: a string, or a list of text blocks. */
function resultText(v: unknown): string {
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) return v.map((b) => (isObj(b) && typeof b.text === 'string' ? b.text : JSON.stringify(b))).join('\n');
  return v === undefined ? '' : JSON.stringify(v);
}
const raw = (v: unknown): FeedItem => ({ kind: 'raw', text: JSON.stringify(v, null, 2) ?? String(v) });

/**
 * A transcript as display items, in order. Tool results are attached to the call they answer.
 * `observation`: the report text, so that the first message (which repeats it) shows only what was added to it.
 */
export function transcriptItems(transcript: readonly unknown[], observation = ''): FeedItem[] {
  const out: FeedItem[] = [];
  const calls = new Map<string, Extract<FeedItem, { kind: 'call' }>>();
  const answer = (id: unknown, text: string, isError: boolean) => {
    const c = typeof id === 'string' ? calls.get(id) : undefined;
    if (c) { c.result = text; if (isError) c.isError = true; } else out.push({ kind: 'notice', text: `result of an unknown call: ${text}` });
  };
  let first = true;
  for (const e of transcript) {
    if (!isObj(e)) { out.push(raw(e)); continue; }
    // The scripted agent's tool log.
    if (typeof e.name === 'string' && 'result' in e && !('role' in e)) {
      out.push({ ...call(e.name, e.input), result: resultText(e.result), ...(e.isError ? { isError: true } : {}) });
      continue;
    }
    const role = str(e.role);
    if (!role) { out.push(raw(e)); continue; }
    const user = role === 'user' || role === 'tool' || role === 'system';
    // OpenAI wire format: a tool result is its own message.
    if (role === 'tool') { answer(e.tool_call_id, resultText(e.content), false); continue; }
    const reasoning = str(e.reasoning_content) ?? str(e.reasoning);
    if (reasoning) out.push({ kind: 'reasoning', text: reasoning });
    const blocks: unknown[] = typeof e.content === 'string' ? [{ type: 'text', text: e.content }] : Array.isArray(e.content) ? e.content : [];
    for (const b of blocks) {
      if (!isObj(b)) { out.push(raw(b)); continue; }
      switch (b.type) {
        case 'text': {
          let text = str(b.text) ?? '';
          if (user && first && observation && text.startsWith(observation)) text = text.slice(observation.length).trim();
          if (text) out.push({ kind: user ? 'notice' : 'text', text });
          break;
        }
        case 'reasoning': out.push({ kind: 'reasoning', text: str(b.text) ?? '' }); break;
        case 'thinking': if (str(b.thinking)) out.push({ kind: 'reasoning', text: b.thinking as string }); break;
        case 'redacted_thinking': out.push({ kind: 'reasoning', text: '(reasoning withheld by the provider)' }); break;
        case 'tool_use': {
          const c = call(str(b.name) ?? '?', b.input, str(b.id), str(b.badJson));
          out.push(c);
          if (c.id) calls.set(c.id, c);
          break;
        }
        case 'tool_result': answer(b.id ?? b.tool_use_id, resultText(b.text ?? b.content), !!(b.isError ?? b.is_error)); break;
        case 'image': case 'image_url': case 'opaque': break; // the image is shown with the report; provider blocks mean nothing to a reader
        default: out.push(raw(b));
      }
      first = false;
    }
    first = false;
    if (Array.isArray(e.tool_calls)) {
      for (const t of e.tool_calls) {
        const fn = isObj(t) && isObj(t.function) ? t.function : undefined;
        if (!fn) { out.push(raw(t)); continue; }
        const text = str(fn.arguments) ?? '';
        let input: unknown, bad: string | undefined;
        try { input = text ? JSON.parse(text) : {}; } catch { bad = text; }
        const c = call(str(fn.name) ?? '?', input, str((t as Record<string, unknown>).id), bad);
        out.push(c);
        if (c.id) calls.set(c.id, c);
      }
    }
  }
  return out;
}

/** A command in words. `design` names a design id. */
export function commandText(c: Command, design: (id: number) => string): string {
  const fw = (x: { firmware?: number }) => (x.firmware === undefined ? '' : `, carrying ${design(x.firmware)}`);
  const message = (d: number[] | undefined) => (d ? `, telling it [${d.join(', ')}]` : '');
  switch (c.t) {
    case 'build': return `build ${design(c.designId)}${message(c.message)}${fw(c)}`;
    case 'cancel': return `cancel build queue item ${c.index}`;
    case 'baseProgram': return `run ${design(c.designId)} on the base` + (c.blueprints ? ` with blueprints ${c.blueprints.map(design).join(', ') || 'none'}` : '');
    case 'reflash': return `reflash #${c.unitId} with ${design(c.designId)}${message(c.message)}${fw(c)}`;
    case 'touch': return `touch-send [${c.message.join(', ')}] to #${c.unitId}`;
    case 'scrap': return `scrap #${c.unitId}`;
    case 'concede': return 'concede the match';
    default: return JSON.stringify(c);
  }
}

/** Line diff of two texts (longest common subsequence), or null when they are too big to compare cheaply. */
export function diffLines(before: string, after: string, limit = 250_000): DiffLine[] | null {
  const a = before ? before.split('\n') : [], b = after ? after.split('\n') : [];
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let ea = a.length, eb = b.length;
  while (ea > s && eb > s && a[ea - 1] === b[eb - 1]) { ea--; eb--; }
  const n = ea - s, m = eb - s;
  if (n * m > limit) return null;
  // lcs[i][j]: common length of a[s+i..ea) and b[s+j..eb)
  const lcs = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
    lcs[i][j] = a[s + i] === b[s + j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  const out: DiffLine[] = a.slice(0, s).map((text) => ({ op: ' ', text }));
  let i = 0, j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[s + i] === b[s + j]) { out.push({ op: ' ', text: a[s + i] }); i++; j++; }
    else if (i < n && (j === m || lcs[i + 1][j] >= lcs[i][j + 1])) out.push({ op: '-', text: a[s + i++] });
    else out.push({ op: '+', text: b[s + j++] });
  }
  for (let k = ea; k < a.length; k++) out.push({ op: ' ', text: a[k] });
  return out;
}

/** Every faction's wake-ups and every direct message, indexed for playback. Reads the replay it is given, and
 *  `update()` takes in the wake-ups and designs added to that replay since (a match in progress): the cost is
 *  that of the new ones, and the result is the same as reading the whole replay at once. */
export class AgentFeed {
  readonly factions: number;
  private lists: WakeEntry[][] = [];
  readonly dms: Dm[] = [];
  /** Goes up whenever `update` finds something new. */
  version = 0;
  private designs = new Map<number, string>();
  private designsDone = 0;
  private wakesDone = 0;
  private lastTick = -Infinity;
  private totals: Usage[] = [];
  private prevNotes: string[] = [];
  /** Per recipient: messages not yet shown to it, in the order of `dms`. */
  private unread: Dm[][] = [];

  constructor(private replay: Replay) {
    this.factions = replay.header.factions.length;
    this.reset();
    this.update();
  }

  private reset(): void {
    const n = this.factions;
    this.lists = Array.from({ length: n }, () => []);
    this.dms.length = 0;
    this.totals = Array.from({ length: n }, noUsage);
    this.prevNotes = Array.from({ length: n }, () => '');
    this.unread = Array.from({ length: n }, () => []);
    this.wakesDone = 0;
    this.lastTick = -Infinity;
  }

  /** Take in what the replay has gained since the last call. Returns whether there was anything. */
  update(): boolean {
    const { designs, wakes } = this.replay;
    if (this.designsDone === designs.length && this.wakesDone === wakes.length) return false;
    for (; this.designsDone < designs.length; this.designsDone++) this.designs.set(designs[this.designsDone].id, designs[this.designsDone].name);
    // A replay lists wake-ups in tick order. One that does not is read as a whole, in tick order (stable: the
    // replay's order within a tick).
    let ordered = true, last = this.lastTick;
    for (let i = this.wakesDone; i < wakes.length && ordered; i++) { ordered = wakes[i].tick >= last; last = wakes[i].tick; }
    if (ordered) for (; this.wakesDone < wakes.length; this.wakesDone++) this.add(wakes[this.wakesDone]);
    else {
      this.reset();
      for (const w of [...wakes].sort((x, y) => x.tick - y.tick)) this.add(w);
      this.wakesDone = wakes.length;
    }
    this.version++;
    return true;
  }

  /** One more wake-up, at a tick no earlier than any before it. */
  private add(w: WakeLine): void {
    this.lastTick = w.tick;
    const f = w.faction, list = this.lists[f];
    if (!list) return;
    const price = PRICES[this.replay.header.factions[f].model], total = this.totals[f];
    addUsage(total, w.usage);
    const before = this.prevNotes[f];
    this.prevNotes[f] = w.notes ?? '';
    const sent: Dm[] = (w.dms ?? []).map((d) => ({ tick: w.tick, from: f, to: d.to, text: d.text, ...(d.parting ? { parting: true as const } : {}) }));
    for (const d of sent) {
      // Kept in order of tick, then sender (stable); nearly always that is the end.
      let i = this.dms.length;
      while (i > 0 && (this.dms[i - 1].tick > d.tick || (this.dms[i - 1].tick === d.tick && this.dms[i - 1].from > d.from))) i--;
      this.dms.splice(i, 0, d);
    }
    const design = (id: number) => this.designs.get(id) ?? `design ${id}`;
    let items: FeedItem[] | undefined, diff: DiffLine[] | null | undefined;
    const entry: WakeEntry = {
      index: list.length, tick: w.tick, faction: f, observation: w.observation ?? { text: '' }, ...(w.skipped ? { skipped: w.skipped } : {}),
      commands: (w.commands ?? []).map((c) => commandText(c, design)),
      dmsSent: sent, dmsReceived: [], studied: w.studied ?? [], notes: w.notes ?? '', notesChanged: (w.notes ?? '') !== before,
      ...(w.usage ? { usage: w.usage } : {}), cost: w.usage ? usd(w.usage, price) : null,
      total: { usage: { ...total }, cost: total.calls ? usd(total, price) : null },
      get items() { return (items ??= transcriptItems(w.transcript ?? [], w.observation?.text ?? '')); },
      get notesDiff() { return diff === undefined ? (diff = diffLines(before, w.notes ?? '')) : diff; },
    };
    list.push(entry);
    // A message is read at the recipient's first wake-up after it was sent that was not lost (a lost one shows it again).
    if (!entry.skipped) {
      const waiting = this.unread[f], still: Dm[] = [];
      for (const d of waiting) { if (d.tick < w.tick) { d.read = w.tick; entry.dmsReceived.push(d); } else still.push(d); }
      this.unread[f] = still;
    }
    for (const d of sent) {
      const q = this.unread[d.to];
      if (!q) continue;
      let i = q.length;
      while (i > 0 && (q[i - 1].tick > d.tick || (q[i - 1].tick === d.tick && q[i - 1].from > d.from))) i--;
      q.splice(i, 0, d);
    }
  }

  /** All of a faction's wake-ups, oldest first. */
  wakes(faction: number): readonly WakeEntry[] { return this.lists[faction] ?? []; }
  /** How many of a faction's wake-ups happened at or before `tick`. */
  countUpTo(faction: number, tick: number): number {
    const list = this.wakes(faction);
    let lo = 0, hi = list.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (list[mid].tick <= tick) lo = mid + 1; else hi = mid; }
    return lo;
  }
  /** The faction's latest wake-up at or before `tick`. */
  wakeAt(faction: number, tick: number): WakeEntry | undefined { return this.wakes(faction)[this.countUpTo(faction, tick) - 1]; }
  /** Direct messages sent at or before `tick`, oldest first. */
  dmsUpTo(tick: number): Dm[] {
    let lo = 0, hi = this.dms.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (this.dms[mid].tick <= tick) lo = mid + 1; else hi = mid; }
    return this.dms.slice(0, lo);
  }
}
