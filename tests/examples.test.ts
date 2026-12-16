import { describe, expect, it } from 'vitest';
import { EXAMPLES } from '../src/harness/examples';
import { Library } from '../src/harness/library';
import { EXAMPLE_LIVERY, EXAMPLE_LOOKS } from '../src/look/examples';
import { repairLivery, repairLook } from '../src/look/repair';
import { validateParts } from '../src/config';
import { addDesign, open, run, world, tell } from './helpers';

const ex = (name: string) => EXAMPLES.find((e) => e.name === name)!;

describe('example designs', () => {
  it('each bot has a look of its own that needs no repair, and the example library wears them', async () => {
    const bots = EXAMPLES.filter((e) => e.kind === 'bot');
    expect(Object.keys(EXAMPLE_LOOKS).sort()).toEqual(bots.map((e) => e.name).sort());
    for (const e of bots) expect(repairLook(EXAMPLE_LOOKS[e.name], 'bot', e.parts!.weapon > 0), e.name).toEqual({ look: EXAMPLE_LOOKS[e.name], warnings: [] });
    expect(new Set(bots.map((e) => EXAMPLE_LOOKS[e.name].colour.join())).size).toBe(bots.length);
    expect(repairLivery(EXAMPLE_LIVERY, { primary: '#000000', accent: '#000000' })).toEqual({ livery: EXAMPLE_LIVERY, warnings: [] });
    const lib = await Library.withExamples();
    for (const e of bots) expect(lib.designs.get(e.name)!.look).toEqual(EXAMPLE_LOOKS[e.name]);
    expect(lib.livery).toEqual(EXAMPLE_LIVERY);
    expect(lib.baseLook).toBeNull(); // the default base is the example base
  });

  it('all have valid parts', () => {
    for (const e of EXAMPLES) if (e.kind === 'bot') expect(validateParts(e.parts!), e.name).toBeNull();
  });

  it('the miner brings ore home', async () => {
    const m = world(open(20, 12), { deposits: [{ x: 9, y: 3, kind: 'ore', amount: 200 }], sites: [{ x: 2, y: 2 }, { x: 17, y: 9 }] });
    const id = await addDesign(m, 0, ex('miner').source, ex('miner').parts!);
    m.spawn(0, id, 3, 2);
    const before = m.unit(m.state.factions[0].baseId)!.ore;
    run(m, 400);
    expect(m.unit(m.state.factions[0].baseId)!.ore).toBeGreaterThan(before + 20);
  });

  it('a miner with nothing in sight sets out for ground it has not seen, and keeps to that heading', async () => {
    const m = world(open(60, 60), { sites: [{ x: 30, y: 30 }, { x: 57, y: 57 }], seed: 4 });
    const miner = m.spawn(0, await addDesign(m, 0, ex('miner').source, ex('miner').parts!), 31, 30);
    const target = () => { const g = new Map(m.globalsOf(miner.id)); return `${g.get('roamX')},${g.get('roamY')}`; };
    run(m, 2);
    const first = target();
    const [x, y] = first.split(',').map(Number);
    expect(m.knownBy(miner.id)![y * 60 + x]).toBe(0);       // somewhere it knows nothing about
    run(m, 6);
    expect(target()).toBe(first);
  });

  it('two miners at the dead end of a one-wide passage do not jam it', async () => {
    // A passage one cell wide from the base to an ore deposit at its far end. One miner works the deposit from the
    // last cell; a second arrives behind it, wanting the same deposit. When the first is full it has to get past the
    // second to go home. When moves could not pass, the two shoved at each other until random sidesteps happened to
    // back them both out of the passage: one load home in 600 ticks, and the second miner never got to dig.
    const rows = ['####################', '#...################', '#..................#', '#...################'];
    for (let y = 4; y < 12; y++) rows.push(y >= 10 ? '################..##' : '####################');
    const m = world(rows, { deposits: [{ x: 18, y: 2, kind: 'ore', amount: 2000 }], sites: [{ x: 2, y: 2 }, { x: 16, y: 10 }] });
    const id = await addDesign(m, 0, ex('miner').source, ex('miner').parts!);
    const base = m.unit(m.state.factions[0].baseId)!;
    m.spawn(0, id, 17, 2); m.spawn(0, id, 15, 2);
    const before = base.ore;
    run(m, 600);
    expect(base.ore - before).toBeGreaterThanOrEqual(4 * 80);
  });

  it('the raider crosses the map and damages the enemy base', async () => {
    const m = world(open(20, 12), { sites: [{ x: 2, y: 2 }, { x: 17, y: 9 }] });
    const id = await addDesign(m, 0, ex('raider').source, ex('raider').parts!);
    m.spawn(0, id, 3, 2);
    run(m, 300);
    const target = m.unit(m.state.factions[1].baseId); // on this small open map one raider can bring the base down
    expect(target ? target.hp : 0).toBeLessThan(m.rules.base.hp);
  });

  describe('armed bots and trees', () => {
    // A belt of trees across the map from top to bottom, but for a gap at the bottom row: the way round is long.
    const belt = (deep: number) => open(30, 12).map((r, y) => (y < 11 ? r.slice(0, 12) + '^'.repeat(deep) + r.slice(12 + deep) : r));
    const sites = [{ x: 2, y: 5 }, { x: 27, y: 6 }];
    async function cross(name: string, deep: number, ticks: number, knows = false) {
      const m = world(belt(deep), { sites });
      const bot = m.spawn(0, await addDesign(m, 0, ex(name).source, ex(name).parts!), 4, 5);
      if (knows) m.teach(bot.id);
      const recs = run(m, ticks);
      const chops = recs.flatMap((r) => r.chops ?? []).filter((c) => c[0] === bot.id);
      const felled = recs.flatMap((r) => r.trees ?? []).filter((t) => t[2] === 0).map(([x, y]) => `${x},${y}`);
      return { m, bot, chops, felled };
    }

    it('a fighter cuts straight through a thin belt rather than going the long way round, and goes on to the base', async () => {
      const { m, bot, chops, felled } = await cross('fighter', 2, 300);
      expect(chops.length).toBeGreaterThan(0);
      expect(felled).toEqual(expect.arrayContaining(['12,5', '13,5'])); // the two trees straight ahead
      // Within a row of its own (with diagonal steps the way it believes shortest may drift a row before the belt):
      // it never turned off to go round.
      expect(chops.every((c) => Math.abs(c[2] - 5) <= 1)).toBe(true);
      const enemy = m.unit(m.state.factions[1].baseId);
      expect(enemy ? enemy.hp : 0).toBeLessThan(m.rules.base.hp);
      expect(bot.x).toBeGreaterThan(14);
    });

    it('a raider cuts through too; neither cuts a belt it knows is deeper than two, and a miner, unarmed, just goes round', async () => {
      expect((await cross('raider', 2, 200)).felled).toEqual(expect.arrayContaining(['12,5', '13,5']));
      const thick = await cross('fighter', 3, 200, true);
      expect(thick.chops).toEqual([]);
      expect(thick.bot.x).toBeGreaterThan(15); // round by the gap
      const miner = await cross('miner', 2, 120);
      expect(miner.chops).toEqual([]);
    });

    it('gives up on a tree it cannot fell, and goes round', async () => {
      const m = world(belt(2), { sites, rules: { forestHp: 255 } });
      const bot = m.spawn(0, await addDesign(m, 0, ex('fighter').source, ex('fighter').parts!), 4, 5);
      const recs = run(m, 400);
      const chops = recs.flatMap((r) => r.chops ?? []).filter((c) => c[0] === bot.id);
      expect(chops.length).toBeGreaterThan(0); // behind the tree it cannot see, so it takes the belt for thin
      const tried = new Set(chops.map((c) => `${c[1]},${c[2]}`));
      expect(tried.size).toBe(1); // and does not start on another
      const [tx, ty] = [...tried][0].split(',').map(Number);
      expect([tx, Math.abs(ty - 5) <= 1]).toEqual([12, true]); // the first tree of the belt, about straight ahead
      expect(m.map.forest[ty * 30 + tx]).toBeGreaterThan(0);
      expect(bot.x).toBeGreaterThan(14);
    });
  });

  it('the relay goes to its post, keeps watch in contact, and sends nothing', async () => {
    const m = world(open(40, 12), { sites: [{ x: 2, y: 2 }, { x: 37, y: 9 }] });
    const id = await addDesign(m, 0, ex('relay').source, ex('relay').parts!);
    const relay = tell(m, m.spawn(0, id, 3, 2), [30, 2]);
    const recs = run(m, 120);
    expect([relay.x, relay.y, relay.linked]).toEqual([30, 2, true]);
    expect(recs.flatMap((r) => r.tx).filter((t) => t[0] === relay.id)).toEqual([]);
  });

  it('a raider answers its base\'s ALERT only near home', async () => {
    const m = world(open(40, 12), { sites: [{ x: 2, y: 2 }, { x: 37, y: 9 }] });
    m.apply([{ t: 'baseProgram', faction: 0, designId: await addDesign(m, 0, ex('base').source, {}, 'base') }]);
    const id = await addDesign(m, 0, ex('raider').source, ex('raider').parts!);
    const near = m.spawn(0, id, 10, 5), far = m.spawn(0, id, 30, 5);
    const [n0, f0] = [near.x, far.x];
    m.spawn(1, await addDesign(m, 1, 'export function tick(): void {}'), 2, 8); // in sight of the base: it calls ALERT
    const recs = run(m, 20);
    expect(recs.flatMap((r) => r.tx).some((t) => t[0] === m.state.factions[0].baseId)).toBe(true);
    expect(near.x).toBeLessThan(n0);      // home to help
    expect(far.x).toBeGreaterThan(f0);    // on its way
  });
});

