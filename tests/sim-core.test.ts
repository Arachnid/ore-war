import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { world, open, addDesign, run, logsOf, tell, IDLE, BASIC } from './helpers';
import { designCost, designCrystal, designStats, PARTS, RULES, txCost } from '../src/config';

const FIND = (kind: string, cond: string, act: string) =>
  `export function tick(): void { const n = scan(); for (let i = 0; i < n; i++) { if (seenKind(i) == ${kind} && ${cond}) { ${act} return; } } }`;

describe('factory', () => {
  it('spends ore, takes build time, and delivers a charged bot next to the base', async () => {
    const m = world(open(12, 12));
    const d = await addDesign(m, 0, IDLE);
    const cost = designCost(BASIC);
    const base = m.unit(m.state.factions[0].baseId)!;
    const ore0 = base.ore, crystal0 = base.crystal;
    expect(m.apply([{ t: 'build', faction: 0, designId: d }])[0].ok).toBe(true);
    run(m, 1);
    expect(base.ore).toBe(ore0 - cost);
    const ticks = Math.ceil(cost / RULES.buildRate);
    run(m, ticks - 2);
    expect(m.state.units.filter((u) => u.kind === 'bot').length).toBe(0);
    run(m, 2);
    const bots = m.state.units.filter((u) => u.kind === 'bot');
    expect(bots.length).toBe(1);
    expect(Math.max(Math.abs(bots[0].x - base.x), Math.abs(bots[0].y - base.y))).toBe(1);
    expect(m.chargeOf(bots[0])).toBeGreaterThan(designStats(BASIC).battery - 3);
    expect(base.crystal).toBe(crystal0); // a design with no top-level part takes no crystal
  });
  it('a design with top-level parts takes crystal with its ore, waits while the store is short, and gives both back when cancelled', async () => {
    const m = world(open(12, 12));
    const parts = { ...BASIC, weapon: 2, armour: 2 };
    const d = await addDesign(m, 0, IDLE, parts);
    const need = designCrystal(parts);
    expect(need).toBe(PARTS.weapon.crystal[2] + PARTS.armour.crystal[2]);
    expect(designCrystal(BASIC)).toBe(0);
    const base = m.unit(m.state.factions[0].baseId)!;
    base.ore = 1000; base.crystal = need - 1;
    m.apply([{ t: 'build', faction: 0, designId: d }]);
    run(m, 5);
    expect([base.ore, base.crystal]).toEqual([1000, need - 1]);       // nothing taken: it waits
    expect(m.state.factions[0].queue[0].started).toBe(false);
    base.crystal = need + 5;
    run(m, 1);
    expect([base.ore, base.crystal]).toEqual([1000 - designCost(parts), 5]);
    expect(m.apply([{ t: 'cancel', faction: 0, index: 0 }])[0].ok).toBe(true);
    expect([base.ore, base.crystal]).toEqual([1000, need + 5]);
  });
  it('delivers the bot on the same side of the base, relative to the middle of the map, whichever way the map is turned', async () => {
    const sites = [{ x: 3, y: 3 }, { x: 9, y: 3 }, { x: 9, y: 9 }, { x: 3, y: 9 }]; // each a quarter turn on from the last
    const m = world(open(13, 13), { sites });
    for (let f = 0; f < 4; f++) m.apply([{ t: 'build', faction: f, designId: await addDesign(m, f, IDLE) }]);
    run(m, Math.ceil(designCost(BASIC) / RULES.buildRate) + 2);
    const offsets = sites.map((site, f) => {
      const bot = m.state.units.find((u) => u.kind === 'bot' && u.faction === f)!;
      let dx = bot.x - site.x, dy = bot.y - site.y;
      for (let i = 0; i < f; i++) [dx, dy] = [dy, -dx];   // turn it back
      return `${dx},${dy}`;
    });
    expect(offsets).toEqual(Array(4).fill(offsets[0]));
    expect(['-1,0', '0,-1']).toContain(offsets[0]); // beside the base, on a side facing away from the middle
  });
  it('rejects building an unknown design or another faction\'s design', async () => {
    const m = world(open(12, 12));
    const d = await addDesign(m, 1, IDLE);
    expect(m.apply([{ t: 'build', faction: 0, designId: 99 }])[0].ok).toBe(false);
    expect(m.apply([{ t: 'build', faction: 0, designId: d }])[0].error).toMatch(/design/);
  });
  it('waits when the base cannot afford the next build', async () => {
    const m = world(open(12, 12));
    const d = await addDesign(m, 0, IDLE);
    m.unit(m.state.factions[0].baseId)!.ore = 3;
    m.apply([{ t: 'build', faction: 0, designId: d }]);
    run(m, 60);
    expect(m.state.units.filter((u) => u.kind === 'bot').length).toBe(0);
    expect(m.state.factions[0].queue.length).toBe(1);
  });
});

describe('movement', () => {
  const EAST = `export function tick(): void { move(E); }`;
  it('moves at the drive\'s speed and pays for each step', async () => {
    const m = world(open(20, 12));
    const d = await addDesign(m, 0, EAST);
    const b = m.spawn(0, d, 3, 6);
    m.setCharge(b, 400);
    run(m, 9);
    expect(b.x).toBe(6); // drive 1 moves every 3rd tick
    const spent = 400 + 9 * PARTS.plant.watts[1] - m.chargeOf(b);
    expect(spent).toBeGreaterThanOrEqual(3 * RULES.moveEnergy);
    expect(spent).toBeLessThan(3 * RULES.moveEnergy + 5); // the program's few steps
    m.setCharge(b, 600);
    const fast = m.spawn(0, await addDesign(m, 0, EAST, { drive: 3 }), 3, 8);
    run(m, 5);
    expect(fast.x).toBe(8);
  });
  it('is blocked by walls, deposits, other units and the map edge', async () => {
    const m = world(['..........', '..........', '....#.....', '..........', '..........', '..........', '..........', '..........'], {
      deposits: [{ x: 4, y: 3, kind: 'ore', amount: 50 }], sites: [{ x: 0, y: 0 }, { x: 9, y: 7 }] });
    const d = await addDesign(m, 0, EAST, { drive: 3 });
    const a = m.spawn(0, d, 3, 2), b = m.spawn(0, d, 3, 3), c = m.spawn(0, d, 2, 5), blocker = m.spawn(0, await addDesign(m, 0, IDLE), 3, 5), e = m.spawn(0, d, 9, 6);
    run(m, 4);
    expect([a.x, b.x, c.x, blocker.x, e.x]).toEqual([3, 3, 2, 3, 9]);
  });
  it('crystal is mined, carried home and stored like ore, and the deposit is gone when it is mined out', async () => {
    const m = world(open(30, 10), { sites: [{ x: 3, y: 5 }, { x: 27, y: 5 }], deposits: [{ x: 12, y: 5, kind: 'crystal', amount: 100 }] });
    const base = m.unit(m.state.factions[0].baseId)!;
    const store = base.crystal;
    const src = `export function tick(): void {
      const bx = baseX(), by = baseY();
      let baseId = 0; let there = false;
      const n = scan();
      for (let i = 0; i < n; i++) {
        if (seenKind(i) == BASE && seenFaction(i) == faction()) baseId = seenId(i);
        if (seenKind(i) == CRYSTAL) there = true;
      }
      const atIt = posX() == 11 && posY() == 5;
      if (cargoCrystal() > 0 && (cargoFree() == 0 || (atIt && !there) || !atIt)) {
        if (baseId != 0 && abs(bx - posX()) <= 1 && abs(by - posY()) <= 1) transfer(baseId, CRYSTAL, cargoCrystal());
        else { const d = pathDir(bx, by); if (d >= 0) move(d); }
      } else if (atIt) mine(E);
      else { const d = pathDir(11, 5); if (d >= 0) move(d); }
    }`;
    const d = await addDesign(m, 0, src, { plant: 2, cargo: 3, sensor: 2 });
    m.spawn(0, d, 5, 5);
    run(m, 400);
    expect(m.state.deposits).toEqual([]);
    expect(base.crystal).toBe(store + 100);
  });
  it('thinking draws from the battery, a watt-tick for every stepsPerWt steps', async () => {
    const m = world(open(20, 12));
    const src = `export function tick(): void { let s = 0; for (let i = 0; i < 300; i++) s += i; listen(s & 7); }`;
    const b = m.spawn(0, await addDesign(m, 0, src, { cpu: 2 }), 3, 6);
    m.setCharge(b, 0);
    const recs = run(m, 20);
    const steps = recs.reduce((a, r) => a + (r.steps.find((s) => s[0] === b.id)?.[1] ?? 0), 0);
    expect(steps).toBeGreaterThan(20 * RULES.stepsPerWt);
    const spent = 20 * PARTS.plant.watts[1] - m.chargeOf(b);
    expect(Math.abs(spent - steps / RULES.stepsPerWt)).toBeLessThanOrEqual(1);
  });
});

