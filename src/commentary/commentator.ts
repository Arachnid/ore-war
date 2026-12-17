// The commentator: a model that studies one replay with the analyst's questions as tools and writes a notes file
// and a shots file for it.
//
//   const r = await runCommentary({ replay: bytes, adapter, model: 'claude-opus-5-5' });
//   r.notes, r.shots   the files, checked by the same validators the viewer uses (null when there is nothing to keep)
//   r.finished         false when a budget ran out, or the model failed, before it called finish
//
// The session is one conversation on the harness's agent loop (LlmAgent), cut into rounds of a few tool calls so
// that the loop's own context trimming applies: when the conversation is full the oldest rounds are dropped. What
// the model has written (the Draft) lives here, not in the conversation, and each round begins with where it stands.
// Every writing tool checks its input against the real validators and against this replay, and refuses with a
// message the model can act on. Nothing here runs model-written code, and no key is ever in the result: pass the
// keys as `secrets` and every string that leaves is scrubbed of them.
import { HARNESS, type Budgets, type CommentaryBudgets } from '../config';
import type { CompleteRequest, Completion, ModelAdapter, ToolDef } from '../harness/adapters/types';
import { LlmAgent, type Toolbox } from '../harness/agent';
import { scrubber } from '../harness/match';
import { PRICES, addUsage, noUsage, usd, type Price, type Usage } from '../harness/spend';
import type { Replay } from '../replay/format';
import { parseReplay } from '../replay/reader';
import { ANALYST_TOOLS, Analyst, type ToolAnswer } from './analyst';
import { replayDigest } from './digest';
import { findQuote, searchQuotes } from './quotes';
import type { Moment } from './preview';
import { CONFIDENCES, NOTES_LIMITS, NOTE_KINDS, NOVELTIES, validateNotes, type Note, type NotesFile } from './notes';
import { commentatorPrompt } from './prompt';
import type { ArenaContext } from './scouting';
import { engineFault, firstBuilt, impossibleSpans, notBuiltYet, tally, wrongCounts, type FirstBuilt, type Tally } from './spectator';
import { SHOT_ANGLE, SHOT_LIMITS, cutMs, playMs, playSpeed, shotMs, shotStarts, titleMs, validateShots, WHOLE_MAP_SHOTS, type Shot, type ShotsFile } from './shots';

export const COMMENTARY_BUDGETS: CommentaryBudgets = (({ toolCalls, outputTokens, maxUsd, contextTokens, maxTokensPerCall }) => ({ toolCalls, outputTokens, maxUsd, contextTokens, maxTokensPerCall }))(HARNESS.commentary);

/** Why a session ended. `finished` is the only one that leaves finished work. */
export type StopReason = 'finished' | 'tool-calls' | 'output-tokens' | 'spend' | 'model-failed' | 'idle' | 'stopped';

export interface CommentaryProgress { round: number; toolCalls: number; outputTokens: number; usd: number | null; notes: number; shots: number }
export interface CommentaryOptions {
  /** The replay file's bytes, gzipped or plain. */
  replay: Uint8Array;
  adapter: ModelAdapter;
  /** The model's name: the author of the files, and what its price is looked up by. */
  model: string;
  /** US dollars per million tokens, when the model is not in the built-in price list. */
  price?: Price;
  budgets?: Partial<CommentaryBudgets>;
  /** Extra text for the prompt from whoever ordered the commentary. */
  instructions?: string;
  /** What the arena and each contestant did before this match (scouting.ts). */
  arena?: ArenaContext;
  /** API keys: taken out of everything in the result. */
  secrets?: string[];
  /** Called after each round. */
  onProgress?: (p: CommentaryProgress) => void;
  /** Asked after every model call: true ends the session after the tool calls in hand, with what is written kept. */
  shouldStop?: () => boolean;
  /** A still of a shot as the recording will show it (see preview.ts). Given, the commentator can see: it gets a
   *  look_at_shot tool, its model is sent pictures, and finish waits until every shot has been looked at as it stands. */
  look?: (file: ShotsFile, shot: number, moment: Moment) => Promise<Uint8Array>;
}
export interface CommentaryResult {
  /** Null when there is nothing to put in one (no note and no summary; no shot). */
  notes: NotesFile | null; shots: ShotsFile | null;
  /** True only when the model called finish and it was accepted. */
  finished: boolean;
  stoppedBecause: StopReason;
  /** More on why, when there is more: the model call's error. */
  detail?: string;
  /** Set when the session left nothing worth keeping. */
  error?: string;
  model: string;
  usage: Usage;
  /** What the session cost, or null when no price is known for the model. */
  usd: number | null;
  toolCalls: number;
  budgets: CommentaryBudgets;
  /** Everything said and done, in order. */
  transcript: unknown[];
}

type Args = Record<string, unknown>;
const ok = (text: string): ToolAnswer => ({ text });
const bad = (text: string): ToolAnswer => ({ text: 'error: ' + text, isError: true });
const clip = (text: string, n: number): string => (text.length > n ? text.slice(0, n - 1) + '…' : text);
const secs = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;
const clock = (ms: number): string => `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}`;
const minutes = (ms: number): string => `${Math.floor(ms / 60000)} min ${Math.round((ms % 60000) / 1000)} s`;
const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;

const NOTE_ARGS = ['tick', 'endTick', 'kind', 'title', 'text', 'factions', 'units', 'cells', 'evidence', 'confidence', 'novelty'] as const;
const SHOT_ARGS = ['from', 'to', 'speed', 'holdMs', 'camera', 'angle', 'view', 'select', 'narration', 'notes', 'card', 'quote', 'callouts', 'hud'] as const;

/**
 * The commentary being written: notes, shots, summary and title for one replay, and the operations on them.
 * Each operation takes a tool call's arguments and gives the answer to show the model; one that would leave
 * anything invalid changes nothing and says why.
 */
