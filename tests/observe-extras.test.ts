import { describe, expect, it } from 'vitest';
import { PNG } from 'pngjs';
import { HARNESS } from '../src/config';
import { COLOURS, FACTION_COLOURS } from '../src/palette';
import { Library } from '../src/harness/library';
import { FactionView, observe } from '../src/harness/observe';
import { addDesign, BASIC, IDLE, open, world } from './helpers';

const C = HARNESS.image.cell;
function pixels(png: Uint8Array) {
  const img = PNG.sync.read(Buffer.from(png));
  return (px: number, py: number) => { const i = (py * img.width + px) * 4; return (img.data[i] << 16) | (img.data[i + 1] << 8) | img.data[i + 2]; };
}
const centre = (at: (x: number, y: number) => number, x: number, y: number) => at(x * C + (C >> 1), y * C + (C >> 1));

async function scene() {
  const m = world(open(30, 12), { sites: [{ x: 2, y: 2 }, { x: 27, y: 9 }], deposits: [{ x: 6, y: 2, kind: 'ore', amount: 40 }, { x: 2, y: 6, kind: 'crystal', amount: 40 }] });
  const lib = await Library.withExamples();
  const view = new FactionView(0);
  const step = (n: number) => { for (let i = 0; i < n; i++) { m.tick(); view.track(m); } };
  return { m, lib, view, step, see: (image = false) => observe(m, view, lib, { image }) };
}

describe('observation report: events, radio and wrecks', () => {
  it('reports deliveries, totals damage to the base, counts radio per channel and lists wrecks to study', async () => {
    const { m, step, see } = await scene();
    step(1);
    const f = m.state.factions[0], t = m.state.tick - 1; // what happens in a tick is stamped with that tick; the clock has moved on since
    f.events.push({ tick: t, type: 'captured', id: 77, fromFaction: 1 });
    f.events.push({ tick: t, type: 'base_hit', amount: 5 }, { tick: t, type: 'base_hit', amount: 7 });
    f.heard.push({ tick: t, ch: 3, word: 1, bearing: 0, strength: 1 }, { tick: t, ch: 1, word: 2, bearing: 0, strength: 1 }, { tick: t, ch: 3, word: 3, bearing: 0, strength: 1 });
    f.captures.push({ id: 77, fromFaction: 1, designId: 0, partsDesign: 0, firmware: 0, memory: new Uint8Array(4), globals: [], tick: t });
    const text = see().text;
    expect(text).toContain(`tick ${t}: wreck 77 delivered to your base (built by f1 (faction 1)). Study it with read_capture.`);
    expect(text).toContain('your base took 12 damage');
    expect(text).toContain('Radio: 3 word(s) heard by your base since the last wake-up (channel 1: 1, channel 3: 2). See radio_log.');
    expect(text).toContain('Delivered wrecks you can study: 77');
    f.events.push({ tick: t + 1, type: 'captured', id: 78, fromFaction: 1, ore: 45, crystal: 10 });
    expect(see().text).toContain(`wreck 78 delivered to your base (built by f1 (faction 1)), bringing 45 ore and 10 crystal. Study it`);
  });

  it('gives each wreck in sight the ore and crystal it would bring home, and a delivery what it brought', async () => {
    const { m, step, see } = await scene();
    const base = m.unit(m.state.factions[0].baseId)!;
    const bot = m.spawn(1, await addDesign(m, 1, IDLE), base.x + 3, base.y);
    bot.ore = 12; bot.cargoCrystal = 4;
    bot.hp = 0;
    step(1);
    const w = m.state.wrecks.find((x) => x.id === bot.id)!;
    const value = Math.floor(w.cost * m.rules.scrapPct / 100) + 12;
    expect(m.wreckValue(w)).toBe(value);
    const part = see().parts!.find((p) => p.key === 'wrecks')!.text;
    expect(part).toContain(`ore_if_delivered: ${m.rules.scrapPct}% of its build cost plus its cargo`);
    expect(part).toMatch(new RegExp(`^${bot.id} +f1 \\(faction 1\\) +${w.x} +${w.y} +${value} +4 +now$`, 'm'));
  });

  it('tallies its linked bots\' shots by design, with why those that did not land missed, once', async () => {
    const { m, see } = await scene();
    m.combat[0] = new Map([['guard', { ordered: 140, landed: 0, damage: 0, range: 138, sight: 0, charge: 2, gone: 0 }], ['raider', { ordered: 9, landed: 9, damage: 45, range: 0, sight: 0, charge: 0, gone: 0 }]]);
    const text = see().text;
    expect(text).toMatch(/Shots at units by your linked bots since the last wake-up[^\n]*\n/);
    expect(text).toMatch(/guard\s+140\s+0\s+0\s+138 out of range, 2 too little charge/);
    expect(text).toMatch(/raider\s+9\s+9\s+45/);
    expect(see().text).not.toContain('Shots at units');
  });

  it('reports each event once: the next wake-up starts from where the last one ended', async () => {
    const { m, step, see } = await scene();
    step(1);
    m.state.factions[0].events.push({ tick: m.state.tick - 1, type: 'base_hit', amount: 3 });
    expect(see().text).toContain('your base took 3 damage');
    step(1);
    const again = see().text;
    expect(again).not.toContain('damage');
    expect(again).toContain('Since the last wake-up: nothing to report');
    expect(again).toContain('Radio: 0 word(s) heard by your base since the last wake-up.');
  });

  it('a faction without a base sees nothing', async () => {
    const { m, view, step } = await scene();
    step(1);
    expect(view.sightings(m).length).toBeGreaterThan(0);
    m.state.factions[0].alive = false;
    expect(view.sightings(m)).toEqual([]);
  });
});