describe('terrain', () => {
  const SHOOT = FIND('BOT', 'seenFaction(i) != faction()', 'fire(seenId(i));');
  it('water stops a bot but not its sight or its shots; a mountain stops all three', async () => {
    const rows = open(24, 8);
    rows[1] = '....~...................'; rows[5] = '....#...................';
    const m = world(rows, { sites: [{ x: 0, y: 7 }, { x: 23, y: 7 }] });
    const gun = await addDesign(m, 0, SHOOT, { weapon: 1, sensor: 3 });
    const idle = await addDesign(m, 1, IDLE, { armour: 3 });
    m.spawn(0, gun, 3, 1); const overWater = m.spawn(1, idle, 5, 1);
    m.spawn(0, gun, 3, 5); const behindRock = m.spawn(1, idle, 5, 5);
    const hp = overWater.hp;
    run(m, 1);
    expect(overWater.hp).toBe(hp - 5);
    expect(behindRock.hp).toBe(hp);
    const walker = m.spawn(0, await addDesign(m, 0, `export function tick(): void { move(E); }`), 3, 2);
    rows[2] = '....~...................';
    const m2 = world(rows, { sites: [{ x: 0, y: 7 }, { x: 23, y: 7 }] });
    const stuck = m2.spawn(0, await addDesign(m2, 0, `export function tick(): void { move(E); }`), 3, 2);
    run(m, 6); run(m2, 6);
    expect(walker.x).toBe(5);
    expect(stuck.x).toBe(3);
  });
  it('pathDir goes round water, and terrain() tells water from mountain', async () => {
    const rows = open(12, 8);
    rows[2] = '....~.......'; rows[3] = '....~.......'; rows[4] = '....~.......';
    rows[6] = '.........#..';
    const m = world(rows, { sites: [{ x: 0, y: 7 }, { x: 11, y: 7 }] });
    const d = await addDesign(m, 0, `export function tick(): void {
      if (now() == 0) { logi(1, terrain(4, 3)); logi(2, terrain(9, 6)); logi(3, terrain(0, 0)); logi(4, terrain(-1, 0)); }
      const d = pathDir(8, 3); if (d >= 0) move(d); }`, { drive: 3 });
    const b = m.spawn(0, d, 2, 3);
    m.teach(b.id);                                         // as if it had the whole map from its base
    const recs = run(m, 30);
    expect(logsOf(recs, b.id)).toEqual(['1: 3', '2: 1', '3: 0', '4: 2']);
    expect([b.x, b.y]).toEqual([8, 3]);
  });
});

describe('mining and hauling', () => {
  const HOLD = PARTS.cargo.capacity[1];
  it('mining fills cargo and drains the deposit; unloading next to the base credits it', async () => {
    const m = world(open(14, 10), { deposits: [{ x: 8, y: 5, kind: 'ore', amount: HOLD + 2 }, { x: 8, y: 7, kind: 'crystal', amount: 100 }] });
    const miner = m.spawn(0, await addDesign(m, 0, `export function tick(): void { mine(E); }`), 7, 5);
    const second = m.spawn(0, await addDesign(m, 0, `export function tick(): void { mine(E); }`), 7, 7);
    run(m, 1);
    expect(miner.ore).toBe(RULES.mineRate);
    expect(second.cargoCrystal).toBe(RULES.mineRate);
    run(m, 5);
    expect(miner.ore).toBe(HOLD); // a full level-1 hold
    expect(m.state.deposits.find((d) => d.x === 8 && d.y === 5)!.amount).toBe(2);
    const base = m.unit(m.state.factions[0].baseId)!;
    const hauler = m.spawn(0, await addDesign(m, 0, FIND('BASE', 'seenFaction(i) == faction()', 'transfer(seenId(i), ORE, 100);')), base.x + 1, base.y);
    hauler.ore = 7;
    const ore0 = base.ore;
    run(m, 1);
    expect(hauler.ore).toBe(0);
    expect(base.ore).toBe(ore0 + 7);
  });
  it('a deposit that runs out disappears and stops blocking', async () => {
    const m = world(open(14, 10), { deposits: [{ x: 8, y: 5, kind: 'ore', amount: 5 }] });
    m.spawn(0, await addDesign(m, 0, `export function tick(): void { mine(E); }`), 7, 5);
    run(m, 1);
    expect(m.state.deposits.length).toBe(0);
  });
});

