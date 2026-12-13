import { describe, expect, it } from 'vitest';
import { Library, type PrepFile } from '../src/harness/library';
import { runMatch, type FactionSetup } from '../src/harness/match';
import { ScriptedAgent, type Policy } from '../src/harness/scripted';
import { defaultLook } from '../src/look/defaults';
import { DEFAULT_LIVERY } from '../src/look/types';
import { FACTION_COLOURS } from '../src/palette';
import type { ReplayLine } from '../src/replay/format';
import { parseReplay, replayFromLines } from '../src/replay/reader';
import { Resim } from '../src/replay/resim';
import { verifyReplay } from '../src/replay/verify';
import type { MapFile } from '../src/sim/types';
import { ReplayModel } from '../viewer/src/model';
import { open } from './helpers';
import { PLAIN, hull } from './look-helpers';

const MAP: MapFile = {
  name: 'duel', width: 30, height: 14, rows: open(30, 14),
  deposits: [{ x: 6, y: 3, kind: 'ore', amount: 400 }, { x: 23, y: 10, kind: 'ore', amount: 400 }],
  sites: [{ x: 2, y: 3 }, { x: 27, y: 10 }],
};
const BASE_LOOK = () => hull({ 10: ['......PPPPTT', '000000222244'], 11: ['......PPPPTT', '000000222244'] }, 24, 12);
const STRIPED = () => hull({ 5: ['....TTTT', '00003333'], 6: ['....PPPP', '00002222'] });
const scripted = (name: string, policy: Policy, prep: PrepFile | null = null): FactionSetup => ({ name, model: 'scripted', prep, makeAgent: () => new ScriptedAgent(policy) });

/** A prep file: the example library, with a look on the miner, colours and a base look. */
async function dressed(): Promise<PrepFile> {
  const lib = await Library.withExamples();
  lib.setLook('miner', PLAIN());
  lib.setLivery({ primary: '#aa3300', accent: '#00ff88', base: BASE_LOOK() });
  return lib.toFile('scripted');
}
/** The example library as it was before looks: no look on any design, the default colours. */
async function bare(): Promise<PrepFile> {
  const file = (await Library.withExamples()).toFile('scripted');
  return { ...file, livery: undefined, designs: file.designs.map(({ look: _look, ...d }) => d) };
}
/** Red builds a miner at tick 0, gives it a new look at tick 100 and builds another; then changes its colours at tick 200. */
const red: Policy = async (obs, tools) => {
  if (obs.tick === 0) await tools.call('queue_build', { design: 'miner' });
  if (obs.tick === 100) { await tools.call('set_look', { design: 'miner', look: STRIPED() }); await tools.call('queue_build', { design: 'miner' }); }
  if (obs.tick === 200) await tools.call('set_livery', { primary: '#2255cc' });
};
const blue: Policy = async (obs, tools) => { if (obs.tick === 0) await tools.call('queue_build', { design: 'miner' }); };
const play = async (prep: PrepFile) => runMatch({ map: MAP, seed: 9, sites: [0, 1], rules: { tickCap: 300 }, factions: [scripted('red', red, prep), scripted('blue', blue, await bare())] });

describe('looks in a replay', () => {
  it('writes each design\'s look, and each faction\'s style as the match starts', async () => {
    const replay = parseReplay((await play(await dressed())).replay);
    const miners = replay.designs.filter((d) => d.name === 'miner');
    expect(miners.filter((d) => d.faction === 0).map((d) => d.look)).toEqual([PLAIN(), STRIPED()]);
    expect(miners.filter((d) => d.faction === 1).map((d) => 'look' in d)).toEqual([false]);
    expect(replay.designs.filter((d) => d.kind === 'base').every((d) => !('look' in d))).toBe(true);
    expect(replay.styles.filter((s) => s.tick === 0)).toEqual([
      { k: 'style', tick: 0, faction: 0, livery: { primary: '#aa3300', accent: '#00ff88' }, team: FACTION_COLOURS[0], baseLook: BASE_LOOK() },
      { k: 'style', tick: 0, faction: 1, livery: DEFAULT_LIVERY, team: FACTION_COLOURS[1] },
    ]);
  });

  it('a look changed mid-match is a new design: bots built after wear it, bots built before do not', async () => {
    const replay = parseReplay((await play(await dressed())).replay), model = new ReplayModel(replay);
    const [first, second] = replay.designs.filter((d) => d.name === 'miner' && d.faction === 0).map((d) => d.id);
    const bots = model.units(model.length - 1).filter((u) => u.faction === 0 && u.kind === 'bot');
    expect(bots.map((u) => u.partsDesign).sort()).toEqual([first, second].sort());
    expect(model.lookOf(first)).toEqual(PLAIN());
    expect(model.lookOf(second)).toEqual(STRIPED());
  });

  it('a change of colours mid-match is recorded with its tick, and the model gives the style of any moment', async () => {
    const replay = parseReplay((await play(await dressed())).replay), model = new ReplayModel(replay);
    expect(replay.styles.map((s) => [s.tick, s.faction])).toEqual([[0, 0], [0, 1], [200, 0]]);
    expect(model.factionStyle(0, 199).livery.primary).toBe('#aa3300');
    expect(model.factionStyle(0, 200).livery).toEqual({ primary: '#2255cc', accent: '#00ff88' });
    expect(model.factionStyle(0)).toEqual({ livery: { primary: '#2255cc', accent: '#00ff88' }, team: FACTION_COLOURS[0], baseLook: BASE_LOOK() });
    expect(model.factionStyle(1)).toEqual({ livery: DEFAULT_LIVERY, team: FACTION_COLOURS[1], baseLook: defaultLook(null) });
  });

  it('looks change nothing in the match: it verifies, and plays tick for tick like the same match without them', async () => {
    const withLooks = parseReplay((await play(await dressed())).replay);
    expect((await verifyReplay(withLooks)).ok).toBe(true);
    // The same match with no looks anywhere: red's set_look still makes a new version of the design, so the commands agree.
    const plain = parseReplay((await play(await bare())).replay);
    expect(withLooks.hashes).toEqual(plain.hashes);
    expect(withLooks.cmds).toEqual(plain.cmds);
    const resim = new Resim(withLooks);
    expect(resim.verifyAll().mismatches).toEqual([]);
  });

  it('a replay from before looks loads, verifies and is drawn with the defaults', async () => {
    const bytes = (await play(await dressed())).replay, lines: ReplayLine[] = [];
    const now = parseReplay(bytes);
    lines.push(now.header, ...now.designs.map((d) => { const { look: _look, ...old } = d; return old; }), ...now.cmds, ...now.wakes, ...now.ticks, ...now.mems, ...now.hashes, now.end!);
    const old = replayFromLines(lines);
    expect(old.styles).toEqual([]);
    expect((await verifyReplay(old)).ok).toBe(true);
    const model = new ReplayModel(old), miner = old.designs.find((d) => d.name === 'miner')!, base = old.designs.find((d) => d.kind === 'base')!;
    expect(model.lookOf(miner.id)).toEqual(defaultLook(miner.parts));
    expect(model.lookOf(base.id)).toEqual(defaultLook(null));
    expect(model.lookOf(9999)).toEqual(defaultLook(null));
    for (const f of [0, 1]) expect(model.factionStyle(f)).toEqual({ livery: DEFAULT_LIVERY, team: FACTION_COLOURS[f], baseLook: defaultLook(null) });
  });
});
