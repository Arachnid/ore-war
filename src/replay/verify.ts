import { compileProgram } from '../bot/compile';
import { loadMap } from '../sim/map';
import { Match } from '../sim/sim';
import { stateHash } from '../sim/hash';
import { b64decode, type Replay } from './format';

export interface VerifyResult { ok: boolean; checked: number; firstMismatchTick?: number; reason?: string }

/**
 * Re-run a match from its header, designs and commands, and compare state fingerprints with the
 * recorded ones. Programs are compiled again from their recorded source and must come out the same
 * as the recorded binaries, so a replay cannot smuggle in a program that is not its source (or one
 * without step metering).
 */
export async function verifyReplay(r: Replay): Promise<VerifyResult> {
  const h = r.header;
  if (!r.hashes.length) return { ok: false, checked: 0, reason: 'the replay has no checkpoints to compare against' };
  const m = new Match({ map: loadMap(h.map, h.factions.length), seed: h.seed, factions: h.factions.map((f) => ({ name: f.name, site: f.site })), rules: h.rules, parts: h.parts });
  for (const d of [...r.designs].sort((a, b) => a.id - b.id)) {
    const built = await compileProgram(d.source);
    const recorded = b64decode(d.wasm);
    if (!built.ok || built.wasm.length !== recorded.length || built.wasm.some((b, i) => b !== recorded[i]))
      return { ok: false, checked: 0, reason: `the recorded program of design ${d.id} ("${d.name}") is not what its source compiles to with this version` };
    m.registerDesign({ faction: d.faction, name: d.name, kind: d.kind, parts: d.parts, source: d.source, wasm: built.wasm });
  }
  const cmds = new Map<number, typeof r.cmds>();
  for (const c of r.cmds) { const l = cmds.get(c.tick) ?? []; l.push(c); cmds.set(c.tick, l); }
  const hashes = new Map(r.hashes.map((x) => [x.t, x.h]));
  const last = r.end?.tick ?? r.ticks.length;
  let checked = 0;
  while (m.state.tick < last) {
    for (const c of cmds.get(m.state.tick) ?? []) m.apply(c.commands);
    m.tick();
    const want = hashes.get(m.state.tick);
    if (want === undefined) continue;
    checked++;
    if (want !== stateHash(m)) return { ok: false, checked, firstMismatchTick: m.state.tick, reason: `the re-run differs from the recording by tick ${m.state.tick}` };
  }
  if (!checked) return { ok: false, checked, reason: 'none of the replay\'s checkpoints fall inside the match' };
  return { ok: true, checked };
}