describe('combat and wrecks', () => {
  const SHOOT = FIND('BOT', 'seenFaction(i) != faction()', 'fire(seenId(i));');
  it('weapons need range and a clear line', async () => {
    const rows = open(24, 8); rows[3] = '.............#..........';
    const m = world(rows, { sites: [{ x: 0, y: 0 }, { x: 23, y: 7 }] });
    const gun = await addDesign(m, 0, SHOOT, { weapon: 1, sensor: 3 });
    const idle = await addDesign(m, 1, IDLE, { armour: 3 });
    m.spawn(0, gun, 3, 1); const near = m.spawn(1, idle, 5, 1);
    m.spawn(0, gun, 12, 3); const hidden = m.spawn(1, idle, 14, 3);
    m.spawn(0, gun, 19, 6); const far = m.spawn(1, idle, 22, 6);
    const hp = near.hp;
    const recs = run(m, 1);
    expect(near.hp).toBe(hp - 5);
    expect(hidden.hp).toBe(hp);
    expect(far.hp).toBe(hp);
    expect(recs[0].shots.length).toBe(1);
  });
  it('a bot at zero hit points becomes a wreck that tick and never runs again', async () => {
    const m = world(open(12, 8));
    const gun = await addDesign(m, 0, SHOOT, { weapon: 2, sensor: 3 });
    const chatty = await addDesign(m, 1, `let n: i32 = 0; export function tick(): void { n++; log("alive " + n.toString()); }`, { armour: 0 });
    m.spawn(0, gun, 3, 3); const v = m.spawn(1, chatty, 5, 3);
    v.hp = 5; v.ore = 4;
    const recs = run(m, 4);
    expect(m.unit(v.id)).toBeUndefined();
    expect(logsOf(recs, v.id)).toEqual(['alive 1']);
    const w = m.state.wrecks.find((x) => x.id === v.id)!;
    expect([w.x, w.y, w.faction, w.ore]).toEqual([5, 3, 1, 4]);
    expect(w.memory.length).toBe(65536);
    expect(m.memoryOf(v.id)).toBeUndefined();
    expect(recs[0].ev.some((e) => e.type === 'died' && e.id === v.id)).toBe(true);
  });
  it('a towed wreck delivered to a base is consumed; the base\'s faction gets scrap and a capture; the owner learns nothing', async () => {
    const m = world(open(14, 10));
    const victimDesign = await addDesign(m, 0, `let secret: i32 = 0x5EC2E7; export function tick(): void { listen(secret & 7); }`);
    const base1 = m.unit(m.state.factions[1].baseId)!;
    const v = m.spawn(0, victimDesign, base1.x - 2, base1.y);
    run(m, 1);
    v.hp = 0; v.ore = 6;
    const TOW = `export function tick(): void { if (towing() != 0) { release(); return; } const n = scan(); for (let i = 0; i < n; i++) { if (seenKind(i) == WRECK) { tow(seenId(i)); return; } } }`;
    const tug = m.spawn(1, await addDesign(m, 1, TOW, { hitch: 1 }), base1.x - 1, base1.y);
    const ore1 = base1.ore;
    const recs = run(m, 3);
    expect(m.state.wrecks.length).toBe(0);
    expect(tug.towing).toBe(0);
    expect(base1.ore).toBe(ore1 + Math.floor((designCost(BASIC) * RULES.scrapPct) / 100) + 6);
    const cap = m.state.factions[1].captures[0];
    expect(cap.fromFaction).toBe(0);
    expect(cap.designId).toBe(victimDesign);
    expect(cap.memory.length).toBe(65536);
    // The owner's side of the state holds no trace of the delivery.
    expect(m.state.factions[0].captures.length).toBe(0);
    expect(m.state.factions[0].events.some((e) => e.type === 'delivered' || e.type === 'captured')).toBe(false);
    expect(m.state.factions[1].events.find((e) => e.type === 'captured' && e.id === v.id)).toMatchObject({ ore: base1.ore - ore1, crystal: 0 });
    // The replay still records the truth.
    expect(recs.some((r) => r.ev.some((e) => e.type === 'delivered' && e.id === v.id && e.faction === 1))).toBe(true);
  });
  it('a capture carries the program\'s variables, so what a bot copied from a message is read with them', async () => {
    const m = world(open(14, 10));
    const victimDesign = await addDesign(m, 0, `let secret: i32 = 0; let post: i32 = 0; export function tick(): void { if (secret == 0) secret = 0x5EC2E7; if (touchCount() > 0) post = touchByte(0, 0); listen((secret + post) & 7); }`);
    const base1 = m.unit(m.state.factions[1].baseId)!;
    const v = tell(m, m.spawn(0, victimDesign, base1.x - 2, base1.y), [9, 8, 7]);
    run(m, 1);
    v.hp = 0;
    const TOW = `export function tick(): void { if (towing() != 0) { release(); return; } const n = scan(); for (let i = 0; i < n; i++) { if (seenKind(i) == WRECK) { tow(seenId(i)); return; } } }`;
    m.spawn(1, await addDesign(m, 1, TOW, { hitch: 1 }), base1.x - 1, base1.y);
    run(m, 3);
    const cap = m.state.factions[1].captures[0];
    expect(cap.globals).toContainEqual(['secret', String(0x5EC2E7)]);
    expect(cap.globals).toContainEqual(['post', '9']);
    expect(cap.partsDesign).toBe(victimDesign);
  });
  it('towing needs a hitch and slows the bot', async () => {
    const m = world(open(20, 10));
    const v = m.spawn(1, await addDesign(m, 1, IDLE), 4, 5);
    run(m, 1); v.hp = 0; run(m, 1);
    const TOWGO = `export function tick(): void { if (towing() == 0) { const n = scan(); for (let i = 0; i < n; i++) if (seenKind(i) == WRECK) tow(seenId(i)); } move(E); }`;
    const noHitch = m.spawn(0, await addDesign(m, 0, TOWGO, { drive: 3 }), 4, 4);
    run(m, 2);
    expect(noHitch.towing).toBe(0);
    noHitch.hp = 0; run(m, 1); // clear it out of the way (becomes a second wreck at its cell)
    const tug = m.spawn(0, await addDesign(m, 0, TOWGO, { drive: 3, hitch: 1 }), 3, 5);
    run(m, 1);
    expect(tug.towing).not.toBe(0);
    const x0 = tug.x;
    run(m, 8);
    expect(tug.x - x0).toBe(4); // drive 3 moves every tick; towing halves that
    const w = m.state.wrecks.find((x) => x.id === tug.towing)!;
    expect([w.x, w.y]).toEqual([tug.x, tug.y]);
  });
});

describe('touch link', () => {
  const SEND = (n: number) => `const data = new StaticArray<u8>(${n}); export function tick(): void { data[0] = 1; data[1] = 2; data[2] = 3; const n = scan(); for (let i = 0; i < n; i++) if (seenKind(i) == BOT) { touchSendBytes(seenId(i), data); return; } }`;
  const RECV = `export function tick(): void { if (touchCount() > 0) log(touchFrom(0).toString() + " " + touchFaction(0).toString() + " " + touchLen(0).toString() + " " + touchByte(0, 2).toString()); }`;
  it('delivers a private packet next tick with the sender\'s id and faction', async () => {
    const m = world(open(12, 8));
    const s = m.spawn(0, await addDesign(m, 0, SEND(3)), 5, 4);
    const r = m.spawn(1, await addDesign(m, 1, RECV), 6, 4);
    const recs = run(m, 2);
    expect(logsOf([recs[0]], r.id)).toEqual([]);
    expect(logsOf([recs[1]], r.id)).toEqual([`${s.id} 0 3 3`]);
    expect(recs[0].touch).toEqual([[s.id, r.id, 3]]);
  });
  it('refuses packets over 256 bytes and targets that are not adjacent', async () => {
    const m = world(open(12, 8));
    m.spawn(0, await addDesign(m, 0, SEND(300)), 5, 4);
    const r = m.spawn(1, await addDesign(m, 1, RECV), 6, 4);
    m.spawn(0, await addDesign(m, 0, SEND(3)), 2, 6);
    const recs = run(m, 3);
    expect(logsOf(recs, r.id)).toEqual([]);
  });
});