export class Draft {
  notes: Note[] = [];
  shots: Shot[] = [];
  summary = '';
  tagline = '';
  title = '';
  finished = false;
  /** Set when the commentator can see: then every shot must be looked at, as it stands, before finish. */
  reviewing = false;
  /** Shots looked at, as they stood when looked at. */
  private looked = new Set<string>();
  private nextId = 1;
  private units = new Set<number>();
  private last: number;
  private counted?: Tally;
  /** Bots per faction per tick, to check counts said in text people read (worked out when first asked). */
  private get counts(): Tally { return (this.counted ??= tally(this.replay)); }
  private builtAt?: FirstBuilt;
  /** When each bot design first came on the map, to check text over a shot names only bots there are by then. */
  private get built(): FirstBuilt { return (this.builtAt ??= firstBuilt(this.replay)); }

  /** `digest`: the replay's (see replayDigest). `author`: who is writing, for the files. */
  constructor(readonly replay: Replay, readonly digest: string, readonly author: string) {
    this.last = replay.ticks.length - 1;
    for (const t of replay.ticks) for (const u of t.units) this.units.add(u[0]);
  }

  private get map() { return this.replay.header.map; }
  private get factions(): string { return this.replay.header.factions.map((f, i) => `${i} ${clip(f.name, 40)}`).join(', '); }
  notesFile(notes: Note[] = this.notes, summary: string = this.summary, tagline: string = this.tagline): unknown { return { version: 1, replay: this.digest, author: this.author, summary, ...(tagline.trim() ? { tagline } : {}), notes }; }
  shotsFile(shots: Shot[] = this.shots, title: string = this.title): unknown { return { version: 1, replay: this.digest, author: this.author, title, shots }; }
  /** The length of the cut as it stands, title card included. */
  get cutMs(): number { return cutMs(this.shotsFile() as ShotsFile); }

  // ---------- notes ----------

  /** What is wrong with a note for this replay, beyond what the format's validator says. */
  private noteFaults(n: Note): string[] {
    const out: string[] = [], n_f = this.replay.header.factions.length;
    if (n.tick > this.last) out.push(`tick ${n.tick} is past the end of the match (its last tick is ${this.last})`);
    if (n.endTick !== undefined && n.endTick > this.last) out.push(`endTick ${n.endTick} is past the end of the match (its last tick is ${this.last})`);
    for (const f of n.factions ?? []) if (f >= n_f) out.push(`there is no faction ${f}. Factions: ${this.factions}`);
    for (const u of n.units ?? []) if (!this.units.has(u)) out.push(`there is no unit ${u} in the record (unit ids are the numbers after # in the analyst's answers)`);
    for (const c of n.cells ?? []) if (c.x >= this.map.width || c.y >= this.map.height) out.push(`cell (${c.x},${c.y}) is off the map, which is ${this.map.width} by ${this.map.height} (x 0 to ${this.map.width - 1}, y 0 to ${this.map.height - 1})`);
    // A note's title and text are shown to viewers: a length of time the match could not hold is a misreading of ticks.
    for (const span of impossibleSpans(`${n.title}\n${n.text}`, this.last)) out.push(span);
    for (const wrong of wrongCounts(`${n.title}\n${n.text}`, this.counts)) out.push(wrong);
    return out;
  }
  /** Put `note` in place of the one with its id, or add it; the answer names what was dropped along the way. */
  private putNote(note: Args, verb: string): ToolAnswer {
    const others = this.notes.filter((n) => n.id !== note.id);
    const r = validateNotes(this.notesFile([...others, note as unknown as Note]));
    // The other notes passed before, so every fault is this one's: say it without the validator's "notes[3] (id 7): ".
    if (!r.ok) return bad(r.errors.map((e) => e.replace(/^notes\[\d+\]( \(id \d+\))?: /, '')).join('; '));
    const clean = r.file.notes.find((n) => n.id === note.id)!;
    const faults = this.noteFaults(clean);
    if (faults.length) return bad(faults.join('; '));
    this.notes = r.file.notes;
    const warned = r.warnings.filter((w) => !w.startsWith('notes were not in order')).map((w) => w.replace(/^notes\[\d+\]( \(id \d+\))?: /, ''));
    return ok(`${verb} note ${clean.id}: ${this.noteRow(clean)}. ${plural(this.notes.length, 'note')} now.` + (warned.length ? ` Note: ${warned.join('; ')}.` : ''));
  }
  private noteRow(n: Note): string {
    return `tick ${n.tick}${n.endTick === undefined ? '' : `-${n.endTick}`}, ${n.kind}, ${n.confidence ?? 'no confidence given'}${n.novelty ? `, ${n.novelty}` : ''}, "${clip(n.title, NOTES_LIMITS.title)}"`;
  }
  addNote(a: Args): ToolAnswer {
    const C = HARNESS.commentary;
    if (this.notes.length >= C.notes) return bad(`there are already ${C.notes} notes, the most a commentary may hold. Remove or merge one first (list_notes shows them)`);
    const r = this.putNote({ ...a, id: this.nextId }, 'added');
    if (!r.isError) this.nextId++;
    return r;
  }
  private noNote(id: unknown): ToolAnswer {
    return bad(`there is no note ${JSON.stringify(id) ?? 'undefined'}. ${this.notes.length ? `Note ids: ${this.notes.map((x) => x.id).sort((x, y) => x - y).join(', ')}` : 'There are no notes yet'}`);
  }
  editNote(a: Args): ToolAnswer {
    const n = this.notes.find((x) => x.id === a.id);
    if (!n) return this.noNote(a.id);
    if (!NOTE_ARGS.some((k) => a[k] !== undefined)) return bad(`nothing to change: give at least one of ${NOTE_ARGS.join(', ')}`);
    return this.putNote(merged(n, a, NOTE_ARGS), 'changed');
  }
  removeNote(a: Args): ToolAnswer {
    const id = a.id;
    if (!this.notes.some((x) => x.id === id)) return this.noNote(id);
    this.notes = this.notes.filter((x) => x.id !== id);
    const users = this.shots.flatMap((s, i) => (s.notes?.includes(id as number) ? [i + 1] : []));
    return ok(`removed note ${id}. ${plural(this.notes.length, 'note')} now.` + (users.length ? ` Shot${users.length === 1 ? '' : 's'} ${users.join(', ')} still name${users.length === 1 ? 's' : ''} it: take it off with edit_shot, or finish will be refused.` : ''));
  }
  listNotes(a: Args): ToolAnswer {
    if (a.id !== undefined) {
      const n = this.notes.find((x) => x.id === a.id);
      return n ? ok(JSON.stringify(n, null, 1)) : this.noNote(a.id);
    }
    const head = `${plural(this.notes.length, 'note')} (at most ${HARNESS.commentary.notes}). Summary: ${this.summary.trim() ? `${[...this.summary].length} characters` : 'not set'}.`;
    if (!this.notes.length) return ok(head);
    const used = new Map<number, number[]>();
    this.shots.forEach((s, i) => { for (const id of s.notes ?? []) used.set(id, [...(used.get(id) ?? []), i + 1]); });
    const rows = this.notes.map((n) => `${n.id}: ${this.noteRow(n)}; ${plural(n.evidence?.length ?? 0, 'evidence line')}; ${used.has(n.id) ? `in shot${used.get(n.id)!.length === 1 ? '' : 's'} ${used.get(n.id)!.join(', ')}` : 'in no shot'}`);
    return ok(`${head} In order of tick; the number first is the id. list_notes with an id shows one in full.\n${rows.join('\n')}`);
  }
  setSummary(a: Args): ToolAnswer {
    if (typeof a.text !== 'string' || !a.text.trim()) return bad('text must be the summary: the match in a paragraph');
    const words = engineFault('the summary', a.text, this.units, this.last, this.counts);
    if (words) return bad(words);
    const r = validateNotes(this.notesFile(this.notes, a.text));
    if (!r.ok) return bad(r.errors.join('; '));
    this.summary = a.text;
    return ok(`summary set (${[...a.text].length} of at most ${NOTES_LIMITS.summary} characters).`);
  }
  setTagline(a: Args): ToolAnswer {
    if (typeof a.text !== 'string' || !a.text.trim()) return bad('text must be the tagline: the match in a few words');
    const words = engineFault('the tagline', a.text, this.units, this.last, this.counts);
    if (words) return bad(words);
    const r = validateNotes(this.notesFile(this.notes, this.summary, a.text));
    if (!r.ok) return bad(r.errors.join('; '));
    this.tagline = r.file.tagline ?? '';
    return ok(`tagline set: "${this.tagline}".`);
  }

