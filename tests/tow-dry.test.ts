// Towing bots that are out of fuel ("dry"), as well as wrecks. Design 4.2.
import { describe, it, expect } from 'vitest';
import { world, open, addDesign, run, logsOf, tell, wasmOf, IDLE, BASIC } from './helpers';
import { designCost, RULES } from '../src/config';
import { loadMap } from '../src/sim/map';
import { Match } from '../src/sim/sim';
import { ReplayWriter } from '../src/replay/writer';
import { MatchRecorder } from '../src/replay/record';
import { parseReplay } from '../src/replay/reader';
import { verifyReplay } from '../src/replay/verify';
import type { MapFile, Command } from '../src/sim/types';

const SCRAP = (parts = BASIC) => Math.floor((designCost(parts) * RULES.scrapPct) / 100);

/** Hitch the first bot in sight that matches `cond`; once hitched, do `then`. */
const TUG = (cond: string, then = '') =>
  `export function tick(): void { if (towing() != 0) { ${then} return; } const n = scan(); for (let i = 0; i < n; i++) { if (seenKind(i) == BOT && ${cond}) { tow(seenId(i)); return; } } }`;
const THEIRS = 'seenFaction(i) != faction()';
const OURS = 'seenFaction(i) == faction()';

describe('hitching a dry bot', () => {
  it('needs the bot to be out of fuel, beside the tug, and the tug to have a hitch', async () => {
    const m = world(open(16, 9), { sites: [{ x: 1, y: 1 }, { x: 14, y: 7 }] });
    const tug = m.spawn(0, await addDesign(m, 0, TUG(THEIRS), { hitch: 1 }), 5, 4);
    const noHitch = m.spawn(0, await addDesign(m, 0, TUG(THEIRS) + ' ', { hitch: 0 }), 9, 4);
    const v = m.spawn(1, await addDesign(m, 1, IDLE), 6, 4);   // beside both tugs' sight, beside the first one
    m.spawn(1, await addDesign(m, 1, IDLE), 7, 6, 0); // dry, but two cells from the tug
    run(m, 2);
    expect(tug.towing).toBe(0);                 // v still has fuel
    v.fuel = 0;
    const rec = run(m, 1)[0];
    expect(tug.towing).toBe(v.id);
    expect(rec.units.find((r) => r[0] === tug.id)![10]).toBe(v.id); // the record's towing column
    expect(noHitch.towing).toBe(0);
    expect(m.state.units.filter((u) => u.towing !== 0).map((u) => u.id)).toEqual([tug.id]);
  });

  it('towing() names the bot; a bot already under tow or towing something cannot be hitched, and one under tow cannot hitch', async () => {
    const m = world(open(16, 9), { sites: [{ x: 1, y: 1 }, { x: 14, y: 7 }] });
    const READ = `export function tick(): void { logi(1, towing()); if (towing() != 0) return; const n = scan(); for (let i = 0; i < n; i++) { if (seenKind(i) == BOT && seenFaction(i) != faction()) { tow(seenId(i)); return; } } }`;
    const a = m.spawn(0, await addDesign(m, 0, READ, { hitch: 1 }), 5, 4);
    const b = m.spawn(1, await addDesign(m, 1, TUG(THEIRS), { hitch: 1 }), 6, 4, 0); // dry, and has a hitch of its own
    run(m, 1);
    const tower = a, towed = b;
    expect(tower.towing).toBe(towed.id);
    expect(towed.towing).toBe(0);         // b tried to hitch a, which had fuel
    tower.fuel = 0;                         // now both are dry: still b cannot hitch a, nor anyone else either of them
    const c = m.spawn(1, await addDesign(m, 1, TUG(THEIRS), { hitch: 1 }), 5, 5); // beside both
    const d = m.spawn(0, await addDesign(m, 0, TUG(THEIRS) + ' ', { hitch: 1 }), 6, 5);
    const recs = run(m, 3);
    expect(tower.towing).toBe(towed.id);
    expect(towed.towing).toBe(0);
    expect(logsOf(recs, a.id)).toEqual([`1: ${b.id}`, `1: ${b.id}`, `1: ${b.id}`]);
    // c and d found nothing they could take: the dry pair are hitched to each other.
    expect([c.towing, d.towing]).toEqual([0, 0]);
  });
});

