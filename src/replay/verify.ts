import { loadMap } from '../sim/map';
import { Match } from '../sim/sim';
import { stateHash } from '../sim/hash';
import { b64decode, type Replay } from './format';

export interface VerifyResult { ok: boolean; checked: number; firstMismatchTick?: number }

/** Re-run a match from its header, designs and commands, and compare state fingerprints with the recorded ones. */
export async function verifyReplay(r: Replay): Promise<VerifyResult> {
  const h = r.header;
  const m = new Match({ map: loadMap(h.map, h.factions.length), seed: h.seed, factions: h.factions.map((f) => ({ name: f.name, site: f.site })), rules: h.rules });
  for (const d of [...r.designs].sort((a, b) => a.id - b.id))
    m.registerDesign({ faction: d.faction, name: d.name, kind: d.kind, parts: d.parts, source: d.source, wasm: b64decode(d.wasm) });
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
    if (want !== stateHash(m)) return { ok: false, checked, firstMismatchTick: m.state.tick };
  }
  return { ok: true, checked };
}