// These tests are about what flashing does; the battery gate (rules.flashMaxCharge) has its own tests below, so here it is off.
const NOGATE = { rules: { flashMaxCharge: 100 } };
describe('flashing', () => {
  // Flashes the nearest bot of another faction and logs what flash() answered; its first log line shows who runs it.
  const VIRUS = `export function tick(): void { logi(1, 7); const n = scan(); for (let i = 0; i < n; i++) if (seenKind(i) == BOT && seenFaction(i) != faction()) { logi(2, flash(seenId(i))); return; } }`;
  const said = (recs: ReturnType<typeof run>, id: number) => logsOf(recs, id).filter((l) => l.startsWith('2:'));
  it('a bot that stays beside another faction\'s bot long enough takes it over: program and side, and nothing else', async () => {
    const m = world(open(12, 8), NOGATE);
    const virus = await addDesign(m, 0, VIRUS), idle = await addDesign(m, 1, IDLE, { armour: 3 });
    const a = m.spawn(0, virus, 5, 4), b = m.spawn(1, idle, 6, 5); // diagonal neighbours
    const hp = b.hp;
    m.setCharge(a, 600);
    const recs = run(m, RULES.flashTicks - 1);
    expect(b.programDesign).toBe(idle);
    recs.push(...run(m, 1));
    expect([b.programDesign, b.believed, b.faction, b.partsDesign, b.hp]).toEqual([virus, virus, 0, idle, hp]);
    expect(m.chargeOf(a)).toBeLessThanOrEqual(600 - RULES.flashTicks * (RULES.flashPower - PARTS.plant.watts[1]));
    expect(said(recs, a.id).slice(0, 2)).toEqual([`2: ${RULES.flashTicks - 1}`, `2: ${RULES.flashTicks - 2}`]);
    expect(recs[recs.length - 1].ev).toContainEqual({ type: 'flashed', id: b.id, faction: 0, from: 1, designId: virus, x: b.x, y: b.y });
    // It sits idle for a moment, then runs the new program from a clean start.
    expect(logsOf(run(m, RULES.reflashTicks + 2), b.id)).toContain('1: 7');
  });
  it('a bot writes the firmware it carries, which need not be the program it runs, and the flashed bot carries it on', async () => {
    const m = world(open(12, 8), NOGATE);
    const boarder = await addDesign(m, 0, VIRUS), worker = await addDesign(m, 0, `export function tick(): void { logi(5, 3); }`);
    const idle = await addDesign(m, 1, IDLE);
    const a = m.spawn(0, boarder, 5, 4, undefined, worker);
    const b = m.spawn(1, idle, 6, 4);
    expect(b.firmware).toBe(idle);   // unless told otherwise, a bot carries its own program
    const recs = run(m, RULES.flashTicks);
    expect([b.faction, b.programDesign, b.believed, b.firmware]).toEqual([0, worker, worker, worker]);
    expect([a.programDesign, a.firmware]).toEqual([boarder, worker]);
    expect(recs[recs.length - 1].ev).toContainEqual({ type: 'flashed', id: b.id, faction: 0, from: 1, designId: worker, x: b.x, y: b.y });
    expect(logsOf(run(m, RULES.reflashTicks + 2), b.id)).toContain('5: 3');
    // What it carries goes into the replay and into its wreck.
    expect(recs[0].units.find((u) => u[0] === a.id)![14]).toBe(worker);
    a.hp = 0; run(m, 1);
    expect(m.state.wrecks.find((w) => w.id === a.id)).toMatchObject({ designId: boarder, firmware: worker });
  });
  it('the base loads the firmware: at the factory, and again whenever it reflashes a docked bot', async () => {
    const m = world(open(12, 8), NOGATE);
    const boarder = await addDesign(m, 0, VIRUS), worker = await addDesign(m, 0, IDLE), other = await addDesign(m, 0, `export function tick(): void { move(N); move(S); }`);
    const theirs = await addDesign(m, 1, IDLE);
    expect(m.apply([{ t: 'build', faction: 0, designId: boarder, firmware: theirs }])[0]).toMatchObject({ ok: false, error: 'no such design' });
    expect(m.apply([{ t: 'build', faction: 0, designId: boarder, firmware: worker }])[0].ok).toBe(true);
    run(m, Math.ceil(designCost(BASIC) / RULES.buildRate) + 2);
    const bot = m.state.units.find((u) => u.kind === 'bot')!;
    expect([bot.programDesign, bot.firmware]).toEqual([boarder, worker]);
    // Reflashing without naming firmware puts the new program in the slot.
    expect(m.apply([{ t: 'reflash', faction: 0, unitId: bot.id, designId: other }])[0].ok).toBe(true);
    expect([bot.programDesign, bot.firmware]).toEqual([other, other]);
    expect(m.apply([{ t: 'reflash', faction: 0, unitId: bot.id, designId: other, firmware: theirs }])[0].ok).toBe(false);
    expect(m.apply([{ t: 'reflash', faction: 0, unitId: bot.id, designId: boarder, firmware: worker }])[0].ok).toBe(true);
    expect([bot.programDesign, bot.firmware]).toEqual([boarder, worker]);
  });
  it('a target that moves off before the count is up keeps its program, and the count starts again', async () => {
    const m = world(open(12, 8), NOGATE);
    const virus = await addDesign(m, 0, VIRUS, { sensor: 2 });
    // It steps off on the last tick before the count is up, and comes back a few ticks later.
    const back = RULES.flashTicks + 5;
    const dodge = await addDesign(m, 1, `export function tick(): void { if (now() == ${RULES.flashTicks - 1}) move(E); if (now() == ${back}) move(W); }`);
    const a = m.spawn(0, virus, 5, 4), b = m.spawn(1, dodge, 6, 4);
    const recs = run(m, back + RULES.flashTicks);
    expect(b.programDesign).toBe(dodge);
    expect(said(recs, a.id)).toContain('2: -1');
    expect(said(recs, a.id).filter((l) => l === `2: ${RULES.flashTicks - 1}`).length).toBe(2);
    run(m, 1);
    expect(b.programDesign).toBe(virus);
  });
  it('is quick: a bot that does not step away the tick it sees a boarder is taken; one as fast that does escapes, until it runs out of room', async () => {
    expect(RULES.flashTicks).toBe(2);
    // The boarder walks at the nearest stranger and flashes it once beside it; the others step directly away from it.
    const BOARD = `export function tick(): void { const n = scan(); for (let i = 0; i < n; i++) if (seenKind(i) == BOT && seenFaction(i) != faction()) {
      const dx = seenX(i) - posX(), dy = seenY(i) - posY();
      if (max(abs(dx), abs(dy)) <= 1) flash(seenId(i)); else if (abs(dx) >= abs(dy)) move(dx > 0 ? E : W); else move(dy > 0 ? S : N);
      return; } }`;
    const FLEE = `export function tick(): void { const n = scan(); for (let i = 0; i < n; i++) if (seenKind(i) == BOT && seenFaction(i) != faction()) {
      const dx = posX() - seenX(i), dy = posY() - seenY(i);
      if (max(abs(dx), abs(dy)) <= 2) { if (abs(dx) >= abs(dy)) move(dx >= 0 ? E : W); else move(dy >= 0 ? S : N); }
      return; } }`;
    const chase = async (target: string, drive: number, from = 18) => {
      const m = world(open(40, 12), { sites: [{ x: 1, y: 1 }, { x: 1, y: 10 }], rules: { flashMaxCharge: 100 } });
      // Plant 2 on both, so that neither runs its battery flat over the chase.
      const boarder = await addDesign(m, 0, BOARD, { drive: 2, plant: 2, sensor: 2 }), them = await addDesign(m, 1, target, { drive, plant: 2, sensor: 2 });
      m.spawn(0, boarder, from - 3, 6);
      const b = m.spawn(1, them, from, 6);
      run(m, 30);
      return b.faction;
    };
    expect(await chase(IDLE, 2)).toBe(0);           // one that is not watching
    expect(await chase(FLEE, 2, 18)).toBe(1);       // as fast, steps off at once, and has room to run
    expect(await chase(FLEE, 2, 36)).toBe(0);       // the same, with its back to the edge of the map
  });
  it('a match plays by the flashing numbers it was started with, so older replays (20 ticks) re-run as recorded', async () => {
    const m = world(open(12, 8), { rules: { flashMaxCharge: 100,  flashTicks: 20, flashPower: 40 } });
    const virus = await addDesign(m, 0, VIRUS), idle = await addDesign(m, 1, IDLE);
    const a = m.spawn(0, virus, 5, 4), b = m.spawn(1, idle, 6, 4);
    const recs = run(m, 19);
    expect(b.faction).toBe(1);
    expect(said(recs, a.id)[0]).toBe('2: 19');
    run(m, 1);
    expect(b.faction).toBe(0);
  });
  it('flash refuses a base and a bot that is not adjacent, and a bot that cannot pay for it does not flash', async () => {
    const m = world(open(12, 8), NOGATE);
    const atBase = await addDesign(m, 0, FIND('BASE', 'true', 'logi(2, flash(seenId(i)));'));
    const b = m.spawn(0, atBase, 2, 1);
    const virus = await addDesign(m, 0, VIRUS, { sensor: 2 }), idle = await addDesign(m, 1, IDLE);
    const far = m.spawn(0, virus, 5, 5), target = m.spawn(1, idle, 8, 5);
    const dry = m.spawn(0, virus, 5, 1, 0), beside = m.spawn(1, idle, 6, 1);
    const recs = run(m, RULES.flashTicks * 5);
    expect(said(recs, b.id)[0]).toBe('2: -1');
    expect(said(recs, far.id)[0]).toBe('2: -1');
    expect([target.programDesign, beside.programDesign]).toEqual([idle, idle]);
  });
  it('two bots flashing each other swap programs', async () => {
    const m = world(open(12, 8), NOGATE);
    const BOTH = (tag: number) => `export function tick(): void { logi(9, ${tag}); const n = scan(); for (let i = 0; i < n; i++) if (seenKind(i) == BOT) { flash(seenId(i)); return; } }`;
    const one = await addDesign(m, 0, BOTH(1)), two = await addDesign(m, 1, BOTH(2));
    const a = m.spawn(0, one, 5, 4), b = m.spawn(1, two, 6, 4);
    run(m, RULES.flashTicks);
    expect([a.programDesign, b.programDesign]).toEqual([two, one]);
    expect([a.faction, b.faction]).toEqual([1, 0]);
  });
  it('a bot taken over answers to its new base, counts as its new owner\'s, and can be taken back', async () => {
    const m = world(open(30, 8), { sites: [{ x: 1, y: 1 }, { x: 28, y: 6 }], rules: { flashMaxCharge: 100 } });
    const HOME = `export function tick(): void { logi(3, baseX()); }`;
    // It boards only in the opening ticks, so that the bot it takes does not go on to board others.
    const virus = await addDesign(m, 0, `export function tick(): void { logi(3, baseX()); if (now() >= ${RULES.flashTicks + 2}) return; const n = scan(); for (let i = 0; i < n; i++) if (seenKind(i) == BOT && seenFaction(i) != faction()) { flash(seenId(i)); return; } }`);
    const a = m.spawn(0, virus, 14, 4), b = m.spawn(1, await addDesign(m, 1, HOME), 15, 4);
    const recs = run(m, RULES.flashTicks + RULES.reflashTicks + 4);
    expect(logsOf(recs, b.id)).toContain('3: 28');
    expect(b.faction).toBe(0);
    expect(logsOf(recs, b.id)).toContain('3: 1');           // its base is now the flasher's
    expect(m.state.units.filter((u) => u.faction === 1 && u.kind === 'bot').length).toBe(0);
    // Its first owner's bots see it as a stranger now, and can do the same in return.
    const back = m.spawn(1, await addDesign(m, 1, `export function tick(): void { const n = scan(); for (let i = 0; i < n; i++) if (seenKind(i) == BOT && seenFaction(i) != faction() && seenId(i) == ${b.id}) { flash(seenId(i)); return; } }`), 16, 4);
    a.hp = 0;
    run(m, RULES.flashTicks + 1);
    expect(b.faction).toBe(1);
    expect(back.faction).toBe(1);
  });
  it('tells the old owner what a death would have told it, and the new owner only if its own bot was in contact', async () => {
    // Bases far apart with short radios: the bots in the middle are out of contact unless we say otherwise.
    const setup = async () => {
      const m = world(open(60, 8), { sites: [{ x: 1, y: 1 }, { x: 58, y: 6 }], rules: { flashMaxCharge: 100,  radio: 'range', base: { ...RULES.base, radioRange: 3 } } });
      const virus = await addDesign(m, 0, `export function tick(): void { const n = scan(); for (let i = 0; i < n; i++) if (seenKind(i) == BOT && seenFaction(i) != faction()) { flash(seenId(i)); return; } }`);
      return { m, virus, idle: await addDesign(m, 1, IDLE) };
    };
    const of = (m: Awaited<ReturnType<typeof setup>>['m'], f: number, type: string) => m.state.factions[f].events.filter((e) => e.type === type);

    // Neither in contact: nobody hears anything.
    let { m, virus, idle } = await setup();
    let b = m.spawn(1, idle, 31, 4);
    m.spawn(0, virus, 30, 4);
    run(m, RULES.flashTicks + 1);
    expect(b.faction).toBe(0);
    expect(of(m, 1, 'lost')).toEqual([]);
    expect(of(m, 0, 'seized')).toEqual([]);

    // The victim was in contact with its base: reported lost, as taken over by flashing, and by whom since the
    // flasher stood in sight.
    ({ m, virus, idle } = await setup());
    b = m.spawn(1, idle, 57, 5);
    m.spawn(0, virus, 56, 4);
    run(m, RULES.flashTicks + 1);
    expect(b.faction).toBe(0);
    expect(of(m, 1, 'lost')).toEqual([{ tick: RULES.flashTicks - 1, type: 'lost', id: b.id, x: 57, y: 5, flashed: true, faction: 0 }]);
    expect(of(m, 0, 'seized')).toEqual([]);

    // The flasher was in contact with its base: its owner hears of the prize.
    ({ m, virus, idle } = await setup());
    b = m.spawn(1, idle, 3, 3);
    const a = m.spawn(0, virus, 2, 2);
    run(m, RULES.flashTicks + 1);
    expect(b.faction).toBe(0);
    expect(of(m, 1, 'lost')).toEqual([]);
    expect(of(m, 0, 'seized')).toEqual([{ tick: RULES.flashTicks - 1, type: 'seized', id: b.id, x: 3, y: 3, fromFaction: 1, by: a.id }]);
  });
  it('a bot flashed by its own side stays as it was in its owner\'s eyes, and nobody is told', async () => {
    const m = world(open(12, 8), NOGATE);
    const patch = await addDesign(m, 0, `export function tick(): void { const n = scan(); for (let i = 0; i < n; i++) if (seenKind(i) == BOT) { flash(seenId(i)); return; } }`);
    const old = await addDesign(m, 0, IDLE);
    m.spawn(0, patch, 2, 2);
    const b = m.spawn(0, old, 3, 3);
    const recs = run(m, RULES.flashTicks);
    expect([b.programDesign, b.believed, b.faction]).toEqual([patch, old, 0]);
    expect(m.state.factions[0].events).toEqual([]);
    expect(recs[recs.length - 1].ev).toContainEqual({ type: 'flashed', id: b.id, faction: 0, from: 0, designId: patch, x: 3, y: 3 });
  });
  it('only a bot whose battery is at most flashMaxCharge percent full can be flashed; flash() says -2 until then', async () => {
    expect(RULES.flashMaxCharge).toBe(50);
    const m = world(open(12, 8));
    const virus = await addDesign(m, 0, VIRUS), idle = await addDesign(m, 1, IDLE);
    const a = m.spawn(0, virus, 5, 4), b = m.spawn(1, idle, 6, 4); // b's battery is full
    const recs = run(m, RULES.flashTicks + 3);
    expect(b.faction).toBe(1);
    expect(said(recs, a.id).every((l) => l === '2: -2')).toBe(true);
    // Drained below the gate (as by firing or running), it is taken.
    m.setCharge(b, 0);
    run(m, RULES.flashTicks + 1);
    expect(b.faction).toBe(0);
  });
  const PATCH = `export function tick(): void { const n = scan(); for (let i = 0; i < n; i++) if (seenKind(i) == BOT && seenFaction(i) == faction()) { logi(2, flash(seenId(i))); return; } }`;
  it('own bots can be flashed at any charge; the gate is for other factions\' bots only', async () => {
    const m = world(open(12, 8));
    const virus = await addDesign(m, 0, PATCH), idle = await addDesign(m, 0, IDLE);
    const a = m.spawn(0, virus, 5, 4), b = m.spawn(0, idle, 6, 4); // b's battery is full
    expect(m.chargeOf(b)).toBe(m.statsOf(b).battery);
    const recs = run(m, RULES.flashTicks);
    expect(said(recs, a.id)).not.toContain('2: -2');
    expect(b.programDesign).toBe(virus);
    expect(recs[recs.length - 1].ev).toContainEqual({ type: 'flashed', id: b.id, faction: 0, from: 0, designId: virus, x: 6, y: 4 });
  });
  it('replays recorded before own bots were spared the gate keep it for every target', async () => {
    const { checkHeader } = await import('../src/replay/reader');
    const h = checkHeader({ k: 'header', version: (await import('../src/replay/format')).REPLAY_VERSION, rules: { flashTicks: 2, flashMaxCharge: 50 } } as never) as unknown as { rules: { flashOwnAnyCharge: boolean } };
    expect(h.rules.flashOwnAnyCharge).toBe(false);
    const m = world(open(12, 8), { rules: { flashOwnAnyCharge: false } });
    const virus = await addDesign(m, 0, PATCH), idle = await addDesign(m, 0, IDLE);
    m.spawn(0, virus, 5, 4); const b = m.spawn(0, idle, 6, 4);
    run(m, RULES.flashTicks + 2);
    expect(b.programDesign).toBe(idle);
  });
  it('seenCharge(i) shows how full a seen bot\'s battery is, as a percentage', async () => {
    const m = world(open(12, 8));
    const look = await addDesign(m, 0, `export function tick(): void { const n = scan(); for (let i = 0; i < n; i++) logi(seenKind(i), seenCharge(i)); }`);
    const idle = await addDesign(m, 1, `export function tick(): void {}`);
    const a = m.spawn(0, look, 5, 4);
    const b = m.spawn(1, idle, 6, 4);
    m.setCharge(b, 150); // a quarter of its 600 Wt
    const said = logsOf(run(m, 1), a.id).filter((l) => l.startsWith('1: ')).map((l) => Number(l.slice(3)));
    expect(said.length).toBe(1);
    expect(said[0]).toBe(Math.ceil(m.chargeOf(b) * 100 / 600));
    expect(said[0]).toBeGreaterThanOrEqual(25);
    expect(said[0]).toBeLessThan(35);
  });
  it('replays recorded before the gate play with any bot flashable', async () => {
    const { checkHeader } = await import('../src/replay/reader');
    const h = checkHeader({ k: 'header', version: (await import('../src/replay/format')).REPLAY_VERSION, rules: { flashTicks: 2 } } as never) as unknown as { rules: { flashMaxCharge: number } };
    expect(h.rules.flashMaxCharge).toBe(100);
  });
});