describe('a dry bot under tow', () => {
  it('follows into the cell its tug left, at tow speed; keeps thinking at the dry budget; ignores its own moves even once fuelled', async () => {
    const m = world(open(20, 9), { sites: [{ x: 1, y: 1 }, { x: 18, y: 7 }] });
    const tug = m.spawn(0, await addDesign(m, 0, TUG(THEIRS, 'move(E);'), { hitch: 1, drive: 3 }), 5, 4);
    const v = m.spawn(1, await addDesign(m, 1, `export function tick(): void { logi(1, stepsLeft()); move(W); }`), 4, 3, 0); // diagonal to it
    const IDLE_ID = await addDesign(m, 1, IDLE);
    run(m, 1);
    expect(tug.towing).toBe(v.id);
    const x0 = tug.x;
    const recs = run(m, 8);
    expect(tug.x - x0).toBe(4);               // drive 3 moves every tick; towing halves that
    expect([v.x, v.y]).toEqual([tug.x - 1, tug.y]);
    const dry = Math.floor((2000 * RULES.dryStepsPct) / 100);
    const left = logsOf(recs, v.id).map((l) => Number(l.split(': ')[1]));
    expect(left.length).toBe(8);
    for (const n of left) expect(n).toBeLessThanOrEqual(dry);
    // Its old cell is free again.
    expect(() => m.spawn(1, IDLE_ID, 4, 3)).not.toThrow();
    // Fuel while hitched (a tank transfer, solar): still hitched, and its own move(W) still does nothing.
    v.fuel = 30;
    run(m, 6);
    expect(tug.towing).toBe(v.id);
    expect([v.x, v.y]).toEqual([tug.x - 1, tug.y]);
    expect(v.fuel).toBe(30);
  });

  it('released in the open, it stays where it is and is nobody\'s', async () => {
    const m = world(open(20, 9), { sites: [{ x: 1, y: 1 }, { x: 18, y: 7 }] });
    const tug = m.spawn(0, await addDesign(m, 0, TUG(THEIRS, 'release();'), { hitch: 1 }), 8, 4);
    const v = m.spawn(1, await addDesign(m, 1, IDLE), 9, 4, 0);
    run(m, 1);
    expect(tug.towing).toBe(v.id);
    run(m, 1);
    expect(tug.towing).toBe(0);
    expect(m.unit(v.id)).toBe(v);
    expect([v.x, v.y, v.faction]).toEqual([9, 4, 1]);
    expect(m.state.factions.flatMap((f) => f.captures)).toEqual([]);
  });
});