  // ---------- shots ----------


  /** What is wrong with a shot for this replay, beyond what the format's validator says. */
  private shotFaults(s: Shot): string[] {
    const out: string[] = [], m = this.map, c = s.camera;
    const unit = (id: number, what: string) => { if (!this.units.has(id)) out.push(`${what}: there is no unit ${id} in the record`); };
    if ('follow' in c) unit(c.follow, 'camera.follow');
    else if ('fit' in c) {
      if (c.fit !== 'map' && (c.fit.x >= m.width || c.fit.y >= m.height || c.fit.x + c.fit.width <= 0 || c.fit.y + c.fit.height <= 0)) out.push(`camera.fit: that region is off the map, which is ${m.width} by ${m.height}`);
    } else if (c.x < 0 || c.y < 0 || c.x >= m.width || c.y >= m.height) out.push(`camera: cell (${c.x},${c.y}) is off the map, which is ${m.width} by ${m.height} (x 0 to ${m.width - 1}, y 0 to ${m.height - 1})`);
    if (s.select !== undefined) unit(s.select, 'select');
    // A side's view with nothing of its own on the map is a black screen.
    if (typeof s.view === 'number' && ![s.from, s.speed > 0 ? s.to : s.from].some((t) => this.replay.ticks[t]?.units.some((u) => u[2] === s.view))) {
      out.push(`view: faction ${s.view} has nothing on the map at tick ${s.from}${s.speed > 0 && s.to !== s.from ? ` or tick ${s.to}` : ''}, so its view is dark; show the truth instead`);
    }
    // A key or an address in hex means nothing to a viewer, and reads as noise on the card.
    if (s.quote && /\b0x[0-9a-f]{4,}/i.test(s.quote.text)) out.push('quote: it has a hex number in it, which means nothing to a viewer: quote a stretch of it without the number, or another passage');
    if (s.quote && !findQuote(this.replay, s.quote.faction, s.quote.text)) out.push(`quote: those words are not in faction ${s.quote.faction}'s record word for word (find_quote finds what it did write; quote it exactly, or a shorter stretch of it)`);
    for (const [j, c] of (s.callouts ?? []).entries()) {
      if (c.unit !== undefined) unit(c.unit, `callouts[${j}].unit`);
      else if (c.cell && (c.cell.x >= m.width || c.cell.y >= m.height)) out.push(`callouts[${j}].cell: (${c.cell.x},${c.cell.y}) is off the map, which is ${m.width} by ${m.height}`);
    }
    // What people read: the caption, the callouts and where a quote is from.
    for (const [what, text] of [['narration', s.narration], ['quote.source', s.quote?.source], ...(s.callouts ?? []).map((c, j) => [`callouts[${j}].text`, c.text])] as const) {
      const words = engineFault(what, text, this.units, this.last, this.counts);
      if (words) out.push(words);
      const ahead = text ? notBuiltYet(text, this.built, Math.max(s.from, s.to), this.replay.header.factions.map((f) => f.name)) : [];
      if (ahead.length) out.push(`${what}: ${ahead.join('; ')}`);
    }
    const missing = (s.notes ?? []).filter((id) => !this.notes.some((n) => n.id === id));
    if (missing.length) out.push(`notes: there is no note ${missing.join(', ')}. ${this.notes.length ? `Note ids: ${this.notes.map((n) => n.id).sort((x, y) => x - y).join(', ')}` : 'There are no notes yet: add the note first'}`);
    return out;
  }
  /** Things worth telling the model about a shot that are not faults. */
  private shotHints(s: Shot): string[] {
    const out: string[] = [], onMap = (id: number, t: number) => this.replay.ticks[t]?.units.some((u) => u[0] === id);
    for (const [what, id] of [['follows', 'follow' in s.camera ? s.camera.follow : undefined], ['selects', s.select]] as const) {
      if (id !== undefined && !onMap(id, s.from) && !onMap(id, s.speed > 0 ? s.to : s.from)) out.push(`it ${what} unit ${id}, which is not on the map at tick ${s.from}${s.speed > 0 && s.to !== s.from ? ` or tick ${s.to}` : ''} (unit_life says when it lived)`);
    }
    // A shot that needs longer than its ticks is slowed to fill it, so far and no further (shots.ts playSpeed).
    const play = playMs(s), hold = s.holdMs ?? 0, all = shotMs(s), speed = playSpeed(s);
    const moving = speed > 0 ? (play * s.speed) / speed : 0, waits = all - hold - moving;
    if (s.narration && waits > 500) out.push(`its ticks${hold ? ' and hold' : ''} take ${secs(play + hold)} but the narration needs ${secs(all)} to read, so ${speed > 0 ? `even slowed as far as a shot is (to ${Math.round((speed / s.speed) * 100)}% of its speed) ` : ''}the last frame waits ${secs(waits)}`);
    else if (s.narration && speed < s.speed) out.push(`the narration takes longer to read than the ticks take, so the shot plays at ${Math.round((speed / s.speed) * 100)}% of its speed`);
    return out;
  }
  private shotRow(s: Shot): string {
    const c = s.camera;
    const camera = 'follow' in c ? `following unit ${c.follow} at zoom ${c.zoom}` : 'fit' in c ? (c.fit === 'map' ? 'whole map' : `region (${c.fit.x},${c.fit.y}) ${c.fit.width}x${c.fit.height}`) : `cell (${c.x},${c.y}) at zoom ${c.zoom}`;
    const a = s.angle, angle = a && (a.yaw || a.tilt !== undefined || a.turn) ? `, from yaw ${a.yaw ?? SHOT_ANGLE.yaw} tilt ${a.tilt ?? SHOT_ANGLE.tilt}${a.turn ? ` turning ${a.turn}` : ''}` : '';
    return `${s.speed > 0 ? `ticks ${s.from}-${s.to} at ${s.speed}/s` : `still on tick ${s.from}`}${s.holdMs ? `, hold ${secs(s.holdMs)}` : ''}; ${camera}${angle}`
      + (s.view !== undefined && s.view !== 'truth' ? `; as faction ${s.view} saw it` : '') + (s.select !== undefined ? `; unit ${s.select} selected` : '') + (s.notes?.length ? `; notes ${s.notes.join(', ')}` : '');
  }
  private total(): string {
    const C = HARNESS.commentary.cut, ms = this.cutMs, n = this.shots.length;
    const off = [n < C.shotsMin || n > C.shotsMax ? `${C.shotsMin} to ${C.shotsMax} shots` : '', ms < C.minutesMin * 60000 || ms > C.minutesMax * 60000 ? `${C.minutesMin} to ${C.minutesMax} minutes` : ''].filter(Boolean);
    return `The cut is now ${plural(n, 'shot')}, ${minutes(ms)}` + (this.title.trim() ? ' with the title card' : '') + (off.length ? ` (the aim is ${off.join(' and ')}).` : '.');
  }
  /** Check a list of shots as a whole file; the faults of shot `i` (from 0) come back without their "shots[i]". */
  private checkShots(shots: unknown[], i: number): { shot: Shot; warnings: string[] } | ToolAnswer {
    const r = validateShots(this.shotsFile(shots as Shot[]), { length: this.replay.ticks.length, factions: this.replay.header.factions.length });
    const mine = (text: string) => text.replace(new RegExp(`^shots\\[${i}\\]\\.?:? ?`), '');
    if (!r.ok) {
      const tooLong = r.errors.length === 1 && r.errors[0].startsWith('the cut is');
      return bad(tooLong ? `with this the ${r.errors[0].slice(4)}. Shorten or remove a shot (list_shots shows each one's length)` : r.errors.map(mine).join('; '));
    }
    const faults = this.shotFaults(r.file.shots[i]);
    const wholeMap = (s: Shot) => 'fit' in s.camera && s.camera.fit === 'map';
    if (wholeMap(r.file.shots[i]) && r.file.shots.filter(wholeMap).length > WHOLE_MAP_SHOTS) {
      faults.push(`camera: the cut already has ${WHOLE_MAP_SHOTS} whole-map shots, where every bot is a speck; frame the part of the map where this happens (fit a region, or a cell and zoom)`);
    }
    if (faults.length) return bad(faults.join('; '));
    return { shot: r.file.shots[i], warnings: r.warnings.map(mine) };
  }
  private positionArg(v: unknown, name: string, max: number): number | ToolAnswer {
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > max) {
      return bad(max < 1 ? `there are no shots yet` : `${name} must be a whole number from 1 to ${max} (${name === 'shot' ? `there are ${plural(this.shots.length, 'shot')}` : 'a place in the cut'})`);
    }
    return v;
  }
  private placed(shots: Shot[], at: number, shot: Shot, warnings: string[], verb: string): ToolAnswer {
    this.shots = shots;
    const notes = [...warnings, ...this.shotHints(shot)];
    return ok(`${verb} shot ${at + 1} of ${shots.length}: ${this.shotRow(shot)}; ${secs(shotMs(shot))} on screen. ${this.total()}` + (notes.length ? ` Note: ${notes.join('; ')}.` : ''));
  }
  /** The shot to look at, and that it has been looked at as it stands now. */
  lookTarget(a: Args): { index: number; moment: Moment } | ToolAnswer {
    const i = this.positionArg(a.shot, 'shot', this.shots.length);
    if (typeof i !== 'number') return i;
    const moment = a.moment ?? 'middle';
    if (moment !== 'start' && moment !== 'middle' && moment !== 'end') return bad('moment must be "start", "middle" or "end"');
    return { index: i - 1, moment };
  }
  markLooked(index: number): void { this.looked.add(JSON.stringify(this.shots[index])); }
  findQuote(a: Args): ToolAnswer {
    const f = a.faction, words = a.words;
    if (typeof f !== 'number' || !Number.isInteger(f) || f < 0 || f >= this.replay.header.factions.length) return bad(`faction must be one of: ${this.factions}`);
    if (!Array.isArray(words) || !words.length || !words.every((w) => typeof w === 'string' && w.trim())) return bad('words must be a list of one or more words');
    const found = searchQuotes(this.replay, f, (words as string[]).map((w) => w.trim()));
    return ok(found.length ? found.map((p) => `${p.source}: "${p.excerpt}"`).join('\n') : `nothing faction ${f} wrote has all of: ${(words as string[]).join(', ')}`);
  }
  addShot(a: Args): ToolAnswer {
    const C = HARNESS.commentary;
    if (this.shots.length >= C.shots) return bad(`there are already ${C.shots} shots, the most a commentary may hold. Remove one first`);
    const { position, ...fields } = a;
    const at = position === undefined || position === null ? this.shots.length + 1 : this.positionArg(position, 'position', this.shots.length + 1);
    if (typeof at !== 'number') return at;
    const shots = [...this.shots.slice(0, at - 1), fields as unknown as Shot, ...this.shots.slice(at - 1)];
    const r = this.checkShots(shots, at - 1);
    if (!('shot' in r)) return r;
    shots[at - 1] = r.shot;
    return this.placed(shots, at - 1, r.shot, r.warnings, 'added');
  }
  editShot(a: Args): ToolAnswer {
    const i = this.positionArg(a.shot, 'shot', this.shots.length);
    if (typeof i !== 'number') return i;
    const to = a.position === undefined || a.position === null ? i : this.positionArg(a.position, 'position', this.shots.length);
    if (typeof to !== 'number') return to;
    if (to === i && !SHOT_ARGS.some((k) => a[k] !== undefined)) return bad(`nothing to change: give at least one of ${SHOT_ARGS.join(', ')}, or a position to move it to`);
    const shots = this.shots.filter((_s, k) => k !== i - 1);
    shots.splice(to - 1, 0, merged(this.shots[i - 1], a, SHOT_ARGS) as unknown as Shot);
    const r = this.checkShots(shots, to - 1);
    if (!('shot' in r)) return r;
    shots[to - 1] = r.shot;
    return this.placed(shots, to - 1, r.shot, r.warnings, to === i ? 'changed' : `moved shot ${i} to`);
  }
  removeShot(a: Args): ToolAnswer {
    const i = this.positionArg(a.shot, 'shot', this.shots.length);
    if (typeof i !== 'number') return i;
    this.shots = this.shots.filter((_s, k) => k !== i - 1);
    return ok(`removed shot ${i}; the shots after it moved up one. ${this.total()}`);
  }
  listShots(a: Args): ToolAnswer {
    if (a.shot !== undefined) {
      const i = this.positionArg(a.shot, 'shot', this.shots.length);
      return typeof i !== 'number' ? i : ok(JSON.stringify(this.shots[i - 1], null, 1));
    }
    const file = this.shotsFile() as ShotsFile, card = titleMs(file);
    const head = `Title: ${this.title.trim() ? `"${this.title}" (its card is up for ${secs(card)})` : 'not set'}. ${this.total()}`;
    if (!this.shots.length) return ok(head);
    const starts = shotStarts(file);
    const rows = this.shots.map((s, i) => `${i + 1}. starts ${clock(starts[i])}, lasts ${secs(shotMs(s))}, ends ${clock(starts[i] + shotMs(s))}: ${this.shotRow(s)}; ${s.narration ? `"${clip(s.narration, 90)}"` : 'no narration'}`);
    return ok(`${head} In playing order; list_shots with a shot number shows one in full.\n${rows.join('\n')}`);
  }
  setTitle(a: Args): ToolAnswer {
    if (typeof a.text !== 'string' || !a.text.trim()) return bad('text must be the title of the cut');
    if (a.text.length > SHOT_LIMITS.title) return bad(`the title is ${a.text.length} characters; at most ${SHOT_LIMITS.title} are allowed`);
    const words = engineFault('the title', a.text, this.units, this.last, this.counts);
    if (words) return bad(words);
    const before = this.title;
    this.title = a.text;
    // The title card takes time too, and the whole cut has a limit.
    if (this.cutMs > SHOT_LIMITS.cutMs) { this.title = before; return bad(`with this title's card the cut would be over ${minutes(SHOT_LIMITS.cutMs)}. Shorten or remove a shot first`); }
    return ok(`title set (${a.text.length} of at most ${SHOT_LIMITS.title} characters).`);
  }

  // ---------- the end ----------

  /** What finish still wants, each as something to do. */
  missing(): string[] {
    const out: string[] = [];
    if (!this.summary.trim()) out.push('there is no summary (set_summary)');
    if (!this.tagline.trim()) out.push('there is no tagline (set_tagline)');
    if (!this.title.trim()) out.push('the cut has no title (set_title)');
    if (!this.notes.length) out.push('there are no notes (add_note)');
    if (!this.shots.length) out.push('there are no shots (add_shot)');
    this.shots.forEach((s, i) => {
      const gone = (s.notes ?? []).filter((id) => !this.notes.some((n) => n.id === id));
      if (gone.length) out.push(`shot ${i + 1} names note ${gone.join(', ')}, which does not exist (edit_shot with new notes, or [] for none)`);
    });
    const unseen = this.reviewing ? this.shots.flatMap((s, i) => (this.looked.has(JSON.stringify(s)) ? [] : [i + 1])) : [];
    if (unseen.length) out.push(`shot${unseen.length === 1 ? '' : 's'} ${unseen.join(', ')} ${unseen.length === 1 ? 'has' : 'have'} not been looked at as ${unseen.length === 1 ? 'it stands' : 'they stand'} (look_at_shot: check the framing, that the action is in view and the graphics do not hide it, and fix what is wrong)`);
    return out;
  }
  finish(): ToolAnswer {
    const missing = this.missing();
    if (missing.length) return bad(`not finished yet: ${missing.join('; ')}.`);
    this.finished = true;
    return ok(`Finished: ${plural(this.notes.length, 'note')}, ${plural(this.shots.length, 'shot')}, a cut of ${minutes(this.cutMs)}. Nothing more can be changed.`);
  }
  /** One line on where the work stands, for the start of a round. */
  status(): string {
    const m = this.missing();
    return `${plural(this.notes.length, 'note')}, ${plural(this.shots.length, 'shot')}${this.shots.length ? ` (${minutes(this.cutMs)})` : ''}; summary ${this.summary.trim() ? 'set' : 'not set'}, tagline ${this.tagline.trim() ? 'set' : 'not set'}, title ${this.title.trim() ? 'set' : 'not set'}.` + (m.length ? '' : ' Everything finish asks for is there.');
  }

  /**
   * The files as they stand, each run through its validator one last time. A shot's ids of notes that no longer
   * exist are left out, so that unfinished work is still a pair of files that agree. Null: nothing to put in one.
   */
  files(): { notes: NotesFile | null; shots: ShotsFile | null } {
    const n = this.notes.length || this.summary.trim() || this.tagline.trim() ? validateNotes(this.notesFile()) : null;
    const ids = new Set(this.notes.map((x) => x.id));
    const kept = this.shots.map((s) => { const { notes, ...rest } = s; const live = (notes ?? []).filter((id) => ids.has(id)); return live.length ? { ...rest, notes: live } : rest; });
    const s = kept.length ? validateShots(this.shotsFile(kept), { length: this.replay.ticks.length, factions: this.replay.header.factions.length }) : null;
    return { notes: n?.ok ? n.file : null, shots: s?.ok ? s.file : null };
  }
}

