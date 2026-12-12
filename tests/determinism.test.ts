// A replay must re-run to the same match, and verify must notice when it does not. From the final review.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compileProgram } from '../src/bot/compile';
import { runMatch } from '../src/harness/match';
import { ScriptedAgent, type Policy } from '../src/harness/scripted';
import { b64decode, b64encode, type Replay } from '../src/replay/format';
import { parseReplay } from '../src/replay/reader';
import { verifyReplay } from '../src/replay/verify';
import { stateHash } from '../src/sim/hash';
import { loadMap } from '../src/sim/map';
import { Match } from '../src/sim/sim';
import type { MapFile } from '../src/sim/types';
import { addDesign, open, world } from './helpers';

const map: MapFile = JSON.parse(readFileSync(join(__dirname, '../maps/ridge-four.json'), 'utf8'));
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const NONCE_BASE = `let nonce: i32 = random();\nexport function tick(): void { if (now() % 50 == 0) transmit(1, nonce, 5); }`;
const idle: Policy = async () => {};

async function play(policies: Policy[], ticks: number) {
  const r = await runMatch({
    map, seed: 3, sites: policies.map((_p, i) => i), rules: { tickCap: ticks },
    factions: policies.map((p, i) => ({ name: 'f' + i, model: 'scripted', prep: null, makeAgent: () => new ScriptedAgent(p) })),
  });
  return parseReplay(r.replay);
}
/** Re-run a replay the way verify does and count the ticks whose radio traffic differs from what was recorded. */
function differingTicks(replay: Replay): number {
  const h = replay.header;
  const m = new Match({ map: loadMap(h.map, h.factions.length), seed: h.seed, factions: h.factions.map((f) => ({ name: f.name, site: f.site })), rules: h.rules });
  for (const d of [...replay.designs].sort((a, b) => a.id - b.id)) m.registerDesign({ faction: d.faction, name: d.name, kind: d.kind, parts: d.parts, source: d.source, wasm: b64decode(d.wasm) });
  let diff = 0;
  while (m.state.tick < replay.ticks.length) {
    for (const c of replay.cmds.filter((c) => c.tick === m.state.tick)) m.apply(c.commands);
    const rec = m.tick();
    if (JSON.stringify(replay.ticks[rec.t].tx) !== JSON.stringify(rec.tx)) diff++;
  }
  return diff;
}

describe('replays re-run exactly', () => {
  it('when two agents act in the same wake-up, whichever answers first', async () => {
    const setBase = (delayMs: number): Policy => async (_obs, tools, wake) => {
      if (wake !== 1) return;
      await sleep(delayMs);
      await tools.call('save_design', { name: 'mybase', kind: 'base', source: NONCE_BASE });
      await tools.call('set_base_program', { design: 'mybase' });
    };
    const replay = await play([setBase(40), setBase(0)], 300); // faction 0's agent is the slower one
    expect(replay.ticks.some((t) => t.tx.length > 0)).toBe(true);
    expect(differingTicks(replay)).toBe(0);
    expect(await verifyReplay(replay)).toMatchObject({ ok: true });
  });

  it('when a command is refused by the game', async () => {
    let said = '';
    const bad: Policy = async (_obs, tools, wake) => {
      if (wake !== 1) return;
      await tools.call('save_design', { name: 'spin', kind: 'base', source: `let n = mapW();\nwhile (n > 0) { n = mapW(); }\nexport function tick(): void {}` });
      const r = await tools.call('set_base_program', { design: 'spin' });
      said = (r.isError ? 'ERROR ' : '') + r.text;
    };
    const replay = await play([bad, idle], 300);
    expect(said).toMatch(/^ERROR .*start-up/);
    expect(await verifyReplay(replay)).toMatchObject({ ok: true });
  });
});

describe('the state fingerprint', () => {
  it('differs when only a program\'s module-level variable differs', async () => {
    const hashes: string[] = [];
    for (const order of [[0, 1], [1, 0]]) {
      const m = world(open(16, 16));
      const ids = [await addDesign(m, 0, NONCE_BASE, {}, 'base'), await addDesign(m, 1, NONCE_BASE, {}, 'base')];
      for (const f of order) expect(m.apply([{ t: 'baseProgram', faction: f, designId: ids[f] }])[0].ok).toBe(true);
      hashes.push(stateHash(m));
    }
    expect(hashes[0]).not.toBe(hashes[1]);
  });
});

describe('verify', () => {
  const builder: Policy = async (_obs, tools, wake) => { if (wake === 0) await tools.call('queue_build', { design: 'miner', count: 2 }); };

  it('notices a short replay whose commands were removed', async () => {
    const replay = await play([builder, idle], 90);
    expect(await verifyReplay(replay)).toMatchObject({ ok: true });
    expect((await verifyReplay(replay)).checked).toBeGreaterThan(0);
    const cut = { ...replay, cmds: [] };
    expect((await verifyReplay(cut)).ok).toBe(false);
  });

  it('refuses a replay with no checkpoints at all', async () => {
    const replay = await play([idle, idle], 90);
    const r = await verifyReplay({ ...replay, hashes: [] });
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/checkpoint/);
  });

  it('refuses a replay whose recorded program is not what its source compiles to', async () => {
    const replay = await play([builder, idle], 90);
    const other = await compileProgram(`export function tick(): void { move(E); }`);
    if (!other.ok) throw new Error(other.errors);
    const designs = replay.designs.map((d, i) => (i === 0 ? { ...d, wasm: b64encode(other.wasm) } : d));
    const r = await verifyReplay({ ...replay, designs });
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/source/);
  });
});