describe('a dry bot released beside another faction\'s base', () => {
  const SECRET = `let secret: i32 = 0; export function tick(): void { if (secret == 0) secret = 0x5EC2E7; listen(secret & 7); }`;
  async function haul(antenna: number) {
    const m = world(open(16, 9), { sites: [{ x: 1, y: 1 }, { x: 14, y: 7 }] });
    const base1 = m.unit(m.state.factions[1].baseId)!;
    const victimDesign = await addDesign(m, 0, SECRET, { antenna });
    const v = m.spawn(0, victimDesign, 12, 7);
    run(m, 1);                               // it runs once, sets its secret, and is linked (or not)
    v.fuel = 0; v.ore = 6; v.cargoFuel = 4;
    const tug = m.spawn(1, await addDesign(m, 1, TUG(THEIRS, 'release();'), { hitch: 1 }), 13, 7); // beside the base; v is not
    const ore1 = base1.ore, fuel1 = base1.fuel;
    const recs = run(m, 2);
    return { m, v, tug, base1, ore1, fuel1, recs, victimDesign };
  }

  it('is consumed: the base gets scrap and cargo, its agent a capture, and no wreck is left', async () => {
    const { m, v, tug, base1, ore1, fuel1, recs, victimDesign } = await haul(1);
    expect(m.unit(v.id)).toBeUndefined();
    expect(m.state.wrecks).toEqual([]);
    expect(tug.towing).toBe(0);
    expect(base1.ore).toBe(ore1 + SCRAP() + 6);
    expect(base1.fuel).toBe(fuel1 + 4);
    const cap = m.state.factions[1].captures[0];
    expect(cap).toMatchObject({ id: v.id, fromFaction: 0, designId: victimDesign, partsDesign: victimDesign, firmware: victimDesign });
    expect(cap.globals).toContainEqual(['secret', String(0x5EC2E7)]);
    expect(cap.memory.length).toBe(65536);
    expect(m.state.factions[1].events.some((e) => e.type === 'captured' && e.id === v.id && e.fromFaction === 0)).toBe(true);
    expect(m.memoryOf(v.id)).toBeUndefined();
    // The replay records the truth.
    expect(recs[1].ev).toContainEqual({ type: 'consumed', id: v.id, faction: 1, from: 0, x: 12, y: 7 });
    expect(recs[1].units.some((r) => r[0] === v.id)).toBe(false);
  });

  it('its owner hears only what a death would tell it: "lost" if it was linked', async () => {
    const linked = await haul(3);
    const lostAt = linked.recs[1].t;
    expect(linked.m.state.factions[0].events.filter((e) => e.type !== 'sighted')).toEqual([{ tick: lostAt, type: 'lost', id: linked.v.id, x: 12, y: 7 }]);
    expect(linked.m.state.factions[0].captures).toEqual([]);
    // The same bot shot dead where it stood would have said exactly that.
    const m = world(open(16, 9), { sites: [{ x: 1, y: 1 }, { x: 14, y: 7 }] });
    const v = m.spawn(0, await addDesign(m, 0, IDLE, { antenna: 3 }), 12, 7);
    run(m, 1);
    v.hp = 0;
    const t = run(m, 1)[0].t;
    expect(m.state.factions[0].events.filter((e) => e.type !== 'sighted')).toEqual([{ tick: t, type: 'lost', id: v.id, x: 12, y: 7 }]);

    const unlinked = await haul(0);
    expect(unlinked.m.unit(unlinked.v.id)).toBeUndefined();
    expect(unlinked.m.state.factions[0].events).toEqual([]);
  });

  it('goes to the tug\'s own base when it is beside more than one', async () => {
    // Base 0 at (1,1); base 1 at (3,3); base 2 at (14,7). The tug (faction 1) stands beside both bases 0 and 1.
    const m = world(open(16, 9), { sites: [{ x: 1, y: 1 }, { x: 3, y: 3 }, { x: 14, y: 7 }] });
    const v = m.spawn(2, await addDesign(m, 2, IDLE), 2, 3, 0);  // beside base 1 only... and the tug
    m.spawn(1, await addDesign(m, 1, TUG(THEIRS, 'release();'), { hitch: 1 }), 2, 2);
    run(m, 2);
    expect(m.unit(v.id)).toBeUndefined();
    expect(m.state.factions[1].captures.map((c) => c.id)).toEqual([v.id]);
    expect(m.state.factions[0].captures).toEqual([]);
  });

  it('left beside only its own faction\'s base, it is just let go there', async () => {
    const m = world(open(16, 9), { sites: [{ x: 1, y: 1 }, { x: 14, y: 7 }] });
    const v = m.spawn(0, await addDesign(m, 0, IDLE), 2, 1, 0); // beside its own base
    const tug = m.spawn(1, await addDesign(m, 1, TUG(THEIRS, 'release();'), { hitch: 1 }), 3, 2);
    run(m, 2);
    expect(tug.towing).toBe(0);
    expect(m.unit(v.id)).toBe(v);
    expect(v.faction).toBe(0);
    expect(m.state.factions.flatMap((f) => f.captures)).toEqual([]);
    expect(m.state.factions[0].events.filter((e) => e.type !== 'sighted')).toEqual([]);
  });
});

