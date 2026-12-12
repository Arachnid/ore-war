// The replay file: gzip of one JSON object per line. It records the truth of a match
// and everything needed to re-run it. Shared by the harness, the verifier and the viewer.
import type { Parts, Rules } from '../config';
import type { MapFile, Command, TickRecord } from '../sim/types';

export const REPLAY_VERSION = 1;

export interface HeaderLine {
  k: 'header'; version: number; map: MapFile; seed: number; rules: Rules; parts: unknown;
  factions: { name: string; site: number; model: string; instructions?: string }[];
}
export interface DesignLine { k: 'design'; id: number; faction: number; name: string; kind: 'bot' | 'base'; parts: Parts | null; source: string; wasm: string }
/** Commands applied to the simulator at the start of this tick, in order. These are the match's only inputs. */
export interface CmdLine { k: 'cmd'; tick: number; commands: Command[] }
/** What one agent saw, said and did at one wake-up. For spectators and analysis; not needed to re-run. */
export interface WakeLine {
  k: 'wake'; tick: number; faction: number;
  observation: { text: string; image?: string };
  transcript: unknown[]; commands: Command[]; dms: { to: number; text: string }[]; notes: string; skipped?: string;
  /** Tokens this wake-up used, when a model was called. */
  usage?: { calls: number; input: number; cacheRead: number; cacheWrite: number; output: number };
}
export type TickLine = { k: 'tick' } & TickRecord;
export interface MemLine { k: 'mem'; t: number; id: number; data: string; /** module-level variables, by name */ globals?: [string, string][] }
export interface HashLine { k: 'hash'; t: number; h: string }
export interface EndLine { k: 'end'; tick: number; ranking: number[] }
export type ReplayLine = HeaderLine | DesignLine | CmdLine | WakeLine | TickLine | MemLine | HashLine | EndLine;

export interface Replay {
  header: HeaderLine; designs: DesignLine[]; cmds: CmdLine[]; wakes: WakeLine[];
  ticks: TickLine[]; mems: MemLine[]; hashes: HashLine[]; end?: EndLine;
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
