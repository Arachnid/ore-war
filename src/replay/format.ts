// The replay file: gzip of one JSON object per line. It records the truth of a match
// and everything needed to re-run it. Shared by the harness, the verifier and the viewer.
import type { Parts, Rules } from '../config';
import type { MapFile, Command, TickRecord } from '../sim/types';
import type { Livery, Look } from '../look/types';
import type { DesignOrigin } from '../harness/prep-file';
export type { DesignOrigin } from '../harness/prep-file';

/** A faction's repository in a match: the branch it played on, and the commit of main it started from. */
export interface FactionRepo { branch: string; commit: string }

/** 2: per-bot data is gone; a base tells its bots things by touch (build and reflash messages, the touch command).
 *  7: forests ('^' in the map, `trees` in tick records; `chops`, who shot which tree, from soon after: a replay
 *  without them only lacks the shots at trees, and plays and re-runs the same). */
export const REPLAY_VERSION = 7;
/** The oldest version this program can read and re-run. A version 6 replay has no forest, and a match without forest
 *  plays and hashes exactly as it did then. Before 6 the rules were different (the siege). */
export const OLDEST_READABLE_VERSION = 6;

export interface HeaderLine {
  k: 'header'; version: number; map: MapFile; seed: number; rules: Rules; parts: unknown;
  /** `repo`: for a faction whose setup came from its repository, the branch it played on and the commit it started from. */
  factions: { name: string; site: number; model: string; instructions?: string; repo?: FactionRepo }[];
  /** True for a one-shot match: agents were woken at tick 0 only. */
  oneShot?: boolean;
  /** Each agent's budget for the match: tokens (counted as budgetTokens counts them) and real time in wake-ups (ms).
   *  0 for one with no limit. For spectators; absent in one-shot matches and replays from before (2026-12-17). */
  budget?: { tokens: number; ms: number };
}
/** `look`: how bots built from this design are drawn; left out, the default look for its parts. Not needed to re-run. */
/** `origin`: the repository commit, file and blob hash the source was read from, for a design from a player's repository. */
export interface DesignLine { k: 'design'; id: number; faction: number; name: string; kind: 'bot' | 'base'; parts: Parts | null; source: string; wasm: string; look?: Look; origin?: DesignOrigin }
/**
 * How a faction is drawn from this tick on: its two colours, the team colour the game gave it (0xRRGGBB), and
 * the look of its base (left out: the default base). One per faction as the match starts, and one more each
 * time its agent changes them. For spectators; not needed to re-run. Replays from before looks have none.
 */
export interface StyleLine { k: 'style'; tick: number; faction: number; livery: Livery; team: number; baseLook?: Look }
/** Commands applied to the simulator at the start of this tick, in order. These are the match's only inputs. */
export interface CmdLine { k: 'cmd'; tick: number; commands: Command[] }
/** What one agent saw, said and did at one wake-up. For spectators and analysis; not needed to re-run. */
export interface WakeLine {
  k: 'wake'; tick: number; faction: number;
  observation: { text: string; image?: string };
  transcript: unknown[]; commands: Command[];
  /** Direct messages sent at this wake-up; `parting`: the words a side sent with its concession. */
  dms: { to: number; text: string; parting?: true }[]; notes: string; skipped?: string;
  /** Delivered enemy wrecks the agent read (memory, variables, program) at this wake-up: a spectator event, as a
   *  captured signing key or plan can come from one. Left out when none. */
  studied?: { id: number; from: number; design: string }[];
  /** Tokens this wake-up used, when a model was called. */
  usage?: { calls: number; input: number; cacheRead: number; cacheWrite: number; output: number };
  /** Why it was woken before its time, one line per trigger that fired; absent for a wake-up on schedule. */
  woken?: string[];
  /** When it asked to be woken next, as it ended the turn (absent in a one-shot match and in replays from before).
   *  `on`: the wake_on triggers it had set, in replays from before base programs woke their agent with wake(). */
  next?: { every: number; on?: string[] };
  /** When the wake-up was over (ms since 1970): absent in replays from before, and in matches run without a clock. */
  at?: number;
  /** The game was held at this tick for an outage of the side's model provider: how long (ms), and how many times
   *  the side was woken again (MatchSetup.pause). Absent when it was not. */
  paused?: { ms: number; tries: number };
  /** The real time this wake-up took from its time budget (ms): the try that played, less any time the harness
   *  itself was down. Absent in replays from before (2026-12-17). */
  ms?: number;
}
/** A dev-box agent's debrief, after the end of the match: what it said and did (its repository work), its tokens,
 *  and how it ended. Written after the end line; nothing in it changes the match. */
