// The tools an agent has. Every effect an agent can have on a match goes through here,
// as a simulator command that is also written to the replay.
import { baseChecks, botChecks } from './lint';
import { knownBox, knownRows, MAP_KEY } from './observe';
import { HARNESS, PART_NAMES, PARTS, designCrystal, designStats, powerBudget, RULES, type Rules, type Stats } from '../config';
import { practiceMapFor } from './practice';
import { describeSimulation, exampleSide, simulateMatch, type SimReport, type SimSide } from './simulate';
import { runTest } from '../bench/testbench';
import type { Match } from '../sim/sim';
import type { Command, MapFile, Unit } from '../sim/types';
import type { MatchRecorder } from '../replay/record';
import type { ToolDef } from './adapters/types';
import { Library, slotProblem, type SavedDesign } from './library';
import type { DesignOrigin } from './prep-file';
import { capturedFiles, saveDir, type CapturedDesign, type RepoFile } from './captured';
import type { MatchRecord } from './record';
import { previewPng } from '../look/raster';
import { FACTION_COLOURS, FACTION_COLOUR_NAMES } from '../palette';
import { STOP_NOW, WAKE_TEXT, parsePlan, planText, type WakePlan } from './wakes';

export interface MatchLink {
  match: Match; faction: number; recorder?: MatchRecorder;
  /** Every command sent to the game this wake-up, by any faction, in the order it was applied. Shared between factions. */
  applied?: Command[];
  /** A one-shot match: there is no later wake-up, so nothing that waits for one (direct messages) is offered. */
  oneShot?: boolean;
  /** simulate_match is offered in this match too (a dev-box faction): the same runs as a prep session, for the whole match. */
  simulate?: boolean;
  /** Whether a faction takes no direct messages (a team that switched them off). */
  deaf?: (faction: number) => boolean;
}
/** What simulate_match plays on. Map left out: a random two-faction map drawn from the game's seed, as matches are
 *  played on (practiceMapFor). Rules left out: the standard rules. */
export interface Practice {
  map?: MapFile; rules?: Partial<Rules>;
  /** Other agents' setups that simulate_match can play against by name (a revision session: src/harness/revise.ts).
   *  The agent never sees what is in them, only how a game against them went. */
  rivals?: { name: string; side: (map: MapFile, site: number) => Omit<SimSide, 'name'> }[];
  /** In a debrief: the bases this faction's side destroyed, with the base program each ran as it fell, which
   *  read_fallen_base shows and writes into its repository. */
  fallen?: { name: string; tick: number; program: CapturedDesign }[];
  /** In a debrief: the finished match as this faction may see it (src/harness/record.ts), which match_record,
   *  unit_history and match_events answer from. */
  record?: MatchRecord;
  /** A dev box's turn outside a match (setup, update, debrief): the next match starts from orewar.json at the head of
   *  its match branch (src/harness/repo.ts), not from this library, so answers about the starting setup say that. */
  repo?: boolean;
}
/** `png`: a picture to show with the text, to a model that takes images. */
/** `files`: for the agent's repository, where it has one (`orewar` writes them there). */
export interface ToolResult { text: string; isError?: boolean; png?: Uint8Array; files?: RepoFile[] }
type Args = Record<string, unknown>;
/** What the game itself adds to a call, which no agent can send: where a design's source was read from. */
/** What the game itself adds to a call. `origin`: where a design saved from a repository came from. `library`: the
 *  setup simulate_match plays as yours, in place of this session's library (a repository's, at a commit). */
export interface Trusted { origin?: DesignOrigin; library?: Library; /** set_base_program at the start of a match: the setup plays as it was left, slots or not. */ unchecked?: boolean }
interface Tool { def: ToolDef; matchOnly?: boolean; prepOnly?: boolean; /** Offered only in a debrief after destroying a base (Practice.fallen). */ fallen?: boolean; /** Offered only in a debrief, with its match's record (Practice.record). */ record?: boolean; /** A prep tool also offered in a match whose link allows simulations. */ simulation?: boolean; /** Room for its answer, where that is not HARNESS.toolResultChars. */ maxChars?: number; run: (a: Args, t?: Trusted) => Promise<ToolResult> | ToolResult }

/**
 * One practice match (simulate_match) for the setup in `lib`, as `a` asks: the game's tool runs it, and so does
 * `orewar simulate_match` in a dev box, on the box's own CPU (src/devbox/orewar.ts). Answers what it was played
 * against and the report, or what is wrong with the request.
 */
export async function playPractice(a: Args, lib: Library, practice: Practice, examples: () => Promise<Library>, keep = false): Promise<{ against: string; text: string; report: SimReport } | { error: string }> {
  const fail = (error: string) => ({ error });
  for (const k of ['ticks', 'seed', 'site', 'updates_every']) if (a[k] !== undefined && (!Number.isInteger(a[k]) || (a[k] as number) < 0)) return fail(`${k} must be a whole number, 0 or more`);
  const names = (v: unknown, what: string): string[] | string => (v === undefined ? [] : Array.isArray(v) && v.length <= RULES.blueprintMax && v.every((n) => typeof n === 'string') ? v as string[] : `${what} must be a list of at most ${RULES.blueprintMax} design names`);
  const mine = a.blueprints === undefined ? lib.blueprints : names(a.blueprints, 'blueprints');
  if (typeof mine === 'string') return fail(mine);
  if (a.base !== undefined && typeof a.base !== 'string') return fail('base must be the name of a saved base design');
  const opening: SimSide['opening'] = [];
  if (a.opening !== undefined) {
    if (!Array.isArray(a.opening) || a.opening.length > HARNESS.buildCountMax) return fail(`opening must be a list of at most ${HARNESS.buildCountMax} builds`);
    for (const o of a.opening as Args[]) {
      if (!o || typeof o.design !== 'string') return fail('opening: every build needs a design');
      const count = o.count === undefined ? 1 : o.count;
      if (!Number.isInteger(count) || (count as number) < 1 || (count as number) > HARNESS.buildCountMax) return fail(`opening: count must be 1..${HARNESS.buildCountMax}`);
      const message = bytesArg(o, 'message');
      if (typeof message === 'string') return fail(`opening: ${message}`);
      opening.push({ design: o.design, count: count as number, ...(message ? { message } : {}) });
    }
  }
  const slotted = slotProblem(lib.designs.get((a.base as string | undefined) ?? lib.baseProgram ?? ''), mine);
  if (slotted) return fail(`not played: your setup's base program does not fit its blueprints: ${slotted}`);
  const me: SimSide = { name: 'you', designs: lib.designs, base: (a.base as string | undefined) ?? lib.baseProgram, blueprints: mine, opening };
  const map = practice.map ?? practiceMapFor((a.seed as number | undefined) ?? 1);
  const site = (a.site as number | undefined) ?? 0;
  let them: SimSide;
  if (a.opponent_base !== undefined || a.opponent_blueprints !== undefined) {
    if (typeof a.opponent_base !== 'string') return fail('opponent_base must be the name of a saved base design (opponent_blueprints goes with it)');
    const theirs = names(a.opponent_blueprints, 'opponent_blueprints');
    if (typeof theirs === 'string') return fail(theirs);
    them = { name: `your "${a.opponent_base}"`, designs: lib.designs, base: a.opponent_base, blueprints: theirs };
  } else if (a.opponent === 'mirror') them = { ...me, name: 'mirror' };
  else if (a.opponent === undefined || a.opponent === 'examples') {
    const ex = await examples();
    them = { name: 'examples', ...exampleSide(ex.designs, ex.blueprints, map, 1 - site) };
  } else if (a.opponent === 'rush') {
    const ex = await examples();
    them = { name: 'rush example', designs: ex.designs, base: 'rusher', blueprints: ['miner', 'fighter'] };
  } else {
    const rival = practice.rivals?.find((r) => r.name === a.opponent);
    // The fixed opponents are named in the order the tool lists them, "mirror" last.
    if (!rival) return fail(`opponent must be ${['examples', 'rush', ...(practice.rivals ?? []).map((r) => r.name)].map((n) => `"${n}"`).join(', ')} or "mirror"`);
    them = { name: rival.name, ...rival.side(map, 1 - site) };
  }
  const r = simulateMatch([me, them], { map, rules: practice.rules, seed: a.seed as number | undefined, ticks: a.ticks as number | undefined, site, keep });
  if ('error' in r) return fail(`not played. ${r.error}`);
  return { against: `against ${them.name}, seed ${a.seed ?? 1}, starting at site ${site}`, text: describeSimulation(r, { every: a.updates_every as number | undefined }), report: r };
}