describe('observation map image', () => {
  it('draws deposits as diamonds, bright in sight and dim when only remembered', async () => {
    const { m, view, step, see } = await scene();
    step(1);
    let at = pixels(see(true).png!);
    expect(centre(at, 6, 2)).toBe(COLOURS.ore);
    expect(centre(at, 2, 6)).toBe(COLOURS.crystal);
    // a corner of the deposit's cell is ground, not part of the diamond
    expect(at(6 * C, 2 * C + 1)).not.toBe(COLOURS.ore);
    // A deposit remembered from an earlier tick is drawn blended with the ground under it.
    const ground = centre(at, 7, 3);
    for (const d of view.deposits.values()) d.tick = m.state.tick - 50;
    at = pixels(see(true).png!);
    const dim = centre(at, 6, 2);
    expect(dim).not.toBe(COLOURS.ore);
    expect(dim).not.toBe(ground);
  });

  it('draws an enemy bot in its faction colour and a wreck as a cross', async () => {
    const { m, step, see } = await scene();
    const theirs = await addDesign(m, 1, IDLE);
    m.spawn(1, theirs, 4, 5);
    const doomed = m.spawn(1, theirs, 6, 5);
    doomed.hp = 0;
    step(1);
    expect(m.state.wrecks.length).toBe(1);
    const at = pixels(see(true).png!);
    expect(centre(at, 4, 5)).toBe(FACTION_COLOURS[1]);
    const w = m.state.wrecks[0];
    expect(at(w.x * C + 2, w.y * C + 2)).toBe(COLOURS.wreck);
    expect(at(w.x * C + C - 3, w.y * C + 2)).toBe(COLOURS.wreck);
    expect(at(w.x * C + C - 3, w.y * C + C - 3)).toBe(COLOURS.wreck);
  });

  it('draws an own bot out of contact as a hollow square at its last known position', async () => {
    const { m, view, step, see } = await scene();
    const mine = await addDesign(m, 0, IDLE, { ...BASIC, antenna: 0 });
    const bot = m.spawn(0, mine, 20, 8);
    step(1);
    expect(bot.linked).toBe(false);
    view.own.set(bot.id, { id: bot.id, design: 'x', linked: false, x: 15, y: 6, tick: 0 });
    const at = pixels(see(true).png!);
    expect(at(15 * C + 2, 6 * C + 2)).toBe(FACTION_COLOURS[0]);
    expect(centre(at, 15, 6)).not.toBe(FACTION_COLOURS[0]);
    expect(at(20 * C + 2, 8 * C + 2)).not.toBe(FACTION_COLOURS[0]);
  });
});

describe('observation report: notes', () => {
  it('shows notes in full every time unless asked to show them once, and again when changed or taken back', async () => {
    const { lib, view, step, m } = await scene();
    lib.notes = 'keep the miners home';
    const see = (notesOnce?: boolean) => observe(m, view, lib, { image: false, ...(notesOnce ? { notesOnce } : {}) }).text;
    expect(see()).toContain('Your notes:\nkeep the miners home');
    expect(see()).toContain('Your notes:\nkeep the miners home');
    const at = m.state.tick;
    expect(see(true)).toMatch(new RegExp(`Your notes: unchanged since tick ${at} \\(`));
    step(3);
    view.undeliver(); // a lost wake-up: what it showed is shown again, and the notes as they were
    expect(see(true)).toMatch(new RegExp(`Your notes: unchanged since tick ${at} \\(`));
    lib.notes = 'attack at 900';
    expect(see(true)).toContain('Your notes:\nattack at 900');
    expect(see(true)).toContain('Your notes: unchanged since');
    view.notesShown = undefined; // the harness compacted its conversation
    expect(see(true)).toContain('Your notes:\nattack at 900');
    lib.notes = '';
    expect(see(true)).toContain('Your notes:\n(empty)');
    expect(see(true)).toContain('Your notes:\n(empty)');
  });

  it('says when the notes a match started with are NOTES.md cut short, while they stand as cut', async () => {
    const { view, m } = await scene();
    const long = 'x'.repeat(HARNESS.notesChars + 2541);
    const lib = await Library.fromFile({ version: 1, model: 'm', baseProgram: null, designs: [], tests: [], notes: long });
    expect(lib.notes).toHaveLength(HARNESS.notesChars);
    const see = () => observe(m, view, lib, { image: false }).text;
    expect(see()).toContain(`Your notes (from NOTES.md, ${(HARNESS.notesChars + 2541).toLocaleString('en-US')} characters, cut to the first ${HARNESS.notesChars.toLocaleString('en-US')}):\nxxx`);
    lib.notes = 'rewritten with write_notes';
    expect(see()).toContain('Your notes:\nrewritten with write_notes');
    // Notes that fit are not said to be cut.
    expect((await Library.fromFile({ version: 1, model: 'm', baseProgram: null, designs: [], tests: [], notes: 'short' })).notesCut).toBeNull();
  });
});
