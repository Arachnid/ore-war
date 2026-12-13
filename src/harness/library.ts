import { readFileSync, writeFileSync } from 'node:fs';
import { HARNESS, PART_NAMES, RULES, designCost, validateParts, type Parts } from '../config';
import { compileProgram } from '../bot/compile';
import { EXAMPLES } from './examples';
import type { Usage } from './spend';
import { defaultLook } from '../look/defaults';
import { EXAMPLE_LIVERY, EXAMPLE_LOOKS } from '../look/examples';
import { repairLivery, repairLook } from '../look/repair';
import { DEFAULT_LIVERY, type Livery, type Look } from '../look/types';

/** `look`: how a bot design is drawn, null for the default look for its parts. A base program has none: the base's look belongs to the faction. */
export interface SavedDesign { name: string; kind: 'bot' | 'base'; parts: Parts | null; source: string; wasm: Uint8Array; cost: number; look: Look | null }

/** What a model carries from prep into every match: sources and notes, nothing compiled. */
export interface PrepFile {
  version: 1; model: string; notes: string; baseProgram: string | null;
  /** The git commit this setup was read from (src/harness/repo.ts), when it came from a repository. */
  commit?: string;
  designs: { name: string; kind: 'bot' | 'base'; parts: Parts | null; source: string; look?: Look }[];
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

const NAME = /^[A-Za-z][A-Za-z0-9_-]{0,23}$/;

/** One agent's saved designs, tests and notes. Lives outside the conversation. */
export class Library {
  readonly designs = new Map<string, SavedDesign>();
  readonly tests = new Map<string, string>();
  baseProgram: string | null = null;
  /** Names of the bot designs the base holds for its own program, by slot. A name whose design is gone or is no bot design is dropped when used. */
  blueprints: string[] = [];
  notes = '';
  /** The faction's two colours, and the look of its base (null: the default base). */
  livery: Livery = { ...DEFAULT_LIVERY };
  baseLook: Look | null = null;

  /**
   * `look`: left out, the design keeps the look it has; null returns it to the default; anything else is read
   * forgivingly, and what had to be repaired comes back as warnings. A look never stops a design being saved.
   */
  async save(name: unknown, kind: unknown, parts: unknown, source: unknown, look?: unknown): Promise<{ ok: true; cost: number; warnings: string[] } | { ok: false; error: string }> {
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
    let kept: Look | null = null, warnings: string[] = [];
    if (!p) { if (look !== undefined && look !== null) warnings = ['look: a base program has none; set the look of your base with set_livery']; }
    // A kept look is read again in case the new parts gained or lost a weapon, and with it the turret.
    else ({ look: kept, warnings } = repairLook(look === undefined ? this.designs.get(name)?.look : look, 'bot', p.weapon > 0));
    this.designs.set(name, { name, kind, parts: p, source, wasm: c.wasm, cost, look: kept });
    return { ok: true, cost, warnings };
  }

  /** Change the look of a saved bot design and nothing else. The design becomes a new version, as when it is saved again. */
  setLook(name: unknown, look: unknown): { ok: true; warnings: string[] } | { ok: false; error: string } {
    const d = typeof name === 'string' ? this.designs.get(name) : undefined;
    if (!d) return { ok: false, error: `no design named "${String(name)}" in your library. Saved: ${[...this.designs.keys()].join(', ') || 'none'}` };
    if (!d.parts) return { ok: false, error: `"${d.name}" is a base program, which has no look; set the look of your base with set_livery` };
    const r = repairLook(look, 'bot', d.parts.weapon > 0);
    this.designs.set(d.name, { ...d, look: r.look });
    return { ok: true, warnings: r.warnings };
  }