describe('a dry bot brought home to its own base', () => {
  it('is let go there, docked: it can refuel and drive off; while hitched its moves did nothing', async () => {
    const m = world(open(16, 9), { sites: [{ x: 1, y: 1 }, { x: 14, y: 7 }] });
    const base0 = m.unit(m.state.factions[0].baseId)!;
    const v = m.spawn(0, await addDesign(m, 0, `export function tick(): void { if (now() >= 3) refuel(10); if (fuel() > 0) move(S); }`), 2, 1, 0);
    m.spawn(0, await addDesign(m, 0, `export function tick(): void {
      if (towing() != 0) { if (now() == 5) release(); return; }
      if (now() < 5) { const n = scan(); for (let i = 0; i < n; i++) { if (seenKind(i) == BOT && seenFaction(i) == faction()) { tow(seenId(i)); return; } } } }`, { hitch: 1 }), 3, 2);
    const ore0 = base0.ore;
    run(m, 5);                                 // ticks 0..4: hitched at 0, refuelled at 3 and 4, its move(S) ignored
    expect([v.x, v.y]).toEqual([2, 1]);
    expect(v.fuel).toBe(20);
    run(m, 1);                                 // tick 5: released; it moved before the release, so still nothing
    expect([v.x, v.y]).toEqual([2, 1]);
    run(m, 4);
    expect(v.y).toBeGreaterThan(1);           // free to drive itself
    expect(m.unit(v.id)).toBe(v);
    expect(base0.ore).toBe(ore0);
    expect(m.state.factions[0].captures).toEqual([]);
    expect(m.state.factions[0].events).toEqual([]);
  });
});

describe('when something happens to one end of the tow', () => {
  it('a towed dry bot shot to pieces becomes a wreck that stays hitched and can be delivered', async () => {
    const m = world(open(20, 9), { sites: [{ x: 1, y: 1 }, { x: 18, y: 7 }] });
    const tug = m.spawn(1, await addDesign(m, 1, TUG(THEIRS, 'move(E);'), { hitch: 1, drive: 3 }), 5, 4);
    const v = m.spawn(0, await addDesign(m, 0, IDLE), 4, 4, 0);
    run(m, 3);
    expect(tug.towing).toBe(v.id);
    v.hp = 0;
    const rec = run(m, 1)[0];
    expect(m.unit(v.id)).toBeUndefined();
    expect(rec.ev.some((e) => e.type === 'died' && e.id === v.id)).toBe(true);
    const w = m.state.wrecks.find((x) => x.id === v.id)!;
    expect(w.carriedBy).toBe(tug.id);
    expect([w.x, w.y]).toEqual([tug.x, tug.y]);
    expect(tug.towing).toBe(v.id);
    expect(rec.wrecks).toContainEqual([v.id, tug.x, tug.y, 0, tug.id]);
    run(m, 4);
    expect([w.x, w.y]).toEqual([tug.x, tug.y]);   // it goes where the tug goes, as any wreck under tow
  });

  it('a tug destroyed leaves the dry bot free for another to hitch', async () => {
    const m = world(open(20, 9), { sites: [{ x: 1, y: 1 }, { x: 18, y: 7 }] });
    const tug = m.spawn(1, await addDesign(m, 1, TUG(THEIRS), { hitch: 1 }), 5, 4);
    const v = m.spawn(0, await addDesign(m, 0, IDLE), 6, 4, 0);
    run(m, 1);
    expect(tug.towing).toBe(v.id);
    tug.hp = 0;
    run(m, 1);
    expect(m.unit(v.id)).toBe(v);
    const tug2 = m.spawn(1, await addDesign(m, 1, TUG(THEIRS) + ' ', { hitch: 1 }), 7, 4);
    run(m, 1);
    expect(tug2.towing).toBe(v.id);
  });

  it('a towed bot scrapped by its own base frees the tug', async () => {
    const m = world(open(16, 9), { sites: [{ x: 1, y: 1 }, { x: 14, y: 7 }] });
    const tug = m.spawn(1, await addDesign(m, 1, TUG(THEIRS), { hitch: 1 }), 3, 2);
    const v = m.spawn(0, await addDesign(m, 0, IDLE), 2, 2, 0);
    run(m, 1);
    expect(tug.towing).toBe(v.id);
    expect(m.apply([{ t: 'scrap', faction: 0, unitId: v.id }])[0]).toEqual({ ok: true });
    expect(tug.towing).toBe(0);
    const rec = run(m, 1)[0];
    expect(rec.units.find((r) => r[0] === tug.id)![10]).toBe(0);
  });

  it('a tug scrapped while towing a dry bot leaves it where it is', async () => {
    const m = world(open(16, 9), { sites: [{ x: 1, y: 1 }, { x: 14, y: 7 }] });
    const tug = m.spawn(0, await addDesign(m, 0, TUG(THEIRS), { hitch: 1 }), 2, 2);
    const v = m.spawn(1, await addDesign(m, 1, IDLE), 3, 3, 0);
    run(m, 1);
    expect(tug.towing).toBe(v.id);
    m.apply([{ t: 'scrap', faction: 0, unitId: tug.id }]);
    run(m, 1);
    expect([m.unit(v.id)?.x, m.unit(v.id)?.y]).toEqual([3, 3]);
    expect(m.state.factions[0].captures).toEqual([]);
  });
});