/** `base` with the arguments named in `keys` laid over it: a value replaces, null takes an optional field away. */
function merged(base: object, a: Args, keys: readonly string[]): Args {
  const out: Args = { ...base };
  for (const k of keys) { if (a[k] === null) delete out[k]; else if (a[k] !== undefined) out[k] = a[k]; }
  return out;
}

// ---------- the draft's operations as tools ----------

export interface DraftTool extends ToolDef { run(draft: Draft, args: Args): ToolAnswer }
const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false });
const INT = { type: 'integer' };
const described = (schema: Record<string, unknown>, description: string) => ({ ...schema, description });

const NOTE_PROPS = {
  tick: { type: 'integer', description: 'The tick the note is at: where a viewer should be looking.' },
  endTick: { type: 'integer', description: 'The last tick it covers, for a note about a stretch. Leave out for one tick.' },
  kind: { type: 'string', enum: NOTE_KINDS },
  title: { type: 'string', description: `At most ${NOTES_LIMITS.title} characters.` },
  text: { type: 'string', description: `The finding, in plain words. At most ${NOTES_LIMITS.text} characters.` },
  factions: { type: 'array', items: INT, description: 'Faction numbers it concerns.' },
  units: { type: 'array', items: INT, description: 'Unit ids to highlight.' },
  cells: { type: 'array', items: obj({ x: INT, y: INT }, ['x', 'y']), description: `Map cells to highlight, at most ${NOTES_LIMITS.cells}.` },
  evidence: { type: 'array', items: { type: 'string' }, description: `What it rests on: one checkable fact a line, with its tick. Each at most ${NOTES_LIMITS.evidence} characters, at most ${NOTES_LIMITS.evidenceItems} lines.` },
  confidence: { type: 'string', enum: CONFIDENCES, description: 'seen: read straight from the record or shown by a counterfactual. inferred: follows from it. guess: your reading.' },
  novelty: { type: 'string', enum: NOVELTIES, description: 'Set against the earlier films in "The arena coming in", when you were given them: new (not seen in the arena before), new-for-side (seen elsewhere, new for this side), familiar.' },
};
const SHOT_PROPS = {
  from: { type: 'integer', description: 'First tick shown.' },
  to: { type: 'integer', description: 'Last tick shown, not before from. For a still, the same as from.' },
  speed: { type: 'number', description: `Ticks per second, ${SHOT_LIMITS.speedMin} to ${SHOT_LIMITS.speedMax}; 0 holds on "from" (a still).` },
  holdMs: { type: 'number', description: `Extra milliseconds on the last frame (or the still), at most ${SHOT_LIMITS.holdMs}.` },
  camera: { type: 'object', description: `One of {"fit":"map"}, {"fit":{"x","y","width","height"}} (a region in cells), {"x","y","zoom"} (a cell at the centre) or {"follow": unit id, "zoom"}. Zoom ${SHOT_LIMITS.zoomMin} to ${SHOT_LIMITS.zoomMax}.` },
  angle: { type: 'object', description: `Where the camera stands, in degrees, each optional: {"yaw": -${SHOT_LIMITS.yawMax} to ${SHOT_LIMITS.yawMax} (0 looks north from the south, the default; 90 looks east), "tilt": ${SHOT_LIMITS.tiltMin} (low over the ground) to ${SHOT_LIMITS.tiltMax} (straight down), default ${SHOT_ANGLE.tilt}, "turn": degrees it goes round its point over the shot, at most ${SHOT_LIMITS.turnMax} either way}.` },
  view: { type: ['string', 'integer'], description: '"truth" (the default), or a faction\'s number to draw the map as that faction saw it.' },
  select: { type: 'integer', description: 'A unit whose inspector is open during the shot.' },
  narration: { type: 'string', description: `The caption, at most ${SHOT_LIMITS.narration} characters. "" for none.` },
  notes: { type: 'array', items: INT, description: 'Ids of notes to show while the shot plays.' },
  card: { type: 'object', description: 'A lower-third card introducing a faction while the shot plays: {"faction": its number}. Its name, colour and model.' },
  quote: { type: 'object', description: `A faction's own words on a card over the picture: {"faction", "text": exactly as it wrote them, at most ${SHOT_LIMITS.quote} characters, "source": where, e.g. "wake-up at tick 600", "message to Blue", "program raider"}. Checked against the record.` },
  callouts: { type: 'array', items: { type: 'object' }, description: `Up to ${SHOT_LIMITS.callouts} short labels pinned to the picture: {"unit": id, "text"} or {"cell": {"x","y"}, "text"}, text at most ${SHOT_LIMITS.callout} characters.` },
  hud: { type: 'boolean', description: 'false hides the scoreboard (bases\' hit points, ore, crystal and bots) for this shot. It is shown by default.' },
};
const optional = (props: Record<string, Record<string, unknown>>, keys: string[]) => Object.fromEntries(Object.entries(props).map(([k, v]) => [k, keys.includes(k) ? { ...v, type: [...[v.type].flat(), 'null'], description: `${v.description ?? ''} null removes it.`.trim() } : v]));
const SHOT_NUMBER = described(INT, 'The shot\'s number in playing order, from 1 (list_shots shows them).');