describe('scrapping', () => {
  it('a base breaks up one of its own docked bots for half its cost and its cargo, and leaves no wreck', async () => {
    const m = world(open(12, 8));
    const base = m.unit(m.state.factions[0].baseId)!;
    const bot = m.spawn(0, await addDesign(m, 0, IDLE), 2, 2);
    bot.ore = 7; bot.cargoCrystal = 5;
    const ore = base.ore, crystal = base.crystal;
    expect(m.apply([{ t: 'scrap', faction: 0, unitId: bot.id }])[0]).toEqual({ ok: true });
    expect(m.unit(bot.id)).toBeUndefined();
    expect(base.ore - ore).toBe(Math.floor((designCost(BASIC) * RULES.scrapPct) / 100) + 7);
    expect(base.crystal - crystal).toBe(5);
    const rec = run(m, 1)[0];
    expect(m.state.wrecks).toEqual([]);
    expect(rec.ev).toContainEqual({ type: 'scrapped', id: bot.id, faction: 0, x: 2, y: 2 });
    expect(rec.units.some((u) => u[0] === bot.id)).toBe(false);
    expect(m.state.factions[0].events.filter((e) => e.type === 'lost')).toEqual([]);
  });
  it('refuses a bot that is not docked, not its own, or not a bot', async () => {
    const m = world(open(12, 8));
    const idle = await addDesign(m, 0, IDLE);
    const far = m.spawn(0, idle, 6, 4), theirs = m.spawn(1, await addDesign(m, 1, IDLE), 2, 2);
    expect(m.apply([{ t: 'scrap', faction: 0, unitId: far.id }])[0]).toEqual({ ok: false, error: 'the bot is not docked at your base' });
    expect(m.apply([{ t: 'scrap', faction: 0, unitId: theirs.id }])[0]).toEqual({ ok: false, error: 'no such bot of yours' });
    expect(m.apply([{ t: 'scrap', faction: 0, unitId: m.state.factions[0].baseId }])[0].ok).toBe(false);
    expect(m.state.units.length).toBe(4);
  });
  it('a bot scrapped while towing leaves the wreck it had where it stood', async () => {
    const m = world(open(12, 8));
    const tug = m.spawn(0, await addDesign(m, 0, FIND('WRECK', 'true', 'tow(seenId(i));'), { hitch: 1 }), 2, 2);
    const dead = m.spawn(1, await addDesign(m, 1, IDLE), 3, 2);
    dead.hp = 0;
    run(m, 3);
    expect(tug.towing).toBe(dead.id);
    m.apply([{ t: 'scrap', faction: 0, unitId: tug.id }]);
    run(m, 1);
    expect(m.state.wrecks.map((w) => [w.id, w.carriedBy])).toEqual([[dead.id, 0]]);
  });
});