describe('dry-bot towing is fair and replayable', () => {
  // The tug finds a bot of another faction, waits beside it until it runs dry, tows it home and lets it go at its base.
  const HAULER = `let gx: i32 = -1; let gy: i32 = -1;
export function tick(): void {
  if (touchCount() > 0) { gx = touchByte(0, 0); gy = touchByte(0, 1); }
  if (towing() != 0) {
    if (abs(posX() - baseX()) <= 1 && abs(posY() - baseY()) <= 1) { release(); return; }
    const d = pathDir(baseX(), baseY()); if (d >= 0) move(d); return;
  }
  const n = scan();
  for (let i = 0; i < n; i++) {
    if (seenKind(i) != BOT || seenFaction(i) == faction()) continue;
    if (abs(seenX(i) - posX()) <= 1 && abs(seenY(i) - posY()) <= 1) { tow(seenId(i)); return; }
    const d = pathDir(seenX(i), seenY(i)); if (d >= 0) move(d); return;
  }
  const d = pathDir(gx, gy); if (d >= 0) move(d);
}`;
  // Walks out a few steps, then burns its tank on the radio until it is dry.
  const RUNNER = `export function tick(): void { if (now() < 12) { move(E); return; } if (fuel() >= 34) transmit(0, 1, 40); else transmit(0, 1, 1); }`;

  it('plays the same, turned a quarter turn', async () => {
    const size = 15;
    const turn = (p: { x: number; y: number }, k: number) => { let { x, y } = p; for (let i = 0; i < k; i++) [x, y] = [size - 1 - y, x]; return { x, y }; };
    const play = async (k: number) => {
      const sites = [{ x: 2, y: 7 }, { x: 12, y: 7 }].map((p) => turn(p, k));
      const m = world(open(size, size), { sites, rules: { stepsPerFuel: 1e12 } });
      const r0 = turn({ x: 5, y: 6 }, k);
      const runner = m.spawn(0, await addDesign(m, 0, IDLE, { antenna: 3 }), r0.x, r0.y, 0);
      const t0 = turn({ x: 9, y: 9 }, k);
      const target = turn({ x: 4, y: 7 }, k);
      const tug = tell(m, m.spawn(1, await addDesign(m, 1, HAULER, { hitch: 1, drive: 2, sensor: 2 }), t0.x, t0.y), [target.x, target.y]);
      return { m, runner, tug };
    };
    const a = await play(0), b = await play(1);
    const units = (m: Match, k: number) => m.state.units.map((u) => { const p = turn(u, k); return `${u.id} f${u.faction} ${p.x},${p.y} fuel${u.fuel} tow${u.towing}`; }).sort();
    let hitched = false;
    for (let t = 0; t < 200; t++) {
      a.m.tick(); b.m.tick();
      hitched ||= a.tug.towing !== 0;
      expect(units(b.m, 0), `tick ${t}`).toEqual(units(a.m, 1));
    }
    expect(hitched).toBe(true);
    expect(a.m.unit(a.runner.id)).toBeUndefined();
    expect(a.m.state.factions[1].captures.map((c) => c.id)).toEqual([a.runner.id]);
    expect(b.m.state.factions[1].captures.map((c) => c.id)).toEqual([b.runner.id]);
  });

  it('a match with a dry bot hauled off records and verifies', async () => {
    const MAP: MapFile = { name: 'haul', width: 30, height: 10, rows: open(30, 10), deposits: [], sites: [{ x: 2, y: 5 }, { x: 27, y: 5 }] };
    const m = new Match({ map: loadMap(MAP, 2), seed: 7, factions: [{ name: 'a', site: 0 }, { name: 'b', site: 1 }], rules: { memKeyframe: 100 } });
    const w = new ReplayWriter();
    const r = new MatchRecorder(w, m);
    r.header(MAP, 7, [{ name: 'a', site: 0, model: 'scripted' }, { name: 'b', site: 1, model: 'scripted' }]);
    r.design(m.registerDesign({ faction: 0, name: 'runner', kind: 'bot', parts: { ...BASIC, antenna: 3 }, source: RUNNER, wasm: await wasmOf(RUNNER) }));
    r.design(m.registerDesign({ faction: 1, name: 'hauler', kind: 'bot', parts: { ...BASIC, hitch: 1, drive: 2, sensor: 2 }, source: HAULER, wasm: await wasmOf(HAULER) }));
    const cmds: Command[] = [{ t: 'build', faction: 0, designId: 0 }, { t: 'build', faction: 1, designId: 1, message: [4, 5] }];
    r.commands(cmds);
    m.apply(cmds);
    for (let i = 0; i < 400; i++) r.tick(m.tick());
    r.end();
    const replay = parseReplay(w.bytes());
    const runnerId = replay.ticks.flatMap((t) => t.ev).find((e) => e.type === 'built' && e.faction === 0)!.id!;
    expect(replay.ticks.some((t) => t.units.some((u) => u[10] === runnerId))).toBe(true);   // someone towed it
    expect(replay.ticks.flatMap((t) => t.ev)).toContainEqual(expect.objectContaining({ type: 'consumed', id: runnerId, faction: 1, from: 0 }));
    expect(m.state.factions[1].captures.map((c) => c.id)).toEqual([runnerId]);
    expect(m.state.factions[0].events.filter((e) => e.type === 'lost').map((e) => e.id)).toEqual([runnerId]);
    expect(await verifyReplay(replay)).toMatchObject({ ok: true });
  });
});

