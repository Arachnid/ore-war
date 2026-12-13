import { readFileSync, writeFileSync } from 'node:fs';
import { HARNESS, RULES, designCost, validateParts, type Parts } from '../config';
import { compileProgram } from '../bot/compile';
import { EXAMPLES } from './examples';
import type { Usage } from './spend';

export interface SavedDesign { name: string; kind: 'bot' | 'base'; parts: Parts | null; source: string; wasm: Uint8Array; cost: number }

/** What a model carries from prep into every match: sources and notes, nothing compiled. */
export interface PrepFile {
  version: 1; model: string; notes: string; baseProgram: string | null;
  designs: { name: string; kind: 'bot' | 'base'; parts: Parts | null; source: string }[];
  /** Bot designs the base starts each match holding, for its own program to build from, by slot. */
  blueprints?: string[];
  tests: { name: string; source: string }[];
  /** Tokens the prep session used. */
  usage?: Usage;
  /** What the model said and did in prep, in order: its words, its reasoning summaries, each tool call and what came
   *  back. For people working out why a setup is as it is. A match never reads it and the model is never shown it. */
  transcript?: unknown[];
}

const NAME = /^[A-Za-z][A-Za-z0-9_-]{0,23}$/;

/** One agent's saved designs, tests and notes. Lives outside the conversation. */
export class Library {
  readonly designs = new Map<string, SavedDesign>();
  readonly tests = new Map<string, string>();
  baseProgram: string | null = null;
  /** Names of the bot designs the base holds for its own program, by slot. A name whose design is gone or is no bot design is dropped when used. */
  blueprints: string[] = [];
  notes = '';

  async save(name: unknown, kind: unknown, parts: unknown, source: unknown): Promise<{ ok: true; cost: number } | { ok: false; error: string }> {
    if (typeof name !== 'string' || !NAME.test(name)) return { ok: false, error: 'name must be 1-24 letters, digits, "_" or "-", starting with a letter' };
    if (kind !== 'bot' && kind !== 'base') return { ok: false, error: 'kind must be "bot" or "base"' };
    if (typeof source !== 'string' || !source.trim()) return { ok: false, error: 'source must be the program text' };
    if (source.length > HARNESS.sourceChars) return { ok: false, error: `source is limited to ${HARNESS.sourceChars} characters` };
    if (kind === 'bot') { const bad = validateParts(parts as Parts); if (bad) return { ok: false, error: bad }; }
    if (!this.designs.has(name) && this.designs.size >= HARNESS.maxDesigns) return { ok: false, error: `the library holds at most ${HARNESS.maxDesigns} designs` };
    const c = await compileProgram(source);
    if (!c.ok) return { ok: false, error: c.errors };
    const p = kind === 'bot' ? { ...(parts as Parts) } : null;
    const cost = p ? designCost(p) : 0;
    this.designs.set(name, { name, kind, parts: p, source, wasm: c.wasm, cost });
    return { ok: true, cost };
  }

  toFile(model: string): PrepFile {
    return {
      version: 1, model, notes: this.notes, baseProgram: this.baseProgram,
      ...(this.blueprints.length ? { blueprints: [...this.blueprints] } : {}),
      designs: [...this.designs.values()].map(({ name, kind, parts, source }) => ({ name, kind, parts, source })),
      tests: [...this.tests].map(([name, source]) => ({ name, source })),
    };
  }

  /** Rebuild from a prep file. Everything is compiled again here; a file cannot smuggle in a binary. */
  static async fromFile(file: PrepFile): Promise<Library> {
    if (!file || file.version !== 1 || !Array.isArray(file.designs)) throw new Error('not a prep file this version understands');
    const lib = new Library();
    for (const d of file.designs) {
      const r = await lib.save(d.name, d.kind, d.parts, d.source);
      if (!r.ok) throw new Error(`prep file: design "${d.name}" was rejected: ${r.error}`);
    }
    for (const t of file.tests ?? []) lib.tests.set(String(t.name), String(t.source));
    lib.notes = String(file.notes ?? '').slice(0, HARNESS.notesChars);
    lib.baseProgram = file.baseProgram && lib.designs.get(file.baseProgram)?.kind === 'base' ? file.baseProgram : null;
    lib.blueprints = (Array.isArray(file.blueprints) ? file.blueprints : []).filter((n) => lib.designs.get(n)?.kind === 'bot').slice(0, RULES.blueprintMax);
    return lib;
  }

  /** The library every model starts prep with. */
  static async withExamples(): Promise<Library> {
    const lib = new Library();
    for (const e of EXAMPLES) {
      const r = await lib.save(e.name, e.kind, e.parts, e.source);
      if (!r.ok) throw new Error(`example "${e.name}" does not compile: ${r.error}`);
    }
    lib.baseProgram = 'base';
    lib.blueprints = EXAMPLES.filter((e) => e.kind === 'bot').map((e) => e.name);
    return lib;
  }
}

export function writePrep(path: string, file: PrepFile): void { writeFileSync(path, JSON.stringify(file, null, 1)); }
export function readPrep(path: string): PrepFile { return JSON.parse(readFileSync(path, 'utf8')) as PrepFile; }