export const DRAFT_TOOLS: DraftTool[] = [
  { name: 'add_note', description: 'Write down a finding as a note on the replay. Answers with the note\'s id. Checked against the match: ticks, factions, units and cells must exist.',
    schema: obj(NOTE_PROPS, ['tick', 'kind', 'title', 'text']), run: (d, a) => d.addNote(a) },
  { name: 'edit_note', description: 'Change a note: give its id and only the fields to change.',
    schema: obj({ id: described(INT, 'The note\'s id.'), ...optional(NOTE_PROPS, ['endTick', 'factions', 'units', 'cells', 'evidence', 'confidence', 'novelty']) }, ['id']), run: (d, a) => d.editNote(a) },
  { name: 'remove_note', description: 'Delete a note by id. Shots that name it must then be edited.', schema: obj({ id: INT }, ['id']), run: (d, a) => d.removeNote(a) },
  { name: 'list_notes', description: 'Your notes so far, one row each, and which shots show them. With an id: that note in full.', schema: obj({ id: INT }), run: (d, a) => d.listNotes(a) },
  { name: 'add_shot', description: 'Add a shot to the cut: at the end, or at a position. Answers with how long it is on screen and how long the cut now is. Checked against the match: ticks, units, the faction of a view, note ids, and the length of the whole cut.',
    schema: obj({ ...SHOT_PROPS, position: described(INT, 'Where in the cut to put it, from 1; the shots from there on move down. Left out: at the end.') }, ['from', 'to', 'speed', 'camera', 'narration']), run: (d, a) => d.addShot(a) },
  { name: 'edit_shot', description: 'Change a shot, move it, or both: give its number, only the fields to change, and a position to move it to.',
    schema: obj({ shot: SHOT_NUMBER, ...optional(SHOT_PROPS, ['holdMs', 'angle', 'view', 'select', 'notes', 'card', 'quote', 'callouts', 'hud']), position: described(INT, 'The place to move it to, from 1.') }, ['shot']), run: (d, a) => d.editShot(a) },
  { name: 'remove_shot', description: 'Take a shot out of the cut by its number.', schema: obj({ shot: SHOT_NUMBER }, ['shot']), run: (d, a) => d.removeShot(a) },
  { name: 'list_shots', description: 'The cut so far in playing order: when each shot starts and ends, how long it lasts, what it shows, and the total. With a shot number: that shot in full.', schema: obj({ shot: SHOT_NUMBER }), run: (d, a) => d.listShots(a) },
  { name: 'set_summary', description: `Set the summary of the notes: the match in a paragraph, at most ${NOTES_LIMITS.summary} characters. Replaces any earlier one.`, schema: obj({ text: { type: 'string' } }, ['text']), run: (d, a) => d.setSummary(a) },
  { name: 'set_tagline', description: `Set the tagline: the match in a few words (at most ${NOTES_LIMITS.taglineWords} words, ${NOTES_LIMITS.tagline} characters), shown beside it in lists of matches. Replaces any earlier one.`, schema: obj({ text: { type: 'string' } }, ['text']), run: (d, a) => d.setTagline(a) },
  { name: 'set_title', description: `Set the title of the cut, shown as a card before the first shot. At most ${SHOT_LIMITS.title} characters. Replaces any earlier one.`, schema: obj({ text: { type: 'string' } }, ['text']), run: (d, a) => d.setTitle(a) },
  { name: 'find_quote', description: `Passages a faction wrote (its agent's reasoning and replies, notes, messages, and its programs' source) with all the given words in them, each with where it is from: for a quote card, which must quote the record exactly.`,
    schema: obj({ faction: described(INT, 'The faction.'), words: { type: 'array', items: { type: 'string' }, description: 'Words every passage must contain (any case).' } }, ['faction', 'words']), run: (d, a) => d.findQuote(a) },
  { name: 'finish', description: 'Hand in the notes and the cut. Refused, with what is missing, until there is a summary, a tagline, a title, at least one note and one shot, and every note a shot names exists. Ends the session.', schema: obj({}), run: (d) => d.finish() },
];

