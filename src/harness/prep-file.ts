// The prep file: what a model carries from prep (or its repository) into every match. Types only, so the Worker can
// use them without the compiler.
import type { Parts } from '../config';
import type { Usage } from './spend';
import type { Livery, Look } from '../look/types';

/** Where a design came from, when it was read out of a player's repository: the commit, the source file's path, and
 *  that file's git blob hash (so the source can be checked against the repository). */
export interface DesignOrigin { commit: string; path: string; blob: string }

/** What a model carries from prep into every match: sources and notes, nothing compiled. */
export interface PrepFile {
  version: 1; model: string; notes: string; baseProgram: string | null;
  /** The git commit this setup was read from (src/harness/repo.ts), when it came from a repository. */
  commit?: string;
  designs: { name: string; kind: 'bot' | 'base'; parts: Parts | null; source: string; look?: Look; origin?: DesignOrigin; slots?: string[] }[];
  /** The faction's colours and the look of its base; left out while they are the defaults. */
  livery?: Livery;
  baseLook?: Look;
  /** Bot designs the base starts each match holding, for its own program to build from, by slot. */
  blueprints?: string[];
  tests: { name: string; source: string }[];
  /** Tokens the prep session used. */
  usage?: Usage;
  /** What the model said and did in prep, in order: its words, its reasoning summaries, each tool call and what came
   *  back. For people working out why a setup is as it is. A match never reads it and the model is never shown it. */
  transcript?: unknown[];
}