export interface DebriefLine {
  k: 'debrief'; faction: number; transcript: unknown[];
  usage?: { calls: number; input: number; cacheRead: number; cacheWrite: number; output: number };
  error?: string; late?: boolean;
}
/** A new dev-box player's setup turn, before its first match (like prep), or a returning player's update turn: written just after the header. `commit`:
 *  where its match branch stood afterwards, the commit the match was played from (the header's repo.commit). */
export interface SetupLine {
  k: 'setup'; faction: number; transcript: unknown[];
  /** An update turn rather than a setup turn: a returning player shown the release notes up to this version. */
  update?: number;
  usage?: { calls: number; input: number; cacheRead: number; cacheWrite: number; output: number };
  error?: string; late?: boolean; commit?: string;
}
export type TickLine = { k: 'tick' } & TickRecord;
export interface MemLine { k: 'mem'; t: number; id: number; data: string; /** module-level variables, by name */ globals?: [string, string][] }
export interface HashLine { k: 'hash'; t: number; h: string }
/** `ranking`: faction numbers, best first (drawn factions in faction order). `places`: each faction's place, 0 best,
 *  shared by factions that drew; replays written before draws existed lack it. `stopped`: why the match was ended
 *  at a wake-up before the rules ended it (a re-run stops at `tick` either way). `at`: when the match ended (ms since
 *  1970), as wake-up lines have it; absent where they lack it. */
export interface EndLine { k: 'end'; tick: number; ranking: number[]; places?: number[]; stopped?: string; at?: number }
export type ReplayLine = HeaderLine | DesignLine | StyleLine | CmdLine | WakeLine | TickLine | MemLine | HashLine | EndLine | DebriefLine | SetupLine;

export interface Replay {
  header: HeaderLine; designs: DesignLine[]; cmds: CmdLine[]; wakes: WakeLine[];
  ticks: TickLine[]; mems: MemLine[]; hashes: HashLine[]; end?: EndLine;
  styles: StyleLine[];
  /** Dev-box debriefs, after the end (none in older replays). */
  debriefs?: DebriefLine[];
  setups?: SetupLine[];
}

export function b64encode(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
export function b64decode(text: string): Uint8Array {
  const s = atob(text);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/** Each faction's place, 0 best. A replay from before draws existed has only its ranking, which had no ties. */
export function placesOf(end: EndLine): number[] {
  if (end.places) return end.places;
  const out: number[] = [];
  end.ranking.forEach((f, i) => (out[f] = i));
  return out;
}
export const ordinal = (n: number): string => `${n}${['th', 'st', 'nd', 'rd'][n % 100 > 10 && n % 100 < 14 ? 0 : Math.min(n % 10, 4) % 4]}`;
/** A faction's place for people: "1st", "3rd", and "1st=" when it is shared with another faction. */
export function placeLabel(places: number[], faction: number): string {
  const p = places[faction];
  return ordinal(p + 1) + (places.some((q, i) => i !== faction && q === p) ? '=' : '');
}
/** Every faction, best first (drawn ones in faction order), as "<place> <name>". */
export function standingsText(places: number[], name: (faction: number) => string): string[] {
  return places.map((_p, i) => i).sort((a, b) => places[a] - places[b] || a - b).map((f) => `${placeLabel(places, f)} ${name(f)}`);
}