/** Seeing a shot: only for a commentator that can see. */
const LOOK_TOOL = { name: 'look_at_shot', description: 'A picture of a shot as the recording will show it (map, camera, angle, graphics and caption), at its start, middle or end. Every shot must be looked at, as it stands, before finish.',
  schema: obj({ shot: SHOT_NUMBER, moment: { type: 'string', enum: ['start', 'middle', 'end'], description: 'Where in the shot. Default middle.' } }, ['shot']) };

/** Every tool the commentator has: the analyst's questions, then the draft's operations. Counts the calls made. */
export class CommentatorTools implements Toolbox {
  calls = 0;
  /** Calls made since `newRound`, and how many make a round. */
  private inRound = 0;
  /** Set from outside to end the round, and the session, after the calls in hand (the spending limit). */
  stop = false;
  constructor(readonly analyst: Analyst, readonly draft: Draft, private round: number = HARNESS.commentary.roundToolCalls, private look?: CommentaryOptions['look']) {
    if (look) draft.reviewing = true;
  }

  defs(): ToolDef[] { return [...ANALYST_TOOLS, ...DRAFT_TOOLS, ...(this.look ? [LOOK_TOOL] : [])].map(({ name, description, schema }) => ({ name, description, schema })); }
  newRound(): void { this.inRound = 0; }
  get ended(): boolean { return this.draft.finished || this.stop || this.inRound >= this.round; }

