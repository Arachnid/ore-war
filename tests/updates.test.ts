// The turn updates of a match nobody was awake for: together they must say everything the wake-up reports of a
// woken agent would have said, since they are all a one-shot agent ever sees of a whole game.
import { describe, expect, it } from 'vitest';
import { HARNESS, RULES } from '../src/config';
import { Library } from '../src/harness/library';
import { FactionView, knownRows, observe, type Observation } from '../src/harness/observe';
import { practiceMap } from '../src/harness/practice';
import { chooseUpdates, describeSimulation, simulateMatch, type SimReport, type SimSide } from '../src/harness/simulate';
import { UPDATES_KEY, UpdateLog } from '../src/harness/updates';
import { loadMap } from '../src/sim/map';
import { Match } from '../src/sim/sim';
import { BASIC, IDLE, addDesign, open, world } from './helpers';

const TICKS = 800;   // practice matches between the examples end soon after this

/** The same match simulateMatch plays, with the first side woken (and doing nothing) at every interval. */
function woken(lib: Library, side: SimSide, ticks: number, seed: number): { reports: Observation[]; maps: string[][]; deposits: Map<string, number>[] } {
  const m = new Match({ map: loadMap(practiceMap(), 2), seed, rules: { tickCap: ticks }, factions: [{ name: side.name, site: 0 }, { name: side.name, site: 1 }] });
  for (let f = 0; f < 2; f++) {
    const ids = new Map<string, number>();
    const id = (n: string) => { const d = lib.designs.get(n)!; if (!ids.has(n)) ids.set(n, m.registerDesign({ faction: f, name: d.name, kind: d.kind, parts: d.parts, source: d.source, wasm: d.wasm })); return ids.get(n)!; };
    const prints = side.blueprints.map(id);
    expect(m.apply([{ t: 'baseProgram', faction: f, designId: id(side.base!), blueprints: prints }])[0].ok).toBe(true);
  }
  const view = new FactionView(0), blank = new Library();
  const reports: Observation[] = [], maps: string[][] = [], deposits: Map<string, number>[] = [];
  const wake = () => {
    reports.push(observe(m, view, blank, { image: false }));
    maps.push(knownRows(m, 0, 0, 0, m.map.width - 1, m.map.height - 1));
    deposits.push(new Map([...view.deposits.values()].map((d) => [`(${d.x},${d.y}) ${d.kind}`, d.amount])));
  };
  while (!m.finished()) { if (m.state.tick % m.rules.wakeInterval === 0) wake(); m.tick(); view.track(m); }
  wake();   // the end of the match, which no woken agent sees
  return { reports, maps, deposits };
}