const err = (text: string): ToolResult => ({ text, isError: true });
/** An answer of the match record: its errors start "error: ". */
const answer = (text: string): ToolResult => (text.startsWith('error: ') ? err(text.slice('error: '.length)) : { text });
/** Tools with no use when no agent is ever woken again. */
const ONE_SHOT_HIDES = new Set(['send_dm', 'concede']);
const NO_NEED = 'no need to call set_base_program again';
/** Where a dev box's next match takes its starting setup from (Practice.repo). DeepSeek and Muse took the library's
 *  answers for the next match's setup (trace review, 2026-12-15). */
const FROM_MANIFEST = 'a match starts from the "base" and "blueprints" that orewar.json names at the head of your match branch';
const NOT_DOCKED = 'that is not one of your bots docked at your base';
/** A bot design's power, in a sentence or two: what its drive leaves of its plant, and what that means for its gun. */
export function powerLine(s: Stats, R: Rules = RULES): string {
  if (!s.plant) return '';
  const p = powerBudget(s, R), prog = Math.round(s.steps / R.stepsPerWt);
  const move = !p.drive ? '' : p.spare >= 0 ? ` At full speed its drive takes ${p.drive} W of that, leaving ${p.spare} W.` : ` At full speed its drive takes ${p.drive} W, more than the plant makes: the battery pays the difference until it is empty, and then the bot slows.`;
  const gun = !s.weaponEnergy ? '' : ` A full battery holds ${p.batteryShots} shot(s); after that it fires once every ${p.shotEvery} ticks${!s.moveEvery ? '' : ` standing still, ${p.shotEveryMoving ? `once every ${p.shotEveryMoving} while moving at full speed` : 'and not at all while moving at full speed'}`}.`;
  return `Power: plant ${s.plant} W.${move}${gun} Its program takes up to ${prog} W more if it uses every step. `;
}

const ok = (text: string, png?: Uint8Array): ToolResult => ({ text, ...(png ? { png } : {}) });
const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false });
const STR = { type: 'string' }, INT = { type: 'integer' };
/** A look: read forgivingly, so the schema asks only for its outline. */
const LOOK_ARG = { type: ['object', 'null'], description: 'a look: { colour: [rows], height: [rows], turret?: { colour, height, pivot_row, mount_row } }' };
const BYTES = { type: 'array', items: { type: 'integer', minimum: 0, maximum: 255 } };
/** An optional byte-array argument, by name: undefined if left out, an error message if malformed. */
function bytesArg(a: Args, name: string): number[] | undefined | string {
  const v = a[name];
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || v.length > RULES.touchBytes || v.some((b) => !Number.isInteger(b) || b < 0 || b > 255)) return `${name} must be an array of at most ${RULES.touchBytes} bytes (integers 0..255)`;
  return v as number[];
}
const MESSAGE = `message: optional bytes (0..255, at most ${RULES.touchBytes}) your base touch-sends the bot, in its touch inbox (touchCount() and the rest, from your base's id) on the first tick its program runs and on that tick only`;

/** A program's module-level variables as lines of text. */
function variables(globals: [string, string][]): string {
  const shown = globals.slice(0, 60).map(([name, value]) => `${name} = ${value}`);
  if (globals.length > shown.length) shown.push(`… and ${globals.length - shown.length} more`);
  return `--- variables (module level) ---\n${shown.join('\n') || 'none'}`;
}

/** As much of a source as fits, from a line on, ending at a line end; says how to ask for the rest. */
function page(source: string, fromLine: unknown, room: number): string | ToolResult {
  const lines = source.split('\n');
  const from = fromLine === undefined ? 1 : fromLine;
  if (!Number.isInteger(from) || (from as number) < 1) return err('from_line must be a whole number, 1 or more');
  const start = from as number;
  if (start > lines.length) return err(`the source has only ${lines.length} lines`);
  room = Math.max(400, room);
  let end = start - 1, used = 0; // lines start..end are shown
  while (end < lines.length && (end < start || used + lines[end].length + 1 <= room)) { used += lines[end].length + 1; end++; }
  let text = lines.slice(start - 1, end).join('\n');
  if (text.length > room) text = text.slice(0, room) + ` … (line ${start} is too long to show in full)`;
  if (start === 1 && end === lines.length) return text;
  return `${text}\n… lines ${start}-${end} of ${lines.length}.` + (end < lines.length ? ` For more, call again with from_line = ${end + 1}.` : ' That is the end.');
}

/** The answer to a call of a tool there is not, listing those there are. A bot flashes, a faction cannot: models
 *  called "flash" (2026-12-15). */
export function unknownTool(name: string, tools: string[]): string {
  const flash = /flash/.test(name) && !tools.includes(name) ? ' Flashing is done by a bot\'s program (flash()), not by a command.' : '';
  return `unknown tool "${name}".${flash} Tools: ${tools.join(', ')}`;
}

type ArgProp = { type?: string | string[]; items?: { type?: string }; maxItems?: number };
interface ArgSchema { properties?: Record<string, ArgProp>; required?: string[] }

/** An argument that takes a list of names (a design's blueprint slots, set_base_program's blueprints). */
const isNameList = (p: ArgProp | undefined): boolean => p?.type === 'array' && p.items?.type === 'string';

/**
 * Why a call's arguments do not fit its tool, or null if they do: not an object, an argument it does not take, a
 * required one left out, or a list of names that is not a list. Unknown arguments are named first: a misspelt one is
 * usually why a required one is missing. Every answer names the arguments the tool takes, as `orewar` takes them with
 * `flag` '--' (the dev box's door) or as JSON names with ''. Models wasted about 60 calls on bare "missing argument"
 * answers in the bracket of 2026-12-15, guessing at names.
 */
export function argProblem(def: ToolDef, input: unknown, flag = ''): string | null {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return 'arguments must be a JSON object';
  const s = def.schema as ArgSchema, props = s.properties ?? {}, required = new Set(s.required ?? []);
  const list = flag ? (k: string) => `${flag}${k} a,b,c` : (k: string) => `${k} ["a","b","c"]`;
  const names = Object.keys(props).map((k) => (isNameList(props[k]) ? list(k) : `${flag}${k}`) + (required.has(k) ? ' (required)' : ''));
  const takes = `${def.name} takes ${names.join(', ') || 'no arguments'}`;
  const a = input as Args;
  for (const k of Object.keys(a)) if (!(k in props)) return `unknown argument "${k}". ${takes}`;
  for (const k of required) if (a[k] === undefined) return `missing argument "${k}". ${takes}`;
  // A list of names given as anything else (most often one string, "a,b"): the format is the help it needs.
  for (const [k, v] of Object.entries(a)) if (isNameList(props[k]) && !Array.isArray(v)) return `${k} must be a list of ${props[k].maxItems ? `at most ${props[k].maxItems} ` : ''}names: ${list(k)}`;
  return null;
}

/** The most edits one edit_design call takes. */
const MAX_EDITS = 20;

/** A source with a list of exact replacements made in order: the result and how many places changed, or why an edit does not apply. */
export function applyEdits(source: string, edits: unknown[], name: string): { source: string; count: number } | string {
  let count = 0;
  for (let i = 0; i < edits.length; i++) {
    const e = edits[i] as { old_string?: unknown; new_string?: unknown; replace_all?: unknown } | null, at = `edit ${i + 1}: `;
    if (!e || typeof e !== 'object' || typeof e.old_string !== 'string' || !e.old_string) return `${at}old_string must be a non-empty string`;
    if (typeof e.new_string !== 'string') return `${at}new_string must be a string (empty to delete the text)`;
    if (e.old_string === e.new_string) return `${at}old_string and new_string are the same`;
    const parts = source.split(e.old_string), found = parts.length - 1;
    if (!found) return `${at}old_string was not found in "${name}". It must match the saved source exactly, spaces and line breaks included; get_design shows the source.`;
    if (found > 1 && e.replace_all !== true) {
      let line = 1;
      const lines = parts.slice(0, -1).map((p) => { line += p.split('\n').length - 1; const l = line; line += (e.old_string as string).split('\n').length - 1; return l; });
      return `${at}old_string is found ${found} times in "${name}" (lines ${lines.slice(0, 8).join(', ')}${lines.length > 8 ? ', …' : ''}). Give more of the text around the one you mean, or set replace_all to change every one.`;
    }
    source = parts.join(e.new_string);
    count += found;
  }
  return { source, count };
}

/** A design as GameStatus gives it in play: its name, which version (programLabel's "@commit" or "v2"; "" while it has
 *  had only one), and whether a newer version has been saved since. */