describe('radio channels', () => {
  it('two stock foremen talk on channels of their own, so their words never garble each other', async () => {
    const m = world(open(40, 12), { sites: [{ x: 2, y: 2 }, { x: 37, y: 9 }] });
    for (const f of [0, 1]) m.apply([{ t: 'baseProgram', faction: f, designId: await addDesign(m, f, ex('foreman').source, {}, 'base') }]);
    const bases = [0, 1].map((f) => m.state.factions[f].baseId);
    const txs = run(m, 120).flatMap((r) => r.tx);
    const chans = bases.map((b) => new Set(txs.filter((t) => t[0] === b).map((t) => t[1])));
    expect(chans).toEqual([new Set([1]), new Set([2])]);
  });

  it('bots listen on their own faction\'s channel', async () => {
    const m = world(open(40, 12), { sites: [{ x: 2, y: 2 }, { x: 37, y: 9 }] });
    const miners = [];
    for (const f of [0, 1]) miners.push(m.spawn(f, await addDesign(m, f, ex('miner').source, ex('miner').parts!), f ? 36 : 3, f ? 9 : 2));
    run(m, 2);
    expect(miners.map((u) => u.tuned)).toEqual([1, 2]);
  });
});

describe('the relay\'s post', () => {
  it('comes from its own side by touch: a stranger next to it cannot move it', async () => {
    const m = world(open(24, 12), { sites: [{ x: 2, y: 2 }, { x: 21, y: 9 }] });
    const relay = EXAMPLES.find((e) => e.name === 'relay')!;
    const id = await addDesign(m, 0, relay.source, relay.parts!);
    const r = m.spawn(0, id, 3, 2);
    const liar = m.spawn(1, await addDesign(m, 1, `const post: StaticArray<u8> = [20, 9]; export function tick(): void { touchSendBytes(${r.id}, post); }`), 4, 2);
    run(m, 10);
    expect([r.x, r.y]).toEqual([3, 2]);                       // told nothing it believes, it stays
    expect(m.apply([{ t: 'touch', faction: 0, unitId: r.id, message: [3, 6] }])[0].ok).toBe(true);
    run(m, 30);
    expect([r.x, r.y]).toEqual([3, 6]);
    expect(m.state.units).toContain(liar);
  });
});