describe('turn updates', () => {
  it('say everything the wake-up reports of a woken agent would have said, and nothing twice', async () => {
    const lib = await Library.withExamples();
    const side: SimSide = { name: 'side', designs: lib.designs, base: 'foreman', blueprints: ['miner', 'relay', 'raider', 'heavy'] };
    const r = simulateMatch([side, side], { map: practiceMap(), ticks: TICKS, seed: 5 }) as SimReport;
    const { reports, maps, deposits } = woken(lib, side, TICKS, 5);
    const updates = r.updates[0].text;
    expect(updates.length).toBe(reports.length);
    expect(updates.length).toBe(TICKS / RULES.wakeInterval + 1);

    const said = new Map<string, string>();          // what each part last read, as a reader of the updates holds it
    const map: string[] = [];                         // the map, row by row, as the updates have built it up
    const stock = new Map<string, number>();          // the deposits, likewise
    let events = 0;
    updates.forEach((u, i) => {
      const rep = reports[i];
      expect(u.split('\n')[0]).toBe(`=== Tick ${rep.tick}${i === updates.length - 1 ? ', the end of the match' : ''} ===`);
      for (const part of rep.parts!) {
        if (part.key === 'head' || part.key === 'dms' || part.key === 'notes') continue;
        const text = part.text.replaceAll('the last wake-up', 'the last update');
        if (part.key === 'map') {
          // Rows are given whole, so the latest row for each y is the row a woken agent's read_map would show.
          const at = u.indexOf('\nMap: ');
          if (at >= 0) for (const row of u.slice(at + 1).split('\n').slice(1)) { if (!/^ *\d+ [.#~?]+$/.test(row)) break; map[parseInt(row, 10)] = row; }
          expect(maps[i].map((row, y) => map[y] ?? row.replace(/[.#~]/g, '?'))).toEqual(maps[i]);
          expect(u.includes('\nMap: ')).toBe(i === 0 || maps[i].join() !== maps[i - 1].join());
        } else if (part.key === 'deposits') {
          if (i === 0) { expect(u).toContain(text); for (const [k, v] of deposits[0]) stock.set(k, v); }
          const line = u.split('\n').find((l) => l.startsWith('Deposits known, changes: '));
          for (const c of line?.slice('Deposits known, changes: '.length).split('; ') ?? []) {
            const found = /^found (\(\d+,\d+\) \w+) (\d+)$/.exec(c), changed = /^(\(\d+,\d+\) \w+) (\d+) to (\d+)$/.exec(c), gone = /^(\(\d+,\d+\) \w+) gone, mined out$/.exec(c);
            if (found) { expect(stock.has(found[1])).toBe(false); stock.set(found[1], +found[2]); }
            else if (changed) { expect(stock.get(changed[1])).toBe(+changed[2]); stock.set(changed[1], +changed[3]); }
            else { expect(gone).not.toBeNull(); stock.delete(gone![1]); }
          }
          expect(stock).toEqual(deposits[i]);
        } else {
          // Either it is written out, or it reads as it did the last time it was.
          if (u.includes(`\n${text}`)) said.set(part.key, text);
          expect(said.get(part.key)).toBe(text);
          if (part.key === 'events') events += (text.match(/\ntick /g) ?? []).length;
        }
      }
    });
    // The game was a real one: things were built, found and learnt along the way.
    expect(events).toBeGreaterThan(8);
    expect(stock.size).toBeGreaterThan(2);
    expect(map.length).toBeGreaterThan(15);
    // And every event is told once.
    const all = updates.join('\n');
    const built = all.match(/tick \d+: built unit \d+ /g)!;
    expect(new Set(built).size).toBe(built.length);

    // Far shorter than the reports themselves. How much shorter depends on the game: over seeds 1 to 6 the updates
    // run from 0.62 to 0.93 of the reports, so the seed is one whose game is a fair test of the bound. (Bases paying
    // ore for radio words moved this game from under 0.75 to 0.757, so the bound is 0.8.)
    const whole = reports.reduce((n, o) => n + o.text.length, 0);
    expect(all.length).toBeLessThan(whole * 0.8);
  });

  it('at a longer interval, each update covers everything since the one before', async () => {
    const lib = await Library.withExamples();
    const side: SimSide = { name: 'side', designs: lib.designs, base: 'foreman', blueprints: ['miner', 'relay', 'raider', 'heavy'] };
    const r = simulateMatch([side, side], { map: practiceMap(), ticks: 700, seed: 4 }) as SimReport;
    const built = (u: { text: string[] }) => u.text.join('\n').match(/tick \d+: built unit \d+ \(\w+\)/g);
    expect(built(r.updates[0])!.length).toBeGreaterThan(4);
    for (const u of r.updates) expect(built(u)).toEqual(built(r.updates[0]));
    expect(r.updates[4].text.map((t) => t.split('\n')[0])).toEqual(['=== Tick 0 ===', '=== Tick 700, the end of the match ===']);
  });

  it('the shortest interval that fits is shown, a longer one if asked for, and what does not fit is counted', async () => {
    const lib = await Library.withExamples();
    const side: SimSide = { name: 'side', designs: lib.designs, base: 'foreman', blueprints: ['miner', 'relay', 'raider', 'heavy'] };
    const r = simulateMatch([side, side], { map: practiceMap(), ticks: 700, seed: 4 }) as SimReport;
    const size = (i: number) => r.updates[i].text.join('\n\n').length;
    expect(size(0)).toBeLessThan(HARNESS.simulate.recordChars);
    expect(chooseUpdates(r)).toEqual({ every: 100, text: r.updates[0].text.join('\n\n'), cut: 0 });
    expect(describeSimulation(r)).toContain(`one update every 100 ticks ---\n${UPDATES_KEY}\n=== Tick 0 ===`);
    // Too little room for every 100 ticks: the next interval that fits.
    expect(size(1)).toBeLessThan(size(0));
    const tight = chooseUpdates(r, { chars: size(1) + 20 });
    expect(tight).toMatchObject({ every: 200, cut: 0 });
    expect(describeSimulation(r, { chars: size(1) + 20 })).toContain('one update every 200 ticks (a woken agent gets one every 100) ---');
    expect(describeSimulation(r, { chars: size(1) + 20 })).toContain('This is the shortest interval at which the whole match fits here.');
    // Asked for: that interval or the next longer one on offer, however long it is.
    expect(chooseUpdates(r, { every: 100 }).every).toBe(100);
    expect(chooseUpdates(r, { every: 500 }).every).toBe(800);
    expect(chooseUpdates(r, { every: 99999 }).every).toBe(1600);
    // No room even at the longest: as many as fit, at least one, and the rest counted.
    const none = chooseUpdates(r, { chars: 10 });
    expect(none).toMatchObject({ every: 1600, text: r.updates[4].text[0], cut: 1 });
    expect(describeSimulation(r, { chars: 10 })).toMatch(/… 1 later update\(s\) do not fit here\. Ask for a longer interval with updates_every, or play fewer ticks\.$/);
  });

  it('says when a table that was there is empty again, and leaves another reader of the view undisturbed', async () => {
    // A bot walks out of radio range and back: "out of contact" appears and must be taken back.
    const m = world(open(40, 9), { sites: [{ x: 2, y: 4 }, { x: 37, y: 4 }], rules: { radio: 'range', spawn: 'middle' } });
    const walker = await addDesign(m, 0, `export function tick(): void { const t = now(); if (t < 60) move(E); else if (t > 140) move(W); }`, { antenna: 1 });
    m.apply([{ t: 'build', faction: 0, designId: walker }]);
    const view = new FactionView(0), log = new UpdateLog(view, 50), lib = new Library();
    const mine: string[] = [];
    while (m.state.tick < 400) {
      log.step(m);
      log.step(m);                                    // a second call at the same tick writes nothing
      if (m.state.tick % 100 === 0) mine.push(observe(m, view, lib, { image: false }).text);
      m.tick(); view.track(m);
    }
    log.step(m, true);
    const all = log.updates.join('\n\n');
    expect(log.updates.length).toBe(9);
    expect(all).toMatch(/Out of contact \(1\)\./);
    expect(all.indexOf('Out of contact: none')).toBeGreaterThan(all.indexOf('Out of contact (1).'));
    // The other reader's "since the last wake-up" is its own: the bot's building is in its second report, whatever the log read in between.
    expect(mine[0]).not.toContain('built unit');
    expect(mine[1]).toMatch(/Since the last wake-up:\ntick \d+: built unit/);
    expect(mine[2]).toContain('Since the last wake-up: nothing to report');
  });

  it('a faction that knows no cell has no map to show', async () => {
    const m = new Match({ map: loadMap({ name: 't', width: 8, height: 8, rows: open(8, 8), deposits: [], sites: [{ x: 1, y: 1 }] }, 1), seed: 1, factions: [{ name: 'a', site: 0 }, { name: 'ghost', site: null }] });
    const log = new UpdateLog(new FactionView(1), 100);
    log.step(m);
    expect(log.updates[0]).not.toContain('Map:');
    void BASIC; void IDLE;
  });
});