describe('match rules', () => {
  it('a base at zero is eliminated and its bots keep running', async () => {
    const m = world(open(20, 10));
    const b = m.spawn(0, await addDesign(m, 0, `export function tick(): void { move(E); }`, { drive: 3 }), 5, 5);
    m.unit(m.state.factions[0].baseId)!.hp = 0;
    const recs = run(m, 3);
    expect(m.state.factions[0].alive).toBe(false);
    expect(m.unit(m.state.factions[0].baseId)).toBeUndefined();
    expect(b.x).toBe(8);
    expect(recs[0].ev.some((e) => e.type === 'eliminated' && e.faction === 0)).toBe(true);
    expect(m.finished()).toBe(true);
    expect(m.ranking()).toEqual([1, 0]);
  });
  it('at the tick cap, survivors rank by base hit points only: what they own does not count', async () => {
    const m = world(open(20, 10), { rules: { tickCap: 3 }, sites: [{ x: 1, y: 1 }, { x: 18, y: 8 }, { x: 18, y: 1 }] });
    m.unit(m.state.factions[0].baseId)!.hp = 100;
    m.unit(m.state.factions[2].baseId)!.ore += 50;
    expect(m.finished()).toBe(false);
    run(m, 3);
    expect(m.finished()).toBe(true);
    expect(m.placings()).toEqual([2, 0, 0]);
    expect(m.ranking()).toEqual([1, 2, 0]);
  });
  it('unit ids are unique and not sequential', async () => {
    const m = world(open(30, 10));
    const d = await addDesign(m, 0, IDLE);
    const ids = Array.from({ length: 20 }, (_v, i) => m.spawn(0, d, 3 + i, 5).id);
    expect(new Set(ids).size).toBe(20);
    const sorted = [...ids].sort((a, b) => a - b);
    expect(sorted[19] - sorted[0]).toBeGreaterThan(19);
  });
  it('a program that traps every tick does not stop the match', async () => {
    const m = world(open(12, 8));
    const bad = m.spawn(0, await addDesign(m, 0, `export function tick(): void { const a = new StaticArray<i32>(2); a[now() + 5] = 1; }`), 5, 4);
    const good = m.spawn(0, await addDesign(m, 0, `export function tick(): void { move(E); }`, { drive: 3 }), 5, 6);
    const recs = run(m, 3);
    expect(good.x).toBe(8);
    expect(recs.every((r) => r.traps.some((t) => t[0] === bad.id))).toBe(true);
  });
});

