// A tiny match made to hang on three signals, for the analyst's counterfactual: a touch packet from one bot to
// another, a radio word that sets a bot walking, and a touch packet a base sends on its agent's order.
// Deterministic; built with the simulator and the recorder directly, as the harness does.
import { loadMap } from '../../src/sim/map';
import { Match } from '../../src/sim/sim';
import { MatchRecorder } from '../../src/replay/record';
import { ReplayWriter } from '../../src/replay/writer';
import type { Command, MapFile } from '../../src/sim/types';
import { BASIC, wasmOf } from '../helpers';

export const SIGNAL_MAP: MapFile = {
  name: 'signals', width: 24, height: 12, rows: Array.from({ length: 12 }, (_r, y) => (y === 2 ? '.'.repeat(10) + '#~' + '.'.repeat(12) : '.'.repeat(24))),
  deposits: [{ x: 6, y: 9, kind: 'ore', amount: 50 }, { x: 15, y: 2, kind: 'crystal', amount: 80 }],
  sites: [{ x: 3, y: 5 }, { x: 20, y: 6 }],
};
// 60 ore and 20 hit points, which the analyst's tests count on (build ticks, stores, hit points): no armour, a bigger hold.
const PARTS = { ...BASIC, armour: 0, cargo: 2 };
export const CHANNEL = 2, WORD = 0xbeef;
/** Walks east for good once it hears a word; keeps the first byte a bot hands it, in a variable and in memory. */
export const LISTENER = `let heard: i32 = 0; let touched: i32 = 0; listen(${CHANNEL});
export function tick(): void {
  if (radioCount() > 0) heard = radioWord(0);
  if (touchCount() > 0) { touched = touchByte(0, 0); store<u8>(40000, <u8>touched); logi(7, touched); }
  if (heard != 0) move(E);
}`;
/** At its 10th tick hands [42] to a friendly bot beside it; at its 20th sends WORD. Keeps what its base tells it. */
export const CALLER = `let age: i32 = 0; let told: i32 = 0; const MSG: StaticArray<u8> = [42];
export function tick(): void {
  age++;
  if (touchCount() > 0) { told = touchByte(0, 0); logi(8, told); }
  if (age == 10) { const n = scan(); for (let i = 0; i < n; i++) if (seenKind(i) == BOT && seenFaction(i) == faction()) { touchSendBytes(seenId(i), MSG); break; } }
  if (age == 20) transmit(${CHANNEL}, ${WORD}, 6);
}`;
/** The tick at which the first faction's agent has its base touch-send [9] to the caller. */
export const ORDER_TICK = 90;

export async function signalMatch(ticks = 140): Promise<Uint8Array> {
  const m = new Match({ map: loadMap(SIGNAL_MAP, 2), seed: 11, factions: [{ name: 'red', site: 0 }, { name: 'blue', site: 1 }], rules: { tickCap: ticks, hashInterval: 20, turret: { range: 0, damage: 0, every: 1 }, spawn: 'middle' } }); // recorded as before the base gun and spawning away from the middle
  const w = new ReplayWriter(), rec = new MatchRecorder(w, m);
  rec.header(SIGNAL_MAP, 11, [{ name: 'red', site: 0, model: 'scripted' }, { name: 'blue', site: 1, model: 'scripted' }]);
  const listener = m.registerDesign({ faction: 0, name: 'listener', kind: 'bot', parts: PARTS, source: LISTENER, wasm: await wasmOf(LISTENER) });
  const caller = m.registerDesign({ faction: 0, name: 'caller', kind: 'bot', parts: PARTS, source: CALLER, wasm: await wasmOf(CALLER) });
  rec.design(listener); rec.design(caller);
  const order = (commands: Command[]) => { rec.commands(commands); for (const r of m.apply(commands)) if (!r.ok) throw new Error(r.error); };
  order([{ t: 'build', faction: 0, designId: listener }, { t: 'build', faction: 0, designId: caller }]);
  let callerId = 0;
  while (!m.finished()) {
    if (m.state.tick === ORDER_TICK) order([{ t: 'touch', faction: 0, unitId: callerId, message: [9] }]);
    const r = m.tick();
    rec.tick(r);
    for (const e of r.ev) if (e.type === 'built' && e.designId === caller) callerId = e.id!;
  }
  rec.end();
  return w.bytes();
}
