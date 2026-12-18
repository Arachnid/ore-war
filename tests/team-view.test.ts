// A team's own viewer is sent its match cut down to what its side knows (src/replay/team-view.ts). These tests play
// whole matches and check the cut against the full replay: every sight is the one a replay viewer shows "as faction N
// knew it", and nothing of the other side that the side could not see is in what it is sent.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { runMatch } from '../src/harness/match';
import { ScriptedAgent } from '../src/harness/scripted';
import { b64decode, type ReplayLine, type TickLine } from '../src/replay/format';
import { parseReplay, replayFromLines } from '../src/replay/reader';
import { Resim } from '../src/replay/resim';
import { SightBook, TeamFilter, type SightLine, type TeamLine } from '../src/replay/team-view';
import { ReplayModel } from '../viewer/src/model';

const map = (name: string) => JSON.parse(readFileSync(join(__dirname, `../maps/${name}.json`), 'utf8'));
const scripted = (name: string) => ({ name, model: 'scripted', prep: null, examples: true, makeAgent: () => new ScriptedAgent() });

/** A scripted match on `name`, cut for each side as it is played. */
async function play(name: string, factions: number, tickCap: number) {
  const filters = Array.from({ length: factions }, (_, i) => new TeamFilter(i)), cut: TeamLine[][] = filters.map(() => []);
  const r = await runMatch({
    map: map(name), seed: 7, sites: Array.from({ length: factions }, (_, i) => i), rules: { tickCap },
    factions: Array.from({ length: factions }, (_, i) => scripted(`side${i}`)),
    onLine: (l) => filters.forEach((f, i) => cut[i].push(...f.line(l))),
    onTracked: (m, views) => filters.forEach((f, i) => cut[i].push(...f.tracked(m, views[i]))),
  });
  return { full: parseReplay(r.replay), cut };
}
const ticksOf = (lines: TeamLine[]) => lines.filter((l): l is TickLine => l.k === 'tick');
const sightsOf = (lines: TeamLine[]) => lines.filter((l): l is SightLine => l.k === 'sight');

