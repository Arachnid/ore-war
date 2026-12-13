// The game prefers no direction. A full match of the scripted baseline, with the real harness and the example
// designs, played on a map turned about its centre is the same match turned: every unit at the turned place with the
// same hit points, charge and cargo, tick by tick, and the same result. A difference here means something in the
// simulator, the harness or the example programs favours a compass direction, and so a starting site.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runMatch } from '../src/harness/match';
import { ScriptedAgent } from '../src/harness/scripted';
import { parseReplay } from '../src/replay/reader';
import type { MapFile } from '../src/sim/types';

const load = (name: string): MapFile => JSON.parse(readFileSync(join(__dirname, '..', 'maps', name), 'utf8'));

/** A turn of the map about its centre, by k quarter turns clockwise (odd k only for square maps). */
function turner(m: MapFile, k: number) {
  const W = m.width, H = m.height;
  if (k % 2 && W !== H) throw new Error('only a square map can be turned a quarter turn');
  const turn = (j: number, x: number, y: number): [number, number] =>
    [[x, y], [W - 1 - y, x], [W - 1 - x, H - 1 - y], [y, H - 1 - x]][j] as [number, number];
  const at = (x: number, y: number) => turn(k, x, y), back = (x: number, y: number) => turn((4 - k) % 4, x, y);
  const map: MapFile = {
    ...m,
    rows: Array.from({ length: H }, (_r, y) => Array.from({ length: W }, (_c, x) => { const [sx, sy] = back(x, y); return m.rows[sy][sx]; }).join('')),
    deposits: m.deposits.map((d) => { const [x, y] = at(d.x, d.y); return { ...d, x, y }; }),
    sites: m.sites.map((s) => { const [x, y] = at(s.x, s.y); return { x, y }; }),
  };
  return { map, at };
}

async function play(map: MapFile, seed: number, ticks: number) {
  const sites = map.sites.map((_s, i) => i);
  const r = await runMatch({
    map, seed, sites, rules: { tickCap: ticks },
    factions: sites.map((_s, i) => ({ name: 'f' + i, model: 'scripted', prep: null, makeAgent: () => new ScriptedAgent() })),
  });
  return { places: r.places, ticks: parseReplay(r.replay).ticks };
}

async function expectTurnedTwin(file: string, k: number, seed: number, ticks: number) {
  const m = load(file), { map, at } = turner(m, k);
  const a = await play(m, seed, ticks), b = await play(map, seed, ticks);
  // id, faction, place, hit points, charge (a base: crystal), ore, carried crystal, towing. Facing is left out: a bot that has never moved faces north.
  const units = (us: number[][], turn: boolean) => us.map((u) => {
    const [x, y] = turn ? at(u[3], u[4]) : [u[3], u[4]];
    return `${u[0]} f${u[2]} ${x},${y} hp${u[5]} charge${u[6]} ore${u[7]} cargo${u[8]} tow${u[10]}`;
  }).sort();
  expect(b.ticks.length).toBe(a.ticks.length);
  let shots = 0, built = 0;
  for (let i = 0; i < a.ticks.length; i++) {
    shots += a.ticks[i].shots.length; built += a.ticks[i].ev.filter((e) => e.type === 'built').length;
    // Checked tick by tick so that a failure names the first tick the two matches part.
    expect(units(b.ticks[i].units, false), `${file}, seed ${seed}, tick ${a.ticks[i].t}`).toEqual(units(a.ticks[i].units, true));
  }
  expect(b.places).toEqual(a.places);
  return { shots, built };
}

describe('a match on a turned map is the same match turned', () => {
  it('faultline, half a turn: the baseline from the north-west site plays as the one from the south-east', async () => {
    const { shots, built } = await expectTurnedTwin('faultline.json', 2, 3, 1500);
    expect(built).toBeGreaterThan(8);      // miners, relays and raiders all came out
    expect(shots).toBeGreaterThan(0);      // and got as far as fighting
  });
  it('ridge-four, a quarter turn: four factions, each one site further round', async () => {
    const { built } = await expectTurnedTwin('ridge-four.json', 1, 2, 1000);
    expect(built).toBeGreaterThan(16);
  });
});

describe('the example relay heads for the middle the same way from every site', () => {
  it('a base beside the middle line of an even map steps away from it, as its twin does', async () => {
    const { relayPost } = await import('../src/harness/simulate');
    const map = { width: 66, height: 40 };
    // (10,19) and (55,20) are a half turn apart; the middle line runs between rows 19 and 20.
    expect(relayPost({ x: 10, y: 19 }, map)).toEqual([14, 23]);
    expect(relayPost({ x: 55, y: 20 }, map)).toEqual([51, 16]);
    for (let x = 0; x < 66; x++) for (let y = 0; y < 40; y++) {
      const [px, py] = relayPost({ x, y }, map), [qx, qy] = relayPost({ x: 65 - x, y: 39 - y }, map);
      expect([qx, qy]).toEqual([65 - px, 39 - py]);
    }
  });
});
