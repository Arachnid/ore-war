// Enemy programs an agent got hold of (a wreck delivered to its base, or a base it destroyed), as files for its
// repository in the same layout as its own designs: an orewar.json listing them and one source file each. They go
// under captured/<faction>/ by default, apart from the agent's own setup, so nothing there plays unless the agent
// copies it into its own orewar.json. Nothing here needs Node: the game makes the files, `orewar` writes them.
import type { Parts } from '../config';
import { checkPath, MANIFEST, type RepoManifest } from './repo';

/** A file for the agent's repository, by its path from the top. `designs`: entries to merge into the orewar.json at
 *  `path` (one of that name is replaced), keeping what is already there. */
export type RepoFile = { path: string; text: string; designs?: undefined } | { path: string; designs: RepoManifest['designs']; text?: undefined };

/** A design as the agent gets it. */
export interface CapturedDesign { name: string; kind: 'bot' | 'base'; parts: Parts | null; source: string }

/** A name made safe for a file or folder name. */
export const fileName = (name: string): string => name.replace(/[^A-Za-z0-9_.-]+/g, '-').replace(/^[-.]+|-+$/g, '').slice(0, 60) || 'unnamed';

/** Where a faction's captured designs go by default. */
export const capturedDir = (faction: string): string => `captured/${fileName(faction.toLowerCase())}`;

/** The folder an agent asked for (`save_to`), checked, or the default for the faction. Throws RepoError for a bad one. */
export function saveDir(saveTo: unknown, faction: string): string {
  if (saveTo === undefined || saveTo === null || saveTo === '') return capturedDir(faction);
  return checkPath(typeof saveTo === 'string' ? saveTo.replace(/\/+$/, '') : saveTo, 'save_to');
}

/** The files for some designs in `dir`: a source file each, and their entries for `dir`/orewar.json. */
export function capturedFiles(dir: string, designs: CapturedDesign[]): RepoFile[] {
  const files: RepoFile[] = [], entries: RepoManifest['designs'] = [];
  for (const d of designs) {
    if (entries.some((e) => e.name === d.name)) continue;
    const source = `${dir}/${d.kind === 'base' ? 'base' : 'bots'}/${fileName(d.name)}.ts`;
    files.push({ path: source, text: d.source.endsWith('\n') ? d.source : d.source + '\n' });
    entries.push({ name: d.name, kind: d.kind, source, ...(d.kind === 'bot' ? { parts: d.parts } : {}) });
  }
  files.push({ path: `${dir}/${MANIFEST}`, designs: entries });
  return files;
}

/** An orewar.json (or none yet) with `designs` merged in: a design of the same name is replaced, the rest kept. */
export function mergeManifest(existing: string | null, designs: RepoManifest['designs']): string {
  let m: RepoManifest = { version: 1, base: null, designs: [] };
  if (existing !== null) {
    try {
      const old = JSON.parse(existing) as RepoManifest;
      if (old && typeof old === 'object' && Array.isArray(old.designs)) m = old;
    } catch { /* not JSON: written afresh */ }
  }
  const names = new Set(designs.map((d) => d.name));
  m.designs = [...m.designs.filter((d) => !(d && names.has(d.name))), ...designs];
  return JSON.stringify(m, null, 2) + '\n';
}

/** Where the files went, for the agent. */
export const savedLine = (files: RepoFile[]): string => `Saved to your repository (not committed): ${files.map((f) => f.path).join(', ')}`;
