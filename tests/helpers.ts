import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadMap } from '../src/sim/map';
import { Match } from '../src/sim/sim';
import { compileProgram } from '../src/bot/compile';
import type { Parts, Rules } from '../src/config';
import type { TickRecord, Unit } from '../src/sim/types';

export const BASIC: Parts = { drive: 1, plant: 1, battery: 1, armour: 1, weapon: 0, cargo: 1, hitch: 0, antenna: 1, sensor: 1, cpu: 1 };
export const IDLE = `export function tick(): void {}`;

const cache = new Map<string, Uint8Array>();
export async function wasmOf(source: string): Promise<Uint8Array> {
  let w = cache.get(source);
  if (!w) {
    const r = await compileProgram(source);
    if (!r.ok) throw new Error(r.errors);
    w = r.wasm; cache.set(source, w);
  }
  return w;
}

export const open = (w: number, h: number): string[] => Array.from({ length: h }, () => '.'.repeat(w));

export function world(rows: string[], o: {
  deposits?: { x: number; y: number; kind: 'ore' | 'crystal'; amount: number }[];
  sites?: { x: number; y: number }[]; rules?: Partial<Rules>; seed?: number;
} = {}): Match {
  const sites = o.sites ?? [{ x: 1, y: 1 }, { x: rows[0].length - 2, y: rows.length - 2 }];
  const map = loadMap({ name: 't', width: rows[0].length, height: rows.length, rows, deposits: o.deposits ?? [], sites }, sites.length);
  return new Match({ map, seed: o.seed ?? 1, factions: sites.map((_s, i) => ({ name: 'f' + i, site: i })), rules: o.rules });
}

export async function addDesign(m: Match, faction: number, source: string, parts: Partial<Parts> = {}, kind: 'bot' | 'base' = 'bot'): Promise<number> {
  return m.registerDesign({ faction, name: 'd' + Math.abs(hash(source)), kind, parts: kind === 'bot' ? { ...BASIC, ...parts } : null, source, wasm: await wasmOf(source) });
}
function hash(s: string): number { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return h; }

/** Hand a unit a touch packet from its own base, read the next time its program runs: how tests give a bot its orders. */
export function tell(m: Match, u: Unit, bytes: number[]): Unit {
  if (!m.handTouch(u.id, m.state.factions[u.faction].baseId, bytes)) throw new Error('no base to tell it from');
  return u;
}

export function run(m: Match, n: number): TickRecord[] {
  const out: TickRecord[] = [];
  for (let i = 0; i < n; i++) out.push(m.tick());
  return out;
}
export const logsOf = (recs: TickRecord[], id: number): string[] => recs.flatMap((r) => r.logs.filter((l) => l[0] === id).map((l) => l[1]));

/** A copy of examples/scripted.json, written into `dir`, played with range radio, as older replays were: the example
 *  bots then drift out of contact, which some tests need to see. Returns the copy's path. */
export function rangeScripted(dir: string): string {
  const src = join(__dirname, '../examples/scripted.json'), cfg = JSON.parse(readFileSync(src, 'utf8'));
  const path = join(dir, 'scripted-range.json');
  writeFileSync(path, JSON.stringify({ ...cfg, map: join(__dirname, '../maps/ridge-four.json'), rules: { ...cfg.rules, radio: 'range' } }));
  return path;
}
