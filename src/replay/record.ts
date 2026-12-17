import { stateHash } from '../sim/hash';
import type { Match } from '../sim/sim';
import type { Command, MapFile, TickRecord } from '../sim/types';
import { REPLAY_VERSION, b64encode, type DesignOrigin, type HeaderLine } from './format';
import type { ReplayWriter } from './writer';
import type { Livery, Look } from '../look/types';
import { FACTION_COLOURS } from '../palette';

/** Writes a match into a replay as it runs. */
export class MatchRecorder {
  private hashed = -1;
  constructor(private w: ReplayWriter, private m: Match) {}

  header(map: MapFile, seed: number, factions: HeaderLine['factions'], oneShot = false, budget?: HeaderLine['budget']): void {
    this.w.push({ k: 'header', version: REPLAY_VERSION, map, seed, rules: this.m.rules, parts: this.m.parts, factions, ...(oneShot ? { oneShot: true } : {}), ...(budget ? { budget } : {}) });
  }
  /** `look`: how the design is drawn, when its agent gave it one. The simulator does not know of looks, so it comes from the caller. */
  design(id: number, look?: Look | null, origin?: DesignOrigin): void {
    const d = this.m.designs[id];
    this.w.push({ k: 'design', id, faction: d.faction, name: d.name, kind: d.kind, parts: d.parts, source: d.source, wasm: b64encode(d.wasm), ...(look ? { look } : {}), ...(origin ? { origin } : {}) });
  }
  /** How a faction is drawn from the current tick on. */
  style(faction: number, livery: Livery, baseLook: Look | null): void {
    this.w.push({ k: 'style', tick: this.m.state.tick, faction, livery: { ...livery }, team: FACTION_COLOURS[faction % FACTION_COLOURS.length], ...(baseLook ? { baseLook } : {}) });
  }
  /** Call with the commands about to be applied at the current tick. */
  commands(commands: Command[]): void {
    if (commands.length) this.w.push({ k: 'cmd', tick: this.m.state.tick, commands });
  }
  /** Call with the record of the tick that just ran. */
  tick(rec: TickRecord): void {
    const R = this.m.rules;
    this.w.push({ k: 'tick', ...rec });
    for (const e of rec.ev) {
      if (e.type !== 'died' || e.id === undefined) continue;
      const wreck = this.m.state.wrecks.find((x) => x.id === e.id);
      if (wreck) this.w.push({ k: 'mem', t: rec.t, id: wreck.id, data: b64encode(wreck.memory), globals: wreck.globals });
    }
    const after = rec.t + 1;
    if (after % R.memKeyframe === 0)
      for (const u of this.m.state.units) { const mem = this.m.memoryOf(u.id); if (mem) this.w.push({ k: 'mem', t: after, id: u.id, data: b64encode(mem), globals: this.m.globalsOf(u.id) }); }
    if (after % R.hashInterval === 0) { this.w.push({ k: 'hash', t: after, h: stateHash(this.m) }); this.hashed = after; }
  }
  /** `at`: when the match ended (ms since 1970), if the caller keeps time. */
  end(stopped?: string, at?: number): void {
    // A last checkpoint, so the final stretch of the match (or all of a short one) can be verified too.
    if (this.hashed !== this.m.state.tick) this.w.push({ k: 'hash', t: this.m.state.tick, h: stateHash(this.m) });
    this.w.push({ k: 'end', tick: this.m.state.tick, ranking: this.m.ranking(), places: this.m.placings(), ...(stopped ? { stopped } : {}), ...(at !== undefined ? { at } : {}) });
  }
}