describe('towing with simultaneous moves', () => {
  it('the hauled bot takes the cell its tug left, even when another bot wants it, and pays nothing', async () => {
    const m = world(open(16, 9), { sites: [{ x: 1, y: 1 }, { x: 14, y: 7 }] });
    // Tug at (6,4) hitches the dry bot at (5,4), then heads east. A bystander at (6,5) tries to step north into (6,4).
    const tug = m.spawn(0, await addDesign(m, 0, TUG(THEIRS, 'move(E);'), { hitch: 1 }), 6, 4);
    const v = m.spawn(1, await addDesign(m, 1, IDLE), 5, 4, 0);
    const by = m.spawn(0, await addDesign(m, 0, `export function tick(): void { if (towing() == 0) move(N); }`), 6, 5);
    run(m, 1);
    expect(tug.towing).toBe(v.id);
    run(m, 1);
    expect([tug.x, tug.y]).toEqual([7, 4]);
    expect([v.x, v.y]).toEqual([6, 4]);
    expect([by.x, by.y]).toEqual([6, 5]);
    expect(v.fuel).toBe(0);
    expect(tug.cooldown).toBe(BASIC_MOVE * RULES.towSlowdown);
  });
});
const BASIC_MOVE = 3; // moveEvery of a level-1 drive