  async call(name: string, input: unknown): Promise<ToolAnswer & { png?: Uint8Array }> {
    this.calls++; this.inRound++;
    if (this.draft.finished) return bad('the commentary is finished: nothing more can be asked or changed');
    const question = ANALYST_TOOLS.find((t) => t.name === name);
    try {
      if (question) return question.run(this.analyst, input);
      if (name === LOOK_TOOL.name && this.look) {
        const t = this.draft.lookTarget((input ?? {}) as Args);
        if (!('index' in t)) return t;
        const png = await this.look(this.draft.shotsFile() as ShotsFile, t.index, t.moment);
        this.draft.markLooked(t.index);
        return { text: `Shot ${t.index + 1} at its ${t.moment}, as the recording will show it.`, png };
      }
      const tool = DRAFT_TOOLS.find((t) => t.name === name);
      if (!tool) return bad(`unknown tool "${clip(String(name), 60)}". Tools: ${this.defs().map((d) => d.name).join(', ')}`);
      if (input === null || typeof input !== 'object' || Array.isArray(input)) return bad('arguments must be a JSON object');
      const known = Object.keys((tool.schema as { properties: object }).properties);
      for (const k of Object.keys(input)) if (!known.includes(k)) return bad(`unknown argument "${clip(k, 40)}". Arguments: ${known.join(', ') || 'none'}`);
      for (const k of (tool.schema as { required: string[] }).required) if ((input as Args)[k] === undefined || (input as Args)[k] === null) return bad(`missing argument "${k}"`);
      return tool.run(this.draft, input as Args);
    } catch (e) {
      // The analyst answers a bad question itself; this is for a fault in the record or the re-simulation.
      return bad(`could not answer: ${clip(String((e as Error)?.message ?? e), 300)}`);
    }
  }
}

