// `orewar simulate_match --for 3m` and `--compare <ref>`: practice matches in a batch, one table for all of them.
//
// Agents wrote their own seed loops (34 hand-written loops in 16 matches, seed 1 in 49 of ~180 runs) and set up A/B
// tests by hand with git stash (10 times); DeepSeek could not tell why two values of a constant played the same match.
// So a batch takes a start seed and a time limit, not a run count (Nick, 2026-12-17: how many runs fit depends on how
// long each takes, 10 to 50 s on the box), plays seed, seed+1, ... cycling through the opponents and both sites, and
// prints one row per run. With --compare each seed is played on a commit's setup and on the working tree, as a pair,
// so that the time limit never leaves one side with more runs.
import { Library } from '../harness/library';
import { gitSnapshot } from '../harness/repo-git';
import { prepFromRepo } from '../harness/repo';
import type { Practice } from '../harness/tools';
import type { SimFaction } from '../harness/simulate';
import { playSaved, setupOf } from './simulate';

type Out = (text: string) => void;

/** The longest batch: one shell command is stopped at 10 minutes, and the run under way when time is up finishes. */
export const MAX_FOR_MS = 9 * 60_000;

/** "90s", "3m", "2m30s" in ms, or what is wrong. */
export function parseFor(v: unknown): number | string {
  const m = typeof v === 'string' || typeof v === 'number' ? /^(?:(\d+(?:\.\d+)?)m)?(?:(\d+(?:\.\d+)?)s)?$/.exec(String(v).trim()) : null;
  const ms = m && (m[1] || m[2]) ? Math.round((Number(m[1] ?? 0) * 60 + Number(m[2] ?? 0)) * 1000) : NaN;
  if (!(ms > 0)) return `--for takes a time such as 90s or 3m, not "${String(v)}"`;
  if (ms > MAX_FOR_MS) return `--for is at most 9m: one shell command is stopped at 10 minutes, and the run under way when time is up still finishes`;
  return ms;
}

/** One run's line in the table. */
interface Played { result: 'won' | 'lost' | 'drawn'; end: number; hp: number; lost: number; steps: number; name?: string }
function played(p: { sim: { result: { places: number[]; ticks: number; factions: SimFaction[] }; name?: string } }): Played {
  const { places, ticks, factions: [me] } = p.sim.result;
  return {
    result: places[0] === places[1] ? 'drawn' : places[0] < places[1] ? 'won' : 'lost', end: ticks, hp: me.baseHp, lost: me.lost,
    steps: Object.entries(me.traps).filter(([k]) => / ran out of steps/.test(k)).reduce((a, [, n]) => a + n, 0),
    ...(p.sim.name ? { name: p.sim.name } : {}),
  };
}
const rank = (p: Played) => (p.result === 'won' ? 2 : p.result === 'drawn' ? 1 : 0);
/** Which of a pair did better: the result, then a quicker win, a later fall, more base left. */
function better(tree: Played, ref: Played): 'won' | 'lost' | 'same' {
  const d = rank(tree) - rank(ref) || (tree.result === 'won' ? ref.end - tree.end : tree.result === 'lost' ? tree.end - ref.end : 0) || tree.hp - ref.hp || ref.lost - tree.lost;
  return d > 0 ? 'won' : d < 0 ? 'lost' : 'same';
}

function table(rows: string[][]): string {
  const w = rows[0].map((_c, i) => Math.max(...rows.map((r) => (r[i] ?? '').length)));
  return rows.map((r) => r.map((c, i) => c.padEnd(w[i])).join('  ').trimEnd()).join('\n');
}
const cells = (p: Played): string[] => [p.result, String(p.end), String(p.hp), String(p.lost), String(p.steps)];
const mmss = (ms: number) => { const s = Math.round(ms / 1000); return s >= 60 ? `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s` : `${s}s`; };

/**
 * A batch of practice matches on the working tree (`lib`): from seed a.seed (default 1), cycling through the opponents
 * in a.opponent (a,b,c) and sites 0 and 1 (unless a.site is given), until `span` is up (or once round the opponents
 * without it). With `compare`, each seed is also played on that commit's setup.
 */