export interface HeldDesign { design: string; version: string; older: boolean }
/** What ToolExecutor.status() answers. `match` false: a turn outside a match (setup, update, debrief), with no play. */
export interface GameStatus {
  match: boolean; tick?: number;
  saved: { name: string; kind: 'bot' | 'base'; origin?: DesignOrigin }[];
  base?: HeldDesign | null; blueprints: HeldDesign[]; field: (HeldDesign & { count: number })[];
}

/** A delivered wreck an agent read with read_capture: its memory, variables and program (where keys hide). */
export interface WreckStudy { id: number; from: number; design: string }

export class ToolExecutor {
  ended = false;
  /** When this faction wants its next wake-up, as end_turn last set it (a match sets it from its schedule at each wake-up). */
  wakePlan: WakePlan = { every: RULES.wakeInterval };
  /** Commands accepted during the current wake-up, in order. */
  commands: Command[] = [];
  /** `parting`: words sent with a concession. */
  dms: { to: number; text: string; parting?: true }[] = [];
  /** Delivered wrecks the agent read during the current wake-up, once each, in the order first read. */
  studied: WreckStudy[] = [];
  log: { name: string; input: unknown; result: string; isError?: boolean }[] = [];
  private registered = new Map<string, { id: number; design: SavedDesign }>();
  /** Every version of each design given to the match, by name: their ids, oldest first, and the commit each was read from. */
  private versions = new Map<string, number[]>();
  private commitOf = new Map<number, string>();
  /** How other factions' bots were built, as learned from wrecks studied with read_capture, by the design they were
   *  built as. Kept for the whole match. */
  readonly studiedParts = new Map<number, string>();
  private tools: Tool[];

  /** simulate_match runs so far this session. */
  private simulations = 0;
  private examples?: Promise<Library>;

  constructor(readonly lib: Library, private link?: MatchLink, private practice: Practice = {}) { this.tools = this.build(); }
  /** The rules practice matches are played by, which a dev box plays its own by (`orewar simulate_match`). */
  get practiceRules(): Partial<Rules> | undefined { return this.practice.rules; }

  /** The message and firmware arguments of queue_build and reflash, checked and turned into command fields. */
  private extras(a: Args): { cmd: { message?: number[]; firmware?: number }; said: string } | ToolResult {
    const message = bytesArg(a, 'message');
    if (typeof message === 'string') return err(message);
    const d = a.firmware === undefined ? undefined : this.design(a.firmware, 'bot');
    if (typeof d === 'string') return err(d);
    return {
      cmd: { ...(message ? { message } : {}), ...(d ? { firmware: this.idOf(d) } : {}) },
      said: (message ? `, with a message of ${message.length} bytes for the first tick it runs` : '') + (d ? `, carrying "${d.name}" as firmware` : ''),
    };
  }

  /** Tool definitions, in a fixed order. Prep has no match, so it gets no match tools. */
  defs(): ToolDef[] { return this.tools.filter((t) => (this.link ? this.inMatch(t) : !t.matchOnly) && (!t.fallen || !!this.practice.fallen?.length) && (!t.record || !!this.practice.record) && !(this.link?.oneShot && ONE_SHOT_HIDES.has(t.def.name))).map((t) => t.def); }

  /** Whether a tool is offered in the match this executor plays. */
  private inMatch(t: Tool): boolean { return !t.prepOnly || (!!t.simulation && !!this.link?.simulate); }

  beginWake(): void { this.ended = false; this.commands = []; this.dms = []; this.studied = []; this.log = []; }

  async call(name: string, input: unknown, trusted?: Trusted): Promise<ToolResult> {
    const r = await this.dispatch(name, input, trusted);
    const room = this.tools.find((t) => t.def.name === name)?.maxChars ?? HARNESS.toolResultChars;
    if (r.text.length > room) r.text = r.text.slice(0, room) + '\n… (cut off)';
    this.log.push({ name, input, result: r.text, ...(r.isError ? { isError: true } : {}) });
    return r;
  }

  private async dispatch(name: string, input: unknown, trusted?: Trusted): Promise<ToolResult> {
    const tool = this.tools.find((t) => t.def.name === name);
    if (!tool) return err(unknownTool(name, this.defs().map((d) => d.name)));
    if (tool.matchOnly && !this.link) return err(`"${name}" is not available during prep: there is no match yet`);
    if (tool.fallen && !this.practice.fallen?.length) return err(`"${name}" is only available in a debrief after your side destroyed an enemy base`);
    if (tool.record && !this.practice.record) return err(`"${name}" is only available in a debrief, once the match is over`);
    if (this.link && !this.inMatch(tool)) return err(`"${name}" is only available during prep`);
    if (this.link?.oneShot && ONE_SHOT_HIDES.has(name)) return err(`"${name}" is not available in a one-shot match: nobody is woken again to receive it`);
    const bad = argProblem(tool.def, input);
    if (bad) return err(bad);
    try { return await tool.run(input as Args, trusted); } catch (e) { return err(`tool failed: ${(e as Error).message}`); }
  }

  // ---------- helpers ----------

  private design(name: unknown, kind: 'bot' | 'base'): SavedDesign | string {
    if (typeof name !== 'string') return 'design must be the name of a saved design';
    const d = this.lib.designs.get(name);
    if (!d) return `no design named "${name}" in your library. Saved: ${[...this.lib.designs.keys()].join(', ') || 'none'}`;
    if (d.kind !== kind) return `"${name}" is a ${d.kind} design; this needs a ${kind} design`;
    return d;
  }

  /** The match's id for the current version of a library design, registering it on first use. */
  private idOf(d: SavedDesign): number {
    const { match, faction, recorder } = this.link!;
    const have = this.registered.get(d.name);
    if (have && have.design === d) return have.id; // a re-saved design is a new object
    const id = match.registerDesign({ faction, name: d.name, kind: d.kind, parts: d.parts, source: d.source, wasm: d.wasm, ...(d.origin ? { file: d.origin.path } : {}) });
    recorder?.design(id, d.look, d.origin);
    this.registered.set(d.name, { id, design: d });
    const v = this.versions.get(d.name) ?? [];
    v.push(id); this.versions.set(d.name, v);
    if (d.origin) this.commitOf.set(id, d.origin.commit.slice(0, 7));
    return id;
  }

  /** How a report names the program a unit of this faction runs, by its design id: the design's name, which version
   *  it is when there has been more than one (its commit, for a design from a repository), and whether a newer
   *  version of it has been saved since. */
  programLabel(id: number): string {
    const v = this.versionOf(id);
    return v ? `${v.design}${v.which}${v.older ? ' (older than saved)' : ''}` : '?';
  }

  /** A design id's name, which version it is (as programLabel says it), and whether a newer one has been saved since.
   *  Another side's design (a flashed bot) is its name alone. Undefined outside a match or for no design. */
  private versionOf(id: number): { design: string; which: string; older: boolean } | undefined {
    const d = this.link?.match.designs[id];
    if (!d) return undefined;
    const all = this.versions.get(d.name);
    if (!all || d.faction !== this.link!.faction) return { design: d.name, which: '', older: false };
    const commit = this.commitOf.get(id), latest = this.registered.get(d.name), saved = this.lib.designs.get(d.name);
    const older = latest?.id !== id || (saved !== undefined && saved !== latest.design);
    return { design: d.name, which: commit ? `@${commit}` : all.length > 1 || older ? ` v${all.indexOf(id) + 1}` : '', older };
  }

  /**
   * What is saved and what is in play, for `orewar status` and its end_turn check (GET /status on the door): the
   * saved designs with the commit each was read from, and in a match the base program and blueprints the base holds
   * and the bots on the field, by the version each runs. Read only.
   */
  status(): GameStatus {
    const saved = [...this.lib.designs.values()].map((d) => ({ name: d.name, kind: d.kind, ...(d.origin ? { origin: { ...d.origin } } : {}) }));
    if (!this.link) return { match: false, saved, blueprints: [], field: [] };
    const { match, faction } = this.link;
    const held = (id: number) => { const v = this.versionOf(id); return v ? { design: v.design, version: v.which.trim(), older: v.older } : undefined; };
    const fs = match.state.factions[faction];
    const base = match.state.units.find((u) => u.id === fs.baseId && u.hp > 0);
    const field = new Map<string, { design: string; version: string; older: boolean; count: number }>();
    for (const u of match.state.units) {
      if (u.faction !== faction || u.kind !== 'bot' || u.hp <= 0) continue;
      const v = held(u.programDesign);
      if (!v) continue;
      const key = `${v.design}\0${v.version}`;
      const have = field.get(key);
      if (have) have.count++; else field.set(key, { ...v, count: 1 });
    }
    return {
      match: true, tick: match.state.tick, saved,
      base: base && base.programDesign >= 0 ? held(base.programDesign) ?? null : null,
      blueprints: fs.blueprints.map((id) => held(id)).filter((v) => v !== undefined),
      field: [...field.values()],
    };
  }