describe('fairness', () => {
  // Miners and raiders with no random choices of their own, so that any difference is the game's doing.
  const CREW = `
let role: i32 = 0;   // told by the base, by touch, as it leaves the factory
function step(x: i32, y: i32): void { const d = pathDir(x, y); if (d >= 0) move(d); }
export function tick(): void {
  const n = scan();
  const farX = mapW() - 1 - baseX(), farY = mapH() - 1 - baseY();
  if (touchCount() > 0) role = touchByte(0, 0);
  if (role == 1) {
    for (let i = 0; i < n; i++) {
      if ((seenKind(i) == BOT || seenKind(i) == BASE) && seenFaction(i) != faction()) { fire(seenId(i)); break; }
    }
    step(farX, farY);
    return;
  }
  if (cargoFree() == 0) {
    for (let i = 0; i < n; i++) {
      if (seenKind(i) == BASE && seenFaction(i) == faction() && abs(seenX(i) - posX()) <= 1 && abs(seenY(i) - posY()) <= 1) { transfer(seenId(i), ORE, cargoOre()); return; }
    }
    step(baseX(), baseY());
    return;
  }
  for (let i = 0; i < n; i++) {
    if (seenKind(i) != ORE) continue;
    const dx = seenX(i) - posX(), dy = seenY(i) - posY();
    if (abs(dx) + abs(dy) == 1) mine(dx == 1 ? E : dx == -1 ? W : dy == 1 ? S : N); else step(seenX(i), seenY(i));
    return;
  }
  step(farX, farY);
}`;
  it('plays the same match, turned, when every faction starts one site further round a symmetric map', async () => {
    const file = JSON.parse(readFileSync('maps/ridge-four.json', 'utf8'));
    const size: number = file.width;
    const play = async (k: number) => {
      // Thinking is free here: programs written with N before W in an if-chain take a few more steps facing west.
      const m = world(file.rows, { deposits: file.deposits, sites: file.sites.map((_s: unknown, i: number) => file.sites[(i + k) % 4]), rules: { stepsPerWt: 1e9 } });
      for (let f = 0; f < 4; f++) {
        const d = await addDesign(m, f, CREW, { weapon: 1, sensor: 2 });
        for (const role of [0, 1, 1]) m.apply([{ t: 'build', faction: f, designId: d, message: [role] }]);
      }
      return m;
    };
    const a = await play(0), b = await play(1);
    const units = (m: typeof a, turned: boolean) => m.state.units.map((u) => {
      const [x, y] = turned ? [size - 1 - u.y, u.x] : [u.x, u.y];
      return `${u.id} f${u.faction} ${x},${y} hp${u.hp} charge${m.chargeOf(u)} ore${u.ore}`;
    }).sort();
    let shots = 0, mined = 0;
    for (let t = 0; t < 700; t++) {
      const ra = a.tick(); b.tick();
      shots += ra.shots.length; mined += ra.deposits.length;
      expect(units(b, false), `tick ${t}`).toEqual(units(a, true));
    }
    expect(shots).toBeGreaterThan(0);   // the match got as far as fighting
    expect(mined).toBeGreaterThan(0);
  });
});