/** Counts what every model call used, as it happens, so that the spending limit can act between calls. */
class Meter implements ModelAdapter {
  readonly usage = noUsage();
  constructor(private inner: ModelAdapter, private after: () => void) {}
  async complete(req: CompleteRequest): Promise<Completion> {
    const res = await this.inner.complete(req);
    addUsage(this.usage, { calls: 1, input: res.usage.input, cacheRead: res.usage.cacheRead ?? 0, cacheWrite: res.usage.cacheWrite ?? 0, output: res.usage.output });
    this.after();
    return res;
  }
}

/**
 * Run one commentary session over a replay. Throws only when the replay cannot be read; a model that fails, or
 * budgets that run out, end the session with what was written so far (`finished` false), or with `error` set
 * when that is nothing.
 */
export async function runCommentary(o: CommentaryOptions): Promise<CommentaryResult> {
  const C = HARNESS.commentary;
  const B: CommentaryBudgets = { ...COMMENTARY_BUDGETS, ...o.budgets };
  const replay = parseReplay(o.replay);
  const author = clip(o.model.trim() || 'model', NOTES_LIMITS.author);
  const draft = new Draft(replay, await replayDigest(o.replay), author);
  const tools = new CommentatorTools(new Analyst(replay), draft, HARNESS.commentary.roundToolCalls, o.look);
  const price = o.price ?? PRICES[o.model];
  const cost = () => usd(meter.usage, price);
  const meter = new Meter(o.adapter, () => { if ((cost() ?? 0) >= B.maxUsd || o.shouldStop?.()) tools.stop = true; });
  const left = () => ({ calls: B.toolCalls - tools.calls, output: B.outputTokens - meter.usage.output });

  const system = commentatorPrompt({ replay, budgets: B, priced: !!price, instructions: o.instructions, sees: !!o.look, arena: o.arena });
  // The loop's per-turn budgets are the session's: one more turn may use all that is left.
  const budgets: Budgets = { toolCallsPerWake: B.toolCalls, outputTokensPerWake: B.outputTokens, maxTokensPerCall: B.maxTokensPerCall, contextTokens: B.contextTokens };
  const agent = new LlmAgent(meter, {
    system, model: o.model, vision: !!o.look, budgets,
    wording: { turn: 'the session', kept: 'Your notes and shots are unchanged: list_notes and list_shots show them.', keep: 'Anything you have found and not yet written as a note will be lost with them: add_note it now.' },
  });

  const transcript: unknown[] = [];
  let stoppedBecause: StopReason | '' = '', detail: string | undefined;
  let failed = 0, idle = 0, round = 0;
  while (!stoppedBecause) {
    const l = left();
    budgets.toolCallsPerWake = l.calls; budgets.outputTokensPerWake = l.output;
    const spent = cost();
    const state = `Left: ${plural(l.calls, 'tool call')}, about ${l.output} output tokens${spent === null ? '' : `, $${Math.max(0, B.maxUsd - spent).toFixed(2)} of spend`}. So far: ${draft.status()}`;
    const text = round === 0
      ? `The replay is loaded. Study the match, write your notes, build the cut, then call finish. Start with match_summary.\n\n${state}`
      : idle ? `You called no tool. The session ends only when you call finish, or when a budget runs out. Carry on, or finish.\n\n${state}`
      : `Carry on.\n\n${state}`;
    tools.newRound();
    const before = tools.calls;
    const rec = await agent.wake({ tick: 0, text, data: { ore: 0, crystal: 0, hp: 0, queue: 0, own: [], enemies: [] } }, tools);
    round++;
    transcript.push(...rec.transcript);
    o.onProgress?.({ round, toolCalls: tools.calls, outputTokens: meter.usage.output, usd: cost(), notes: draft.notes.length, shots: draft.shots.length });
    failed = rec.skipped ? failed + 1 : 0;
    idle = !rec.skipped && tools.calls === before ? idle + 1 : 0;
    const now = left();
    if (draft.finished) stoppedBecause = 'finished';
    else if (o.shouldStop?.()) stoppedBecause = 'stopped';
    else if (tools.stop) stoppedBecause = 'spend';
    else if (failed >= C.failedRounds) { stoppedBecause = 'model-failed'; detail = rec.skipped; }
    else if (now.calls <= 0) stoppedBecause = 'tool-calls';
    else if (now.output <= 0) stoppedBecause = 'output-tokens';
    else if (idle >= C.idleRounds) stoppedBecause = 'idle';
  }

  const files = draft.files();
  const nothing = !files.notes && !files.shots;
  const why: Record<StopReason, string> = {
    finished: 'finished', 'tool-calls': 'the tool-call budget ran out', 'output-tokens': 'the output-token budget ran out', spend: 'the spending limit was reached',
    'model-failed': `the model could not be called (${detail})`, idle: 'the model stopped calling tools', stopped: 'it was stopped',
  };
  const result: CommentaryResult = {
    ...files, finished: draft.finished, stoppedBecause, ...(detail ? { detail } : {}),
    ...(nothing ? { error: `the commentary came to nothing: ${why[stoppedBecause]} before a note or a shot was written` } : {}),
    model: o.model, usage: meter.usage, usd: cost(), toolCalls: tools.calls, budgets: B, transcript,
  };
  return scrubber(o.secrets)(result);
}