  private send(c: Command): ToolResult | null {
    // Recorded even if refused: a refused command can still have run a program's start-up code.
    this.link!.applied?.push(c);
    const r = this.link!.match.apply([c])[0];
    if (!r.ok) return err(r.error ?? 'the game refused that');
    this.commands.push(c);
    return null;
  }

  private dump(mem: Uint8Array, a: Args): ToolResult {
    const offset = a.offset === undefined ? 0 : a.offset, length = a.length === undefined ? 256 : a.length;
    if (!Number.isInteger(offset) || !Number.isInteger(length) || (offset as number) < 0 || (length as number) < 1) return err('offset and length must be whole numbers, length at least 1');
    const from = Math.min(offset as number, mem.length), to = Math.min(from + Math.min(length as number, HARNESS.memReadBytes), mem.length);
    const lines: string[] = [];
    for (let i = from; i < to; i += 32)
      lines.push(i.toString(16).padStart(4, '0') + ': ' + [...mem.subarray(i, Math.min(i + 32, to))].map((b) => b.toString(16).padStart(2, '0')).join(''));
    return ok(`bytes ${from}..${to - 1} of ${mem.length} (hex, 32 per line, little-endian words)\n${lines.join('\n')}`);
  }

  /** What is said, and shown, about a look just set: the repairs made, and a picture of the result. */
  private looked(warnings: string[], kind: 'bot' | 'base', design?: string): { text: string; png?: Uint8Array } {
    const said = warnings.length ? ` It was repaired where it did not fit the format:\n${warnings.map((w) => `- ${w}`).join('\n')}` : '';
    if (!HARNESS.look.preview) return { text: said };
    const team = this.link ? this.link.faction : 1; // prep: no team colour yet, so a stand-in
    const png = previewPng(kind === 'base' ? this.lib.baseLookOrDefault() : this.lib.lookOf(design!), this.lib.livery, FACTION_COLOURS[team % FACTION_COLOURS.length], kind);
    return { text: `${said}\nPicture (if you can see images): a close-up, then at map size facing two ways. Team colour shown: ${FACTION_COLOUR_NAMES[team % FACTION_COLOUR_NAMES.length]}${this.link ? '' : ', a stand-in until a match assigns yours'}.`, png };
  }

  /** What is said of a base program just saved or changed, if the base has it: in prep nothing more is needed, in a match it has to be installed again. */
  private installed(d: SavedDesign): string {
    if (this.lib.baseProgram !== d.name) return '';
    return this.link ? ' Your base still runs the old version: call set_base_program again to run this one.'
      : this.practice.repo ? ` It is your base program in orewar.json as this turn began; ${FROM_MANIFEST}.` : ` It is your base's starting program, which is held by name: ${NO_NEED}.`;
  }

  /** Design checks (src/harness/lint.ts) as a paragraph to add to a reply, or ''. */
  private checks(d: SavedDesign): string {
    const w = d.parts ? botChecks(d.parts, d.source) : baseChecks(d.source);
    return w.length ? `\nCheck "${d.name}":\n${w.map((x) => `- ${x}`).join('\n')}` : '';
  }

  /** What is said of a bot design just saved or changed: its name, cost and figures, and who still has the old version. */
  private summary(d: SavedDesign, kept = 'Bots already built keep the old version until reflashed.'): string {
    const s = designStats(d.parts!);
    const stale = !this.lib.blueprints.includes(d.name) ? '' : this.link ? ' Your base still holds the old version as a blueprint: call set_base_program again to give it this one.'
      : this.practice.repo ? ` "${d.name}" was one of your blueprints in orewar.json as this turn began; ${FROM_MANIFEST}.`
      : ` "${d.name}" is one of your starting blueprints, which are held by name: ${NO_NEED}.`;
    return `"${d.name}": cost ${d.cost} ore${d.parts && designCrystal(d.parts) ? ` and ${designCrystal(d.parts)} crystal` : ''}, ${s.hp} hp, plant ${s.plant} W, battery ${s.battery} Wt, cargo ${s.cargo}, moves every ${s.moveEvery} tick(s), sight ${s.sight}, ${s.txRange ? 'radio' : 'no radio (antenna 0)'}, ${s.steps} steps per tick` +
      (s.weaponRange ? `, weapon range ${s.weaponRange} damage ${s.weaponDamage}` : '') + `. ${powerLine(s)}${kept}` + stale;
  }

  /**
   * A save_design answer of more than one line, ending with what was saved in one line: an agent reading only its last
   * lines (`| tail`) saw the look's picture lines, not the result (MiMo, 2026-12-15).
   */
  private resultLast(text: string, d: SavedDesign, origin?: DesignOrigin): string {
    if (!text.includes('\n')) return text;
    const saved = `saved ${d.parts ? '' : 'base program '}"${d.name}"${origin ? ` at ${origin.commit.slice(0, 7)}` : ''}`;
    if (!this.link) return `${text}\n${saved}.`;
    if (!d.parts) return `${text}\n${saved}: ${this.lib.baseProgram === d.name ? 'your base runs the old version until set_base_program' : 'install it with set_base_program'}.`;
    const held = this.lib.blueprints.includes(d.name) ? '; your base\'s blueprint keeps the old one until set_base_program' : '';
    return `${text}\n${saved}: builds queued from now on use it; bots already built or queued keep their version${held}.`;
  }

  // ---------- the tools ----------