describe('what is known of the ground', () => {
  const rows = (w: number, h: number, mountains: [number, number][]): string[] => {
    const g = Array.from({ length: h }, () => Array<string>(w).fill('.'));
    for (const [x, y] of mountains) g[y][x] = '#';
    return g.map((r) => r.join(''));
  };
  const WALK_HOME = `export function tick(): void { if (now() < 3) return; const d = pathDir(baseX(), baseY()); if (d >= 0) move(d); }`;
  const BOARD = `export function tick(): void { const n = scan(); for (let i = 0; i < n; i++) if (seenKind(i) == BOT && seenFaction(i) != faction()) { flash(seenId(i)); return; } }`;

  it('a bot can name only the ground it has seen for itself', async () => {
    const m = world(rows(30, 8, [[20, 4]]), { sites: [{ x: 1, y: 1 }, { x: 28, y: 6 }] });
    const look = await addDesign(m, 0, `export function tick(): void { logi(1, terrain(20, 4)); logi(2, terrain(6, 4)); logi(3, terrain(40, 4)); logi(4, UNKNOWN); move(E); }`, { drive: 3, plant: 3 });
    const b = m.spawn(0, look, 5, 4);                       // sensor 1: it sees 3 cells
    expect(logsOf(run(m, 1), b.id)).toEqual(['1: 4', '2: 0', '3: 2', '4: 4']);
    const later = run(m, 14);
    expect(b.x).toBeGreaterThanOrEqual(17);
    expect(logsOf(later.slice(-1), b.id)[0]).toBe('1: 1');
  });

  it('pathDir plans over what the bot knows, takes unseen ground for open, and plans again when it sees otherwise', async () => {
    // A pocket open only to the west. The way out to the east looks clear until the bot is close enough to see the end wall.
    const pocket: [number, number][] = [];
    for (let x = 3; x <= 14; x++) pocket.push([x, 1], [x, 7]);
    for (let y = 1; y <= 7; y++) pocket.push([14, y]);
    const m = world(rows(24, 9, pocket), { sites: [{ x: 22, y: 0 }, { x: 0, y: 8 }] });
    const go = await addDesign(m, 0, `export function tick(): void { const d = pathDir(20, 4); logi(1, d); if (d >= 0) move(d); }`, { drive: 3 });
    const b = m.spawn(0, go, 6, 4);
    expect(logsOf(run(m, 1), b.id)).toEqual(['1: 1']);      // east, into the dead end
    run(m, 250);
    expect([b.x, b.y]).toEqual([20, 4]);                    // and out again the long way round
  });

  it('a faction knows what its base and its linked bots have seen', async () => {
    const m = world(open(40, 8), { sites: [{ x: 2, y: 2 }, { x: 37, y: 5 }] });
    const at = (x: number, y: number) => y * 40 + x;
    expect(m.knownTo(0)[at(9, 2)]).toBe(1);                 // the base sees 7 cells
    expect(m.knownTo(0)[at(12, 2)]).toBe(0);
    const scout = m.spawn(0, await addDesign(m, 0, IDLE), 12, 4);   // in radio reach of the base
    run(m, 1);
    expect(scout.linked).toBe(true);
    expect(m.knownTo(0)[at(15, 4)]).toBe(1);
    expect(m.knownTo(0)[at(16, 4)]).toBe(0);
    expect(m.knownTo(1)[at(15, 4)]).toBe(0);
  });

  it('a bot out of contact keeps what it has seen to itself until it is linked or home, and at home it learns what its faction knows', async () => {
    const m = world(open(40, 8), { sites: [{ x: 2, y: 2 }, { x: 37, y: 5 }], rules: { radio: 'range', base: { ...RULES.base, radioRange: 3 } } });
    const at = (x: number, y: number) => y * 40 + x;
    const scout = m.spawn(0, await addDesign(m, 0, WALK_HOME, { drive: 3 }), 14, 4);
    run(m, 2);
    expect(scout.linked).toBe(false);
    expect(m.knownBy(scout.id)![at(17, 4)]).toBe(1);
    expect(m.knownTo(0)[at(17, 4)]).toBe(0);
    expect(m.knownBy(scout.id)![at(0, 0)]).toBe(0);         // only the base has seen that corner
    run(m, 40);
    expect(Math.max(Math.abs(scout.x - 2), Math.abs(scout.y - 2))).toBe(1);
    expect(m.knownTo(0)[at(17, 4)]).toBe(1);
    expect(m.knownBy(scout.id)![at(0, 0)]).toBe(1);
  });

  it('a bot from the factory starts with what its faction knows', async () => {
    // Built on the side facing the middle, away from the corner it is asked about.
    const m = world(open(40, 8), { sites: [{ x: 2, y: 2 }, { x: 37, y: 5 }], rules: { spawn: 'middle' } });
    const d = await addDesign(m, 0, `export function tick(): void { logi(1, terrain(0, 0)); logi(2, terrain(20, 4)); }`);
    m.apply([{ t: 'build', faction: 0, designId: d }]);
    const recs = run(m, Math.ceil(designCost(BASIC) / RULES.buildRate) + 3);
    const bot = m.state.units.find((u) => u.kind === 'bot')!;
    expect(Math.hypot(bot.x, bot.y)).toBeGreaterThan(3);    // too far to see the corner for itself
    expect(logsOf(recs.slice(-1), bot.id)).toEqual(['1: 0', '2: 4']);
  });

  it('a bot taken over brings what it has seen to its new faction', async () => {
    const m = world(open(40, 8), { sites: [{ x: 2, y: 2 }, { x: 37, y: 5 }] });
    const at = (x: number, y: number) => y * 40 + x;
    m.spawn(0, await addDesign(m, 0, BOARD), 12, 4);                          // sees to x = 15
    const prize = m.spawn(1, await addDesign(m, 1, IDLE, { sensor: 2 }), 13, 4, 0); // sees to x = 18
    run(m, RULES.flashTicks - 1);
    expect(m.knownTo(0)[at(18, 4)]).toBe(0);
    run(m, 2);
    expect(prize.faction).toBe(0);
    expect(m.knownTo(0)[at(18, 4)]).toBe(1);
  });
});