export async function batchHere(a: Record<string, unknown>, o: { span?: unknown; compare?: unknown }, top: string, lib: Library, practice: Practice, out: Out): Promise<number> {
  const began = Date.now();
  const span = o.span === undefined ? undefined : parseFor(o.span);
  if (typeof span === 'string') { out(`not played: ${span}`); return 1; }
  if (a.seed !== undefined && (!Number.isInteger(a.seed) || (a.seed as number) < 0)) { out('not played: seed must be a whole number, 0 or more'); return 1; }
  const opponents = (typeof a.opponent === 'string' ? a.opponent.split(',').map((x) => x.trim()).filter(Boolean) : []);
  if (!opponents.length) opponents.push('examples');
  let old: Library | undefined, ref = '';
  if (o.compare !== undefined) {
    ref = String(o.compare);
    try { old = await Library.fromFile(await prepFromRepo(gitSnapshot(top, ref), 'practice')); }
    catch (e) { out(`not played: the setup at ${ref} cannot be used: ${(e as Error).message.replace(/^prep file: /, '')}`); return 1; }
    const a1 = setupOf(top, lib), a0 = setupOf(top, old), key = (s: typeof a1) => JSON.stringify([s.base, s.blueprints, s.designs.map((d) => [d.name, d.kind, d.blob]).sort()]);
    if (key(a0) === key(a1)) out(`Note: your working tree plays the same setup as ${ref} (the same base, blueprints and design files), so each pair will play the same match. A change outside the files orewar.json names changes nothing.`);
  }
  const seed0 = (a.seed as number | undefined) ?? 1, n = opponents.length;
  const rows: { seed: number; opponent: string; site: number; tree: Played; ref?: Played }[] = [];
  for (let i = 0; span !== undefined ? Date.now() - began < span : i < n; i++) {
    const args = { ...a, seed: seed0 + i, opponent: opponents[i % n], site: a.site ?? Math.floor(i / n) % 2 };
    let before: Played | undefined;
    if (old) {
      const p = await playSaved(args, old, practice, top, ref);
      if ('error' in p) { out(`run ${i + 1} not played, on ${ref}: ${p.error}`); return 1; }
      before = played(p);
    }
    const p = await playSaved(args, lib, practice, top);
    if ('error' in p) { out(`run ${i + 1} not played: ${p.error}`); return 1; }
    rows.push({ seed: args.seed, opponent: args.opponent, site: args.site as number, tree: played(p), ...(before ? { ref: before } : {}) });
  }
  const took = Date.now() - began, runs = rows.length * (old ? 2 : 1);
  const head = ['seed', 'opponent', 'site'], cols = ['result', 'end', 'base hp', 'lost', 'out of steps'];
  const body = old
    ? [[...head, ...cols.map((c) => `${c}@${ref}`), '|', ...cols, 'better', 'sims'], ...rows.map((r) => [String(r.seed), r.opponent, String(r.site), ...cells(r.ref!), '|', ...cells(r.tree), better(r.tree, r.ref!), `${r.ref!.name ?? '-'}, ${r.tree.name ?? '-'}`])]
    : [[...head, ...cols, 'sim'], ...rows.map((r) => [String(r.seed), r.opponent, String(r.site), ...cells(r.tree), r.tree.name ?? '-'])];
  const sum = (ps: Played[]) => `won ${ps.filter((p) => p.result === 'won').length}, lost ${ps.filter((p) => p.result === 'lost').length}, drawn ${ps.filter((p) => p.result === 'drawn').length}; bots lost ${ps.reduce((x, p) => x + p.lost, 0)}; out of steps ${ps.reduce((x, p) => x + p.steps, 0)}`;
  const trees = rows.map((r) => r.tree);
  out([
    `${plural(runs, 'practice match', 'practice matches')} in ${mmss(took)} (about ${Math.round(took / Math.max(1, runs) / 1000)} s each), from seed ${seed0}${span !== undefined ? `; no new ${old ? 'pair' : 'run'} started after ${mmss(span)}` : ''}. Results are yours: end is the tick it ended, base hp your base's at the end, lost your bots destroyed or taken.`,
    table(body),
    old ? `Totals: on ${ref}: ${sum(rows.map((r) => r.ref!))}. Working tree: ${sum(trees)}. Working tree against ${ref}: better in ${rows.filter((r) => better(r.tree, r.ref!) === 'won').length}, worse in ${rows.filter((r) => better(r.tree, r.ref!) === 'lost').length}, the same in ${rows.filter((r) => better(r.tree, r.ref!) === 'same').length} (by result, then a quicker win or a later fall, then base hp, then bots lost).`
      : `Totals: ${sum(trees)}.`,
    'Every run is saved: `orewar sim <query> --sim <name>` asks one more (orewar help sim).',
  ].join('\n'));
  return 0;
}

const plural = (n: number, one: string, many = one + 's'): string => `${n} ${n === 1 ? one : many}`;
/** For the help text: what a minute buys. */
export const PER_MINUTE = 'Each run takes 10 to 50 s on your box, so a minute buys about 3 to 6 runs (a pair with --compare is two).';