describe('a match as one team may see it', () => {
  let game: Awaited<ReturnType<typeof play>>;
  beforeAll(async () => { game = await play('faultline', 2, 1400); }, 120_000);

  it('keeps every tick, each followed by its sight, and only the kinds of line a team may have', () => {
    for (const [f, lines] of game.cut.entries()) {
      expect(ticksOf(lines)).toHaveLength(game.full.ticks.length);
      expect(sightsOf(lines)).toHaveLength(game.full.ticks.length);
      lines.forEach((l, i) => { if (l.k === 'tick') expect(lines[i + 1]?.k).toBe('sight'); });
      expect(new Set(lines.map((l) => l.k))).toEqual(new Set(['header', 'design', 'style', 'cmd', 'tick', 'sight', 'wake', 'end'].filter((k) => lines.some((l) => l.k === k))));
      for (const l of lines) {
        expect(['mem', 'hash']).not.toContain(l.k);
        if (l.k === 'cmd') for (const c of l.commands) expect(c.faction).toBe(f);
        if (l.k === 'wake' || l.k === 'setup' || l.k === 'debrief') expect(l.faction).toBe(f);
      }
    }
  });

  it('gives the side\'s own designs but never their binaries, and of the other side only the body of what it has seen', () => {
    for (const [f, lines] of game.cut.entries()) {
      const designs = lines.filter((l) => l.k === 'design');
      for (const d of designs) {
        expect(d.wasm).toBe('');
        if (d.faction === f) expect(d.source.length).toBeGreaterThan(0);
        else expect({ name: d.name, source: d.source }).toEqual({ name: '', source: '' });
      }
      // An enemy body comes before the first tick that shows it.
      const sent = new Set<number>();
      for (const l of lines) {
        if (l.k === 'design') sent.add(l.id);
        if (l.k === 'tick') for (const u of l.units) if (u[1] === 0) expect(sent.has(u[13]), `design ${u[13]} at tick ${l.t}`).toBe(true);
      }
    }
  });

  it('shows the same picture as the replay viewer\'s "as faction N knew it", frame by frame', () => {
    const resim = new Resim(game.full);
    for (const [f, lines] of game.cut.entries()) {
      const header = lines[0] as ReplayLine & { k: 'header' }, book = new SightBook(f, header.map.width, header.map.height, b64decode);
      for (const s of sightsOf(lines)) book.add(s);
      for (let frame = 0; frame < game.full.ticks.length; frame += 37) {
        const want = resim.factionView(frame, f), got = book.at(frame)!;
        expect({ ...got, known: [...got.known], visible: [...got.visible] }, `faction ${f} frame ${frame}`).toEqual({ ...want, known: [...want.known], visible: [...want.visible] });
      }
    }
  }, 120_000);

  it('puts in each tick only what is in sight, and of the other side only what can be seen of it', () => {
    let redacted = 0, hidden = 0;
    for (const [f, lines] of game.cut.entries()) {
      const ticks = ticksOf(lines), sights = sightsOf(lines);
      ticks.forEach((t, i) => {
        const sight = sights[i], inSight = new Set(sight.units), full = game.full.ticks[i];
        expect(t.t).toBe(full.t);
        expect(sight.frame).toBe(i);
        expect(t.units.map((u) => u[0]).sort((a, b) => a - b)).toEqual(sight.units);
        hidden += full.units.filter((u) => u[2] !== f && !inSight.has(u[0])).length;
        const ownIds = new Set(full.units.filter((u) => u[2] === f).map((u) => u[0]));
        for (const u of t.units) {
          if (u[2] === f) { expect(u).toEqual(full.units.find((r) => r[0] === u[0])); continue; }
          redacted++;
          // [id, kind, faction, x, y, hp, charge, ore, cargoCrystal, facing, towing, linked, programDesign, partsDesign, firmware]
          expect([u[6], u[7], u[8], u[11], u[14]]).toEqual([0, 0, 0, 0, 0]);
          expect(u[12]).toBe(u[13]);
        }
        expect(t.wrecks.map((w) => w[0]).sort((a, b) => a - b)).toEqual(sight.wrecks);
        for (const r of [...t.tx, ...t.rx, ...t.steps, ...t.traps]) expect(ownIds.has(r[0] as number)).toBe(true);
        for (const [id] of t.logs) expect(ownIds.has(id)).toBe(true);
        for (const [a, b] of t.shots) expect(inSight.has(a) && inSight.has(b)).toBe(true);
      });
    }
    // The match met: there were other sides' units both out of sight (cut) and in sight (shown, cut down).
    expect(hidden).toBeGreaterThan(0);
    expect(redacted).toBeGreaterThan(0);
  });

  it('shows deposits at the amounts the side knows, and never what was mined where it could not see', () => {
    for (const [f, lines] of game.cut.entries()) {
      const model = new ReplayModel(replayFromLines(lines.filter((l): l is ReplayLine => l.k !== 'sight')));
      expect(model.length).toBe(game.full.ticks.length);
      const header = lines[0] as ReplayLine & { k: 'header' }, book = new SightBook(f, header.map.width, header.map.height, b64decode);
      for (const s of sightsOf(lines)) book.add(s);
      const truth = new ReplayModel(game.full);
      let differ = 0;
      for (let frame = 0; frame < model.length; frame += 53) {
        const known = new Map(book.at(frame)!.deposits.map((d) => [`${d.x},${d.y}`, d.amount]));
        model.deposits(frame).forEach((d, k) => {
          const told = known.get(`${d.x},${d.y}`);
          expect(d.amount, `${d.x},${d.y} at frame ${frame}`).toBe(told ?? (d.amount === 0 ? 0 : d.initial));
          if (d.amount !== truth.deposits(frame)[k].amount) differ++;
        });
      }
      // Somewhere the truth had moved on and the side had not seen it.
      expect(differ).toBeGreaterThan(0);
    }
  }, 60_000);
});