  /**
   * Change part levels of a saved bot design and nothing else: `parts` names the parts to change, and the rest stay.
   * The program is not compiled again. The design becomes a new version, as when it is saved again.
   */
  setParts(name: unknown, parts: unknown): { ok: true; changed: string[]; was: number; warnings: string[] } | { ok: false; error: string } {
    const d = typeof name === 'string' ? this.designs.get(name) : undefined;
    if (!d) return { ok: false, error: `no design named "${String(name)}" in your library. Saved: ${[...this.designs.keys()].join(', ') || 'none'}` };
    if (!d.parts) return { ok: false, error: `"${d.name}" is a base program, which has no parts` };
    if (!parts || typeof parts !== 'object' || Array.isArray(parts) || !Object.keys(parts).length) return { ok: false, error: 'parts must be an object naming at least one part and its new level, like { "cargo": 2 }' };
    for (const k of Object.keys(parts)) if (!(PART_NAMES as readonly string[]).includes(k)) return { ok: false, error: `unknown part "${k}". Parts: ${PART_NAMES.join(', ')}` };
    const next = { ...d.parts, ...(parts as Partial<Parts>) };
    const bad = validateParts(next);
    if (bad) return { ok: false, error: bad };
    const changed = PART_NAMES.filter((n) => next[n] !== d.parts![n]).map((n) => `${n} ${d.parts![n]} to ${next[n]}`);
    if (!changed.length) return { ok: true, changed, was: d.cost, warnings: [] };
    // The look is read again in case the design gained or lost a weapon, and with it the turret.
    const r = repairLook(d.look, 'bot', next.weapon > 0);
    this.designs.set(d.name, { ...d, parts: next, cost: designCost(next), look: r.look });
    return { ok: true, changed, was: d.cost, warnings: r.warnings };
  }

  /** Set any of the faction's colours and its base look (`{ primary, accent, base }`); what is left out, or unusable, stays as it is. */
  setLivery(input: unknown): { warnings: string[] } {
    const { livery, warnings } = repairLivery(input, this.livery);
    this.livery = livery;
    const base = typeof input === 'object' && input !== null && !Array.isArray(input) ? (input as { base?: unknown }).base : undefined;
    if (base === null) this.baseLook = null;
    else if (base !== undefined) {
      const r = repairLook(base, 'base', false);
      if (r.look) this.baseLook = r.look;
      warnings.push(...r.warnings.map((w) => (r.look ? w : w.replace('the default look is used', 'your base look is unchanged'))));
    }
    return { warnings };
  }

  /** How a saved bot design is drawn: its own look, or the default for its parts. */
  lookOf(name: string): Look {
    const d = this.designs.get(name);
    return d?.look ?? defaultLook(d?.parts ?? null);
  }
  /** How the faction's base is drawn. */
  baseLookOrDefault(): Look { return this.baseLook ?? defaultLook(null); }
  private defaultLivery(): boolean { return this.livery.primary === DEFAULT_LIVERY.primary && this.livery.accent === DEFAULT_LIVERY.accent;
  }

  toFile(model: string): PrepFile {
    return {
      version: 1, model, notes: this.notes, baseProgram: this.baseProgram,
      ...(this.blueprints.length ? { blueprints: [...this.blueprints] } : {}),
      designs: [...this.designs.values()].map(({ name, kind, parts, source, look }) => ({ name, kind, parts, source, ...(look ? { look } : {}) })),
      ...(this.defaultLivery() ? {} : { livery: { ...this.livery } }), ...(this.baseLook ? { baseLook: this.baseLook } : {}),
      tests: [...this.tests].map(([name, source]) => ({ name, source })),
    };
  }

  /** Rebuild from a prep file. Everything is compiled again here; a file cannot smuggle in a binary. */
  static async fromFile(file: PrepFile): Promise<Library> {
    if (!file || file.version !== 1 || !Array.isArray(file.designs)) throw new Error('not a prep file this version understands');
    const lib = new Library();
    for (const d of file.designs) {
      const r = await lib.save(d.name, d.kind, d.parts, d.source, d.kind === 'bot' ? d.look : undefined);
      if (!r.ok) throw new Error(`prep file: design "${d.name}" was rejected: ${r.error}`);
    }
    for (const t of file.tests ?? []) lib.tests.set(String(t.name), String(t.source));
    lib.notes = String(file.notes ?? '').slice(0, HARNESS.notesChars);
    lib.setLivery({ ...(typeof file.livery === 'object' && file.livery !== null ? file.livery : {}), ...(file.baseLook === undefined ? {} : { base: file.baseLook }) });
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
    for (const [name, look] of Object.entries(EXAMPLE_LOOKS)) lib.setLook(name, look);
    lib.setLivery(EXAMPLE_LIVERY);
    lib.baseProgram = 'base';
    lib.blueprints = EXAMPLES.filter((e) => e.kind === 'bot').map((e) => e.name);
    return lib;
  }
}

export function writePrep(path: string, file: PrepFile): void { writeFileSync(path, JSON.stringify(file, null, 1)); }
export function readPrep(path: string): PrepFile { return JSON.parse(readFileSync(path, 'utf8')) as PrepFile; }