  private build(): Tool[] {
    const partLevels = Object.fromEntries(PART_NAMES.map((n) => [n, { type: 'integer', minimum: PARTS[n].min, maximum: PARTS[n].cost.length - 1 }]));
    const parts = obj(partLevels, [...PART_NAMES]);
    const dumpArgs = { offset: INT, length: INT };
    return [
      {
        def: { name: 'save_design', description: 'Compile and save a design in your library under a name (replacing any design of that name). A bot design needs parts; a base program has none. Returns compile errors, or the ore cost. look: optional, how a bot design is drawn (see Looks); left out, the design keeps the look it has. slots: optional, for a base program, the bot design it expects at each blueprint slot from 0 (its program builds by number, so set_base_program refuses blueprints that put something else there); left out, it keeps the slots it has; [] for none.',
          schema: obj({ name: STR, kind: { type: 'string', enum: ['bot', 'base'] }, parts, source: { type: 'string', description: 'AssemblyScript source exporting tick(): void' }, look: LOOK_ARG, slots: { type: 'array', items: STR, maxItems: RULES.blueprintMax } }, ['name', 'kind', 'source']) },
        run: async (a, t) => {
          const r = await this.lib.save(a.name, a.kind, a.parts, a.source, a.look, t?.origin, a.slots);
          if (!r.ok) return err(`not saved.\n${r.error}`);
          const d = this.lib.designs.get(a.name as string)!;
          if (!d.parts) return ok(this.resultLast(`saved base program "${d.name}".${this.installed(d) || ' Install it with set_base_program.'}` + (r.warnings.length ? ` ${r.warnings[0]}.` : '') + this.checks(d), d, t?.origin));
          const look = a.look === undefined || a.look === null ? { text: r.warnings.length ? ` Its look was repaired: ${r.warnings.join('; ')}.` : '' } : this.looked(r.warnings, 'bot', d.name);
          return ok(this.resultLast(`saved ${this.summary(d)}` + (a.look === undefined || a.look === null ? look.text : `\nLook saved.${look.text}`) + this.checks(d), d, t?.origin), 'png' in look ? look.png : undefined);
        },
      },
      {
        def: { name: 'edit_design', description: `Change part of a saved design's source without sending the rest: each edit replaces old_string with new_string, then the result is compiled and saved under the same name, with its parts and look as they are. old_string must match the saved source exactly (spaces and line breaks included) and be found once, unless replace_all is true, which changes every place it is found. Edits are made in order and all of them or none: if one does not apply, or the result does not compile, the design stays as it was. Up to ${MAX_EDITS} edits a call.`,
          schema: obj({ name: STR, edits: { type: 'array', minItems: 1, maxItems: MAX_EDITS, items: obj({ old_string: STR, new_string: STR, replace_all: { type: 'boolean' } }, ['old_string', 'new_string']) } }, ['name', 'edits']) },
        run: async (a) => {
          const d = typeof a.name === 'string' ? this.lib.designs.get(a.name) : undefined;
          if (!d) return err(`no design named "${String(a.name)}" in your library. Saved: ${[...this.lib.designs.keys()].join(', ') || 'none'}`);
          if (!Array.isArray(a.edits) || a.edits.length < 1 || a.edits.length > MAX_EDITS) return err(`edits must be a list of 1 to ${MAX_EDITS} edits, each { old_string, new_string }`);
          const r = applyEdits(d.source, a.edits, d.name);
          if (typeof r === 'string') return err(`not edited. ${r}`);
          const s = await this.lib.save(d.name, d.kind, d.parts, r.source);
          if (!s.ok) return err(`not saved: "${d.name}" is as it was.\n${s.error}`);
          const now = this.lib.designs.get(d.name)!;
          const did = `edited "${d.name}" (${r.count} replacement${r.count === 1 ? '' : 's'}) and saved it`;
          return ok((now.parts ? `${did}: ${this.summary(now).slice(now.name.length + 4)}` : `${did}.${this.installed(now)}`) + this.checks(now));
        },
      },
      {
        def: { name: 'set_parts', description: 'Change part levels of a saved bot design, and nothing else: its program and look stay, and nothing is compiled. parts: only the parts to change, with their new levels, like { "cargo": 2 }; the rest keep the levels they have. Returns the new ore cost and figures. A bot already built keeps its parts for good: reflashing changes a program, never parts.',
          schema: obj({ design: STR, parts: obj(partLevels) }, ['design', 'parts']) },
        run: (a) => {
          const r = this.lib.setParts(a.design, a.parts);
          if (!r.ok) return err(r.error);
          const d = this.lib.designs.get(a.design as string)!;
          if (!r.changed.length) return ok(`"${d.name}" already has those parts: nothing changed.`);
          return ok(`parts of "${d.name}" changed (${r.changed.join(', ')}): cost ${d.cost} ore (was ${r.was}), ${this.summary(d, 'Bots already built keep the parts they were built with.').split(' ore, ').slice(1).join(' ore, ')}` +
            (r.warnings.length ? ` Its look was repaired: ${r.warnings.join('; ')}.` : '') + this.checks(d));
        },
      },
      {
        def: { name: 'set_look', description: 'Change how a saved bot design is drawn, and nothing else: its program and parts stay. look: the look (see Looks), or null for the default look for its parts. Bots already built keep the look they were built with.',
          schema: obj({ design: STR, look: LOOK_ARG }, ['design', 'look']) },
        run: (a) => {
          const r = this.lib.setLook(a.design, a.look);
          if (!r.ok) return err(r.error);
          if (a.look === null) return ok(`"${a.design as string}" is back to the default look.`);
          const look = this.looked(r.warnings, 'bot', a.design as string);
          return ok(`look of "${a.design as string}" saved.${look.text}`, look.png);
        },
      },
      {
        def: { name: 'set_livery', description: 'Set your faction\'s colours and the look of your base. Give any of: primary and accent (colours like "#c8372d"), base (a look, 24 rows of 12, see Looks; null for the default base). What you leave out stays as it is.',
          schema: obj({ primary: STR, accent: STR, base: LOOK_ARG }) },
        run: (a) => {
          const { warnings } = this.lib.setLivery(a);
          this.link?.recorder?.style(this.link.faction, this.lib.livery, this.lib.baseLook); // spectators see the change from this tick
          const { primary, accent } = this.lib.livery;
          const look = a.base === undefined || a.base === null ? { text: warnings.length ? ` Not everything fitted:\n${warnings.map((w) => `- ${w}`).join('\n')}` : '', png: undefined } : this.looked(warnings, 'base');
          return ok(`livery: primary ${primary}, accent ${accent}; base look: ${this.lib.baseLook ? 'your own' : 'the default'}.${look.text}`, look.png);
        },
      },
      {
        def: { name: 'list_designs', description: 'List your saved designs and tests.', schema: obj({}) },
        run: () => ok([...this.lib.designs.values()].map((d) => `${d.name} (${d.kind}${d.parts ? `, ${d.cost} ore, parts ${JSON.stringify(d.parts)}` : ''})`).join('\n') +
          `\n${this.practice.repo && !this.link ? 'base program in orewar.json as this turn began' : 'base program at match start'}: ${this.lib.baseProgram ?? 'none'}\nblueprints: ${this.lib.blueprints.map((n, i) => `${i} ${n}`).join(', ') || 'none'}\ntests: ${[...this.lib.tests.keys()].join(', ') || 'none'}` +
          (this.practice.repo && !this.link ? `\n(${FROM_MANIFEST}: edit those, commit and push to change it)` : '')),
      },
      {
        def: { name: 'get_design', description: 'Show the source and parts of a saved design, or the source of a saved test. A long source comes a page at a time: pass from_line for the next page.', schema: obj({ name: STR, from_line: INT }, ['name']) },
        run: (a) => {
          const d = this.lib.designs.get(String(a.name));
          const t = d ? undefined : this.lib.tests.get(String(a.name));
          if (!d && t === undefined) return err(`nothing saved under "${a.name}"`);
          const head = d ? `${d.kind} design "${d.name}"${d.parts ? `, parts ${JSON.stringify(d.parts)}, cost ${d.cost}` : ''}` : `test "${a.name}"`;
          const src = page(d ? d.source : t!, a.from_line, HARNESS.toolResultChars - head.length - 200);
          return typeof src === 'string' ? ok(`${head}\n\n${src}`) : src;
        },
      },
      {
        def: { name: 'run_test', description: 'Compile and run a test program (exporting run(): void) against your saved designs in a private world. Costs no ore. The test is saved under its name.',
          schema: obj({ name: STR, source: STR }, ['name', 'source']) },
        run: async (a) => {
          if (typeof a.name !== 'string' || typeof a.source !== 'string') return err('name and source must be strings');
          if (a.source.length > HARNESS.sourceChars) return err(`source is limited to ${HARNESS.sourceChars} characters`);
          const r = await runTest(a.source, [...this.lib.designs.values()]);
          if (r.error && !r.output.length && !r.failures.length) return err(`test did not run.\n${r.error}`);
          this.lib.tests.set(a.name.slice(0, 40), a.source);
          const body = [r.passed ? 'PASSED' : 'FAILED', ...r.failures.map((f) => `failed: ${f}`), ...(r.error ? [`error: ${r.error}`] : []), ...(r.output.length ? ['output:', ...r.output] : [])].join('\n');
          return r.passed ? ok(body) : err(body);
        },
      },
      {
        prepOnly: true, simulation: true,
        // The updates are fitted to recordChars; the rest of the answer is short.
        maxChars: HARNESS.simulate.recordChars + HARNESS.toolResultChars,
        def: { name: 'simulate_match', description: `Play a whole practice match with nobody awake, and read what happened: your starting setup against an opponent's on a random practice map (each seed is a different map, made the way match maps are; none is a map you will play on), from tick 0 to the end. Your setup is the base program and blueprints chosen with set_base_program, unless you name others here, plus an optional opening queue. Costs no ore and nothing in a real match. At most ${HARNESS.simulate.runs} runs per session${this.link ? ' (this whole match is one session)' : ''}. The answer is the whole match as you would have seen it had you been woken: a turn update for every wake-up report you would have been given, map included, each saying only what changed since the one before. It is long (up to about ${Math.round(HARNESS.simulate.recordChars / 1000)},000 characters). updates_every: ticks between updates, ${HARNESS.simulate.updateEvery.map((k) => k * RULES.wakeInterval).join(', ')}; left out, the shortest at which the whole match fits; ask for a longer one for a shorter answer. opponent: "examples" (default: the example foreman base program with the example bots), "rush" (the example rusher base program: two miners, then fighters sent straight at your base, and a new miner whenever no ore has come in for a while) or "mirror" (a copy of your own setup)${this.practice.rivals?.length ? `, or one of the setups yours played its series against: ${this.practice.rivals.map((r) => `"${r.name}"`).join(', ')}` : ''}; or give opponent_base and opponent_blueprints to play another setup from your library, for example the version you had before a change. ticks: length, default ${Math.min(this.practice.rules?.tickCap ?? RULES.tickCap, HARNESS.simulate.maxTicks)} (the length of your matches), at most ${HARNESS.simulate.maxTicks}; a setup that only holds up in a short match has not been tried. seed: any whole number; the same seed replays the same match, another changes what chance decides. site: 0 or 1, which of the map's two bases is yours.`,
          schema: obj({
            base: STR, blueprints: { type: 'array', items: STR, maxItems: RULES.blueprintMax },
            opening: { type: 'array', maxItems: HARNESS.buildCountMax, items: obj({ design: STR, count: { type: 'integer', minimum: 1, maximum: HARNESS.buildCountMax }, message: BYTES }, ['design']) },
            opponent: { type: 'string', enum: ['examples', 'rush', 'mirror', ...(this.practice.rivals ?? []).map((r) => r.name)] }, opponent_base: STR, opponent_blueprints: { type: 'array', items: STR, maxItems: RULES.blueprintMax },
            ticks: INT, seed: INT, site: { type: 'integer', minimum: 0, maximum: 1 }, updates_every: INT,
          }) },
        run: async (a, t) => {
          const lib = t?.library ?? this.lib;
          if (this.simulations >= HARNESS.simulate.runs) return err(`all ${HARNESS.simulate.runs} practice matches of this ${this.link ? 'match' : 'session'} are used`);
          const r = await playPractice(a, lib, this.practice, () => (this.examples ??= Library.withExamples()));
          if ('error' in r) return err(r.error);
          this.simulations++;
          const left = HARNESS.simulate.runs - this.simulations;
          return ok(`Practice match ${this.simulations} ${r.against}. ${left} run(s) left this ${this.link ? 'match' : 'session'}.\n${r.text}`);
        },
      },
      {
        def: { name: 'write_notes', description: `Replace your notes (at most ${HARNESS.notesChars} characters). Notes survive when old turns are dropped or compacted: a wake-up report shows them in full whenever your conversation may not hold them already.`, schema: obj({ text: STR }, ['text']) },
        run: (a) => {
          if (typeof a.text !== 'string') return err('text must be a string');
          this.lib.notes = a.text.slice(0, HARNESS.notesChars);
          return ok(a.text.length > HARNESS.notesChars ? `notes saved, cut to ${HARNESS.notesChars} characters` : 'notes saved');
        },
      },
      {
        def: { name: 'set_base_program', description: `Run a saved base design on your base, from the next tick. Its memory starts empty. blueprints: optional, up to ${RULES.blueprintMax} saved bot designs the base holds for its own program to build, reflash and carry as firmware, numbered from 0 in the order given (build(0, ...) is the first); left out, the base keeps the blueprints it has${this.link ? ', each at its newest saved version' : ''}. A base design saved with slots names the design it expects at each number, and blueprints that do not match are refused. In a match the base holds each design as it was saved when given: after saving a new version, call this again (blueprints can be left out). During prep this only chooses, by name, the program and blueprints your base starts each match with: a design saved again under the same name is used as it is saved last, with no need to call this again.`,
          schema: obj({ design: STR, blueprints: { type: 'array', items: STR, maxItems: RULES.blueprintMax } }, ['design']) },
        run: (a, t) => {
          const d = this.design(a.design, 'base');
          if (typeof d === 'string') return err(d);
          let prints: SavedDesign[] | undefined;
          if (a.blueprints !== undefined) {
            if (!Array.isArray(a.blueprints) || a.blueprints.length > RULES.blueprintMax) return err(`blueprints must be a list of at most ${RULES.blueprintMax} saved bot designs`);
            prints = [];
            for (const name of a.blueprints) { const b = this.design(name, 'bot'); if (typeof b === 'string') return err(`blueprints: ${b}`); prints.push(b); }
          } else if (this.link && this.lib.blueprints.length) {
            // Left out in a match: the same blueprints, each at its newest saved version. Agents saved a new version,
            // called this again as save_design told them, and believed the base built it while it kept the old one
            // (review #8, 2026-12-15). The ids go into the command, so the game itself, and old replays, are unchanged.
            prints = [];
            for (const name of this.lib.blueprints) { const b = this.design(name, 'bot'); if (typeof b === 'string') return err(`blueprints: ${b}`); prints.push(b); }
          }
          const slotted = slotProblem(d, prints ? prints.map((b) => b.name) : this.lib.blueprints);
          if (slotted && !t?.unchecked) return err(`not set: ${slotted}`);
          // Outside a match a dev box's choice here would play nowhere: say where it is made instead.
          if (this.practice.repo && !this.link) return ok(`nothing set: "${d.name}"${prints ? ` with those blueprints` : ''} would be accepted, but ${FROM_MANIFEST}. Set them there, commit and push.`);
          if (this.link) {
            const bad = this.send({ t: 'baseProgram', faction: this.link.faction, designId: this.idOf(d), ...(prints ? { blueprints: prints.map((b) => this.idOf(b)) } : {}) });
            if (bad) return bad;
          }
          this.lib.baseProgram = d.name;
          if (prints) this.lib.blueprints = prints.map((b) => b.name);
          // In a match, the versions the base holds (src/harness/tools.ts programLabel), so an old one shows.
          const held = this.link ? this.link.match.state.factions[this.link.faction].blueprints.map((id) => this.programLabel(id)) : this.lib.blueprints;
          return ok(`base program is now "${d.name}". Blueprints: ${held.length ? held.map((n, i) => `${i} ${n}`).join(', ') : 'none (its program cannot build or reflash)'}`);
        },
      },
      {
        matchOnly: true,
        def: { name: 'queue_build', description: `Add bots of a saved design to the end of your factory queue (up to ${HARNESS.buildCountMax} per call). The factory builds one bot at a time, in queue order: a build pays its whole ore and crystal when it starts (at the head of the queue, once the store holds both), not when queued, and then takes a time set by its ore cost (see the rules). Queuing more does not build faster. Bots are built as the design was saved when queued; saving it again later does not change them. ${MESSAGE}; every bot in this call gets the same message. firmware: optional, a saved bot design whose program these bots will write when they flash another bot; left out, a bot writes its own program.`,
          schema: obj({ design: STR, count: { type: 'integer', minimum: 1, maximum: HARNESS.buildCountMax }, message: BYTES, firmware: STR }, ['design']) },
        run: (a) => {
          const d = this.design(a.design, 'bot');
          if (typeof d === 'string') return err(d);
          const count = a.count === undefined ? 1 : a.count;
          if (!Number.isInteger(count) || (count as number) < 1 || (count as number) > HARNESS.buildCountMax) return err(`count must be 1..${HARNESS.buildCountMax}`);
          const x = this.extras(a);
          if ('text' in x) return x;
          const id = this.idOf(d);
          for (let i = 0; i < (count as number); i++) { const bad = this.send({ t: 'build', faction: this.link!.faction, designId: id, ...x.cmd }); if (bad) return bad; }
          const f = this.link!.match.state.factions[this.link!.faction];
          return ok(`queued ${count} × "${d.name}"${x.said} (${d.cost} ore${d.parts && designCrystal(d.parts) ? ` and ${designCrystal(d.parts)} crystal` : ''} each). Queue length is now ${f.queue.length}.`);
        },
      },
      {
        matchOnly: true,
        def: { name: 'cancel_build', description: 'Remove the build at a position in your queue (0 is the one under way). Ore already taken is returned.', schema: obj({ index: INT }, ['index']) },
        run: (a) => {
          if (!Number.isInteger(a.index)) return err('index must be a whole number');
          return this.send({ t: 'cancel', faction: this.link!.faction, index: a.index as number }) ?? ok('cancelled');
        },
      },
      {
        matchOnly: true,
        def: { name: 'reflash', description: `Load a saved bot design's program into one of your bots that is next to your base. Its parts stay; its memory is wiped; it is idle for ${RULES.reflashTicks} ticks. ${MESSAGE}. Reflashing a bot with the design it already runs and a new message restarts it with new instructions. firmware: optional, a saved bot design whose program the bot will write when it flashes another; left out, the bot writes the program it now runs.`, schema: obj({ unit: INT, design: STR, message: BYTES, firmware: STR }, ['unit', 'design']) },
        run: (a) => {
          if (!Number.isInteger(a.unit)) return err('unit must be a unit id');
          const d = this.design(a.design, 'bot');
          if (typeof d === 'string') return err(d);
          const u = this.dockedBot(a.unit);
          if (!u) return err(NOT_DOCKED);
          const x = this.extras(a);
          if ('text' in x) return x;
          return this.send({ t: 'reflash', faction: this.link!.faction, unitId: u.id, designId: this.idOf(d), ...x.cmd }) ?? ok(`unit ${u.id} now runs "${d.name}"${x.said}`);
        },
      },
      {
        matchOnly: true,
        def: { name: 'touch_send', description: `Have your base send a touch packet to one of your bots that is next to your base. data: bytes 0..255, at most ${RULES.touchBytes}. The bot's program finds it in its touch inbox the next time it runs: on tick T, the next tick played, where T is the tick of this wake-up; or, for a bot waiting out a reflash, on the first tick its new program runs, with your base's id and your faction as the sender, and can read it on that tick only. The bot's program and memory are untouched: this gives new orders to a program written to take them. It is in addition to anything your base program sends, and each call is its own packet.`, schema: obj({ unit: INT, data: BYTES }, ['unit', 'data']) },
        run: (a) => {
          if (!Number.isInteger(a.unit)) return err('unit must be a unit id');
          const u = this.dockedBot(a.unit);
          if (!u) return err(NOT_DOCKED);
          const data = bytesArg(a, 'data');
          if (typeof data === 'string') return err(data);
          return this.send({ t: 'touch', faction: this.link!.faction, unitId: u.id, message: data! }) ?? ok(`your base will hand unit ${u.id} these ${data!.length} bytes the next time its program runs: ${this.touchWhen(u)}`);
        },
      },
      {
        matchOnly: true,
        def: { name: 'scrap', description: `Break up one of your bots that is next to your base. The base gets ${RULES.scrapPct}% of the bot's build cost back in ore, plus its cargo. The bot is gone for good and leaves no wreck.`, schema: obj({ unit: INT }, ['unit']) },
        run: (a) => {
          if (!Number.isInteger(a.unit)) return err('unit must be a unit id');
          const { match, faction } = this.link!;
          const u = this.dockedBot(a.unit), base = match.unit(match.state.factions[faction].baseId);
          if (!u || !base) return err(NOT_DOCKED);
          const ore = base.ore, crystal = base.crystal;
          return this.send({ t: 'scrap', faction, unitId: u.id }) ?? ok(`unit ${u.id} scrapped: ${base.ore - ore} ore and ${base.crystal - crystal} crystal back to the base`);
        },
      },
      {
        matchOnly: true,
        def: { name: 'radio_log', description: `Words your base heard, newest last (at most ${HARNESS.radioLogLines} lines). Columns: tick, channel, word (hex), bearing 0..15 clockwise from north (-1: several words sent together, XORed). The base hears every channel; it does not know who sent a word. No unit hears its own transmissions: radio_log never shows what your base sent.`,
          schema: obj({ since: INT, channel: INT, limit: INT }) },
        run: (a) => {
          for (const k of ['since', 'channel', 'limit']) if (a[k] !== undefined && !Number.isInteger(a[k])) return err(`${k} must be a whole number`);
          const f = this.link!.match.state.factions[this.link!.faction];
          const rows = f.heard.filter((h) => (a.since === undefined || h.tick >= (a.since as number)) && (a.channel === undefined || h.ch === a.channel));
          const limit = Math.max(1, Math.min((a.limit as number) ?? HARNESS.radioLogLines, HARNESS.radioLogLines));
          const shown = rows.slice(-limit);
          return ok(`${rows.length} word(s) match; showing ${shown.length}\ntick ch word bearing\n` +
            shown.map((h) => `${h.tick} ${h.ch} 0x${(h.word >>> 0).toString(16).padStart(8, '0')} ${h.bearing}`).join('\n'));
        },
      },
      {
        matchOnly: true,
        def: { name: 'read_map', description: `The map as your faction knows it: ${MAP_KEY}. With no arguments, everything known so far; x, y, width and height choose a part. A large map comes in parts, and the answer says where the next begins. It shows terrain and other factions' units (in sight, or where last seen); your own units and deposits are in the report.`,
          schema: obj({ x: INT, y: INT, width: INT, height: INT }) },
        run: (a) => {
          for (const k of ['x', 'y', 'width', 'height']) if (a[k] !== undefined && !Number.isInteger(a[k])) return err(`${k} must be a whole number`);
          const { match, faction } = this.link!;
          const W = match.map.width, H = match.map.height, box = knownBox(match, faction);
          if (!box) return ok('Nothing of the map is known yet.');
          const x0 = (a.x as number) ?? box.x0, y0 = (a.y as number) ?? box.y0;
          if (x0 < 0 || y0 < 0 || x0 >= W || y0 >= H) return err(`(${x0},${y0}) is outside the map, which is ${W} by ${H}`);
          const x1 = Math.min(W - 1, a.width === undefined ? Math.max(box.x1, x0) : x0 + Math.max(1, a.width as number) - 1);
          const y1 = Math.min(H - 1, a.height === undefined ? Math.max(box.y1, y0) : y0 + Math.max(1, a.height as number) - 1);
          const fits = Math.max(1, Math.floor((HARNESS.toolResultChars - 400) / (x1 - x0 + 6)));
          const last = Math.min(y1, y0 + fits - 1);
          const more = last < y1 ? ` Rows ${last + 1}..${y1} did not fit: call read_map again with y: ${last + 1}.` : '';
          return ok(`${box.cells} of ${W * H} cells known. Showing x ${x0}..${x1} left to right, y ${y0}..${last} on the left; ${MAP_KEY}.${more}\n` +
            knownRows(match, faction, x0, y0, x1, last, true).join('\n'));
        },
      },
      {
        matchOnly: true,
        def: { name: 'read_memory', description: `Read the 64 KB memory of your base program, or of one of your bots that is next to your base. At most ${HARNESS.memReadBytes} bytes per call.`, schema: obj({ unit: INT, ...dumpArgs }, ['unit']) },
        run: (a) => {
          const { match, faction } = this.link!;
          const u = Number.isInteger(a.unit) ? match.unit(a.unit as number) : undefined;
          if (!u || u.faction !== faction) return err('that is not a unit of yours that the base can reach');
          if (u.kind === 'bot' && !this.docked(u.id)) return err('that is not a unit of yours that the base can reach');
          const mem = match.memoryOf(u.id);
          if (!mem) return err('that unit runs no program');
          const dump = this.dump(mem, a);
          const foreign = u.programDesign !== u.believed ? 'This is not the program your base gave it: another of your bots flashed it in the field.\n' : '';
          return dump.isError ? dump : ok(`${foreign}${variables(match.globalsOf(u.id))}\n--- memory ---\n${dump.text}`);
        },
      },
      {
        matchOnly: true,
        def: { name: 'read_capture', description: `Study a wreck delivered to your base: its parts, its program's variables and memory at the moment it died or was taken in, and the program source it ran. At most ${HARNESS.memReadBytes} bytes of memory per call. A long source comes a page at a time: pass from_line for the next page. If it carried different firmware to write to other bots, firmware: true shows that program's source instead. In a dev box, \`orewar read_capture\` also writes the program (and any firmware it carried) into your repository as designs, laid out as your own are (an orewar.json listing them, a source file each), by default under captured/<its faction>/; save_to names another folder. They are not committed, and nothing there plays unless you copy it into your own orewar.json.`, schema: obj({ id: INT, ...dumpArgs, from_line: INT, firmware: { type: 'boolean' }, save_to: { type: 'string', description: 'folder in your repository for the files (default captured/<faction>)' } }, ['id']) },
        run: (a) => {
          const { match, faction } = this.link!;
          const c = match.state.factions[faction].captures.find((x) => x.id === a.id);
          if (!c) return err(`no delivered wreck with id ${a.id}. Delivered: ${match.state.factions[faction].captures.map((x) => x.id).join(', ') || 'none'}`);
          const d = match.designs[c.designId], built = match.designs[c.partsDesign] ?? d, fwd = match.designs[c.firmware];
          const mem = this.dump(c.memory, a);
          if (mem.isError) return mem;
          let dir: string;
          try { dir = saveDir(a.save_to, match.state.factions[c.fromFaction].name); } catch (e) { return err((e as Error).message); }
          const head = `wreck ${c.id}, built by faction ${c.fromFaction} (${match.state.factions[c.fromFaction].name}), delivered at tick ${c.tick}\n` +
            `running "${d.name}"${built !== d ? ` (built as "${built.name}", reflashed since)` : ''}, parts ${JSON.stringify(built.parts)}\n` +
            (fwd && fwd !== d ? `carried "${fwd.name}" as firmware to write to other bots. read_capture with firmware: true shows that source.\n` : '') +
            `${variables(c.globals)}\n--- memory ---\n${mem.text}\n--- ${a.firmware === true && fwd ? `source of the firmware "${fwd.name}"` : 'source'} ---\n`;
          const src = page((a.firmware === true && fwd ? fwd : d).source, a.from_line, HARNESS.toolResultChars - head.length - 200);
          if (typeof src !== 'string') return src;
          if (c.fromFaction !== faction && !this.studied.some((x) => x.id === c.id)) this.studied.push({ id: c.id, from: c.fromFaction, design: built.name });
          if (c.fromFaction !== faction && built.parts && !this.studiedParts.has(c.partsDesign)) {
            const parts = Object.entries(built.parts).filter(([, n]) => n > 0).map(([k, n]) => `${k} ${n}`).join(', ');
            this.studiedParts.set(c.partsDesign, `"${built.name}" (${parts}; as studied in wreck ${c.id})`);
          }
          return { text: head + src, files: capturedFiles(dir, [d, ...(fwd && fwd !== d ? [fwd] : [])]) };
        },
      },
      {
        fallen: true,
        def: { name: 'read_fallen_base', description: 'Read the base program an enemy base was running when your side destroyed it. A long source comes a page at a time: pass from_line for the next page. In a dev box, `orewar read_fallen_base` also writes it into your repository as a design, laid out as your own are (an orewar.json listing it, a source file), by default under captured/<its faction>/; save_to names another folder. Not committed: commit it if you want to keep it. faction: whose base, by name or number, when your side destroyed more than one.',
          schema: obj({ faction: { type: ['integer', 'string'] }, from_line: INT, save_to: { type: 'string', description: 'folder in your repository for the files (default captured/<faction>)' } }) },
        run: (a) => {
          const all = this.practice.fallen!;
          const f = a.faction === undefined ? all[0] : all.find((x, i) => x.name === a.faction || String(i) === String(a.faction));
          if (!f) return err(`no base of "${String(a.faction)}" that your side destroyed. Destroyed: ${all.map((x, i) => `${i} ${x.name}`).join(', ')}`);
          let dir: string;
          try { dir = saveDir(a.save_to, f.name); } catch (e) { return err((e as Error).message); }
          const head = `${f.name}'s base fell at tick ${f.tick}, running the base program "${f.program.name}".${all.length > 1 ? ` Your side also destroyed: ${all.filter((x) => x !== f).map((x) => x.name).join(', ')}.` : ''}\n--- source ---\n`;
          const src = page(f.program.source, a.from_line, HARNESS.toolResultChars - head.length - 200);
          if (typeof src !== 'string') return src;
          return { text: head + src, files: capturedFiles(dir, [f.program]) };
        },
      },
      {
        record: true, maxChars: 9000,
        def: { name: 'match_record', description: 'The match just played, from your side: the result; each side\'s bots, ore, crystal and base hit points over time; your fleet by design (built, destroyed, shots, damage, kills); who shot your units and your base, and for how much; how your base fell; your radio (words sent over others, garbled words heard); log lines your out-of-contact bots wrote; your programs\' traps; your failed wake-ups. Other sides\' bots are named, with their parts, only if you studied a wreck built the same way. Start here.', schema: obj({}) },
        run: () => ({ text: this.practice.record!.summary() }),
      },
      {
        record: true,
        def: { name: 'unit_history', description: 'One of your units from first to last, from the match record: built when and as what, its program, a sampled path, what it carried, its battery, damage taken and dealt (and from whom), radio, log lines and traps, and how it ended. from_tick and to_tick narrow it to a stretch.',
          schema: obj({ unit: INT, from_tick: INT, to_tick: INT }, ['unit']) },
        run: (a) => answer(this.practice.record!.unitLife(a)),
      },
      {
        record: true,
        def: { name: 'match_events', description: 'What happened to your side in a range of ticks, oldest first, from the match record: built, died, eliminated, flashed, delivered, studied, scrapped, shot, trap, log, command (yours), wake (yours), contact, radio. Without a type, all but log, shot and radio. unit: only what involved it. text: only events that say it (of every type, unless type is given). A long list comes a page at a time: pass from for the next.',
          schema: obj({ from_tick: INT, to_tick: INT, type: { type: ['string', 'array'], items: { type: 'string' } }, unit: INT, text: STR, from: INT }) },
        run: (a) => answer(this.practice.record!.events(a)),
      },
      {
        // A whole report, as long as the agent read it then.
        record: true, maxChars: 40_000,
        def: { name: 'match_report', description: 'One of your wake-up reports in the match just played, as you read it then: the last at or before tick at (left out: your last).', schema: obj({ at: INT }) },
        run: (a) => answer(this.practice.record!.report(a)),
      },
      {
        matchOnly: true,
        def: { name: 'send_dm', description: `Send a private message (at most ${HARNESS.dmChars} characters) to another faction's agent, by faction number or name. It arrives at their next wake-up. The game guarantees who sent it and enforces nothing in it.`,
          schema: obj({ to: { type: ['integer', 'string'] }, text: STR }, ['to', 'text']) },
        run: (a) => {
          const { match, faction } = this.link!;
          const fs = match.state.factions;
          // Models often write the number as text ("3"); a faction name wins if one matches.
          const named = fs.findIndex((f) => f.name === a.to);
          const to = typeof a.to === 'number' ? a.to : named >= 0 ? named : /^\d+$/.test(String(a.to)) ? Number(a.to) : -1;
          if (!Number.isInteger(to) || !fs[to]) return err(`no such faction. Factions: ${fs.map((f, i) => `${i} ${f.name}`).join(', ')}`);
          if (to === faction) return err('that is you');
          if (typeof a.text !== 'string' || !a.text) return err('text must be a non-empty string');
          if (this.link!.deaf?.(to)) return err(`${fs[to].name} takes no direct messages: nothing was sent`);
          // Control characters (an escape that recolours a terminal, a right-to-left override) are no part of a message.
          // eslint-disable-next-line no-control-regex
          const text = a.text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').slice(0, HARNESS.dmChars);
          if (!text.trim()) return err('text must have something in it besides control characters');
          this.dms.push({ to, text });
          return ok(`message to ${fs[to].name} will arrive at their next wake-up`);
        },
      },
      {
        matchOnly: true,
        def: { name: 'concede', description: `Resign the match: your base falls at the end of the next tick, as if destroyed, and you lose. It cannot be taken back. confirm must be "concede". message: optional parting words (at most ${HARNESS.concedeChars} characters) to every other faction's agent, as a direct message; spectators see them too.`,
          schema: obj({ confirm: STR, message: STR }) },
        run: (a) => {
          // Not a required argument, so that a call without it gets this answer, which says what to pass.
          if (a.confirm !== 'concede') return err('not conceded: to resign, pass --confirm concede (in JSON, "confirm": "concede")');
          if (a.message !== undefined && typeof a.message !== 'string') return err('not conceded: message must be text');
          const { match, faction } = this.link!;
          const refused = this.send({ t: 'concede', faction });
          if (refused) return refused;
          this.ended = true;
          // Parting words go as a direct message to every other side still in the match (Nick, 2026-12-16): the
          // record, the viewer's bubbles and the commentary all read direct messages already.
          const text = (a.message ?? '').trim().slice(0, HARNESS.concedeChars);
          if (text) match.state.factions.forEach((f, to) => { if (to !== faction && f.alive) this.dms.push({ to, text, parting: true }); });
          return ok(`you have conceded: your base falls at the end of the next tick.${text ? ' Your message goes to the other sides.' : ''} Your turn is over.`);
        },
      },
      {
        def: { name: 'end_turn', description: `Finish this wake-up. The game runs on until the next one. Call it last and alone, once everything else has answered: what comes with it or after it in the same reply may be lost. next_wake: ticks until your next wake-up, ${HARNESS.wake.minTicks} to ${HARNESS.wake.maxTicks} (at first ${RULES.wakeInterval}); it stays as you set it until you change it. ${WAKE_TEXT}`,
          schema: obj({ next_wake: { type: 'integer' } }) },
        run: (a) => {
          if (this.link && !this.link.oneShot) {
            const plan = parsePlan(a, this.wakePlan, this.link.match.rules.wakeInterval);
            if (typeof plan === 'string') return err(plan);
            this.wakePlan = plan;
          }
          this.ended = true;
          return ok(this.link && !this.link.oneShot ? `turn ended. Next wake-up ${planText(this.wakePlan)}. ${STOP_NOW}` : 'turn ended');
        },
      },
    ];
  }

  /** One of this faction's bots, by id, if it is next to the base. */
  /** When a bot reads a packet handed to it now: the next tick played, or the first tick of a program still waiting
   *  out a reflash. "The next time its program runs" alone led an agent to misplace its packet by a wake-up (trace
   *  review, 2026-12-15). */
  private touchWhen(u: Unit): string {
    const t = this.link!.match.state.tick;
    return u.reflashUntil > t ? `tick ${u.reflashUntil}, when its reflash is done` : `tick ${t}, the next tick played`;
  }

  private dockedBot(id: unknown): Unit | undefined {
    const u = this.link!.match.unit(id as number);
    return u && u.faction === this.link!.faction && u.kind === 'bot' && this.docked(u.id) ? u : undefined;
  }

  private docked(unitId: number): boolean {
    const { match, faction } = this.link!;
    const u = match.unit(unitId), base = match.unit(match.state.factions[faction].baseId);
    return !!u && !!base && Math.max(Math.abs(u.x - base.x), Math.abs(u.y - base.y)) <= 1;
  }
}
