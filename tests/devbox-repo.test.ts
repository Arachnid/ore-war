// A dev-box faction's designs come from its repository: save_design reads a design at a pushed commit of the match's
// branch, and the replay records the commit, the file and its blob hash for every design, and the faction's branch.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { orewar } from '../src/devbox/orewar';
import { TurnDoor, type DoorSlot } from '../src/harness/door';
import { runMatch } from '../src/harness/match';
import { systemPrompt } from '../src/harness/prompt';
import { OutsideAgent } from '../src/harness/outside';
import { blobHash, prepFromRepo, repoFiles, starterSetup } from '../src/harness/repo';
import { gitSnapshot } from '../src/harness/repo-git';
import { ScriptedAgent } from '../src/harness/scripted';
import { parseReplay } from '../src/replay/reader';
import { verifyReplay } from '../src/replay/verify';
import { httpRepo } from '../src/server/runner';
import type { MapFile } from '../src/sim/types';

const map: MapFile = JSON.parse(readFileSync(join(__dirname, '../maps/faultline.json'), 'utf8'));
const git = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const door = new TurnDoor();
let server: http.Server, url = '';
beforeAll(async () => {
  server = http.createServer(door.handler());
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => { server.close(); });

/** A player's repository (a bare remote holding the starter setup on main) and the box's clone, on a match branch. */
function playerRepo(branch: string): { remote: string; work: string } {
  const root = mkdtempSync(join(tmpdir(), 'ore-box-'));
  const remote = join(root, 'remote.git'), work = join(root, 'work');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
  execFileSync('git', ['clone', '-q', remote, work], { stdio: 'ignore' });
  for (const [k, v] of [['user.name', 't'], ['user.email', 't@t'], ['commit.gpgsign', 'false']]) git(work, 'config', k, v);
  git(work, 'checkout', '-q', '-b', 'main');
  for (const [path, body] of repoFiles(starterSetup())) {
    execFileSync('mkdir', ['-p', join(work, path, '..')]);
    writeFileSync(join(work, path), body);
  }
  git(work, 'add', '-A'); git(work, 'commit', '-qm', 'starter'); git(work, 'push', '-q', 'origin', 'main');
  git(work, 'checkout', '-q', '-b', branch); git(work, 'push', '-q', '-u', 'origin', branch);
  return { remote, work };
}

async function sh(slot: DoorSlot, cwd: string, branch: string, ...argv: string[]): Promise<{ code: number; out: string }> {
  const lines: string[] = [];
  const code = await orewar(argv, { OREWAR_GAME_URL: url, OREWAR_TOKEN: slot.token, OREWAR_BRANCH: branch }, (t) => lines.push(t), cwd);
  return { code, out: lines.join('\n') };
}

describe('designs from the repository', () => {
  it('hashes a file as git does', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ore-hash-'));
    writeFileSync(join(dir, 'f'), 'tick tock\n');
    expect(await blobHash('tick tock\n')).toBe(execFileSync('git', ['hash-object', join(dir, 'f')], { encoding: 'utf8' }).trim());
  });

  it('are saved only from a pushed commit of the match\'s branch, and every design records where it came from', async () => {
    const branch = 'match/m1';
    const { remote, work } = playerRepo(branch);
    const start = git(remote, 'rev-parse', 'main');
    const setup = await prepFromRepo(gitSnapshot(remote, start), 'boxed');
    const slot = door.slot();
    slot.repo = (commit) => gitSnapshot(remote, commit);
    const scout = readFileSync(join(work, 'bots/miner.ts'), 'utf8').replace('// Miner', '// Scout');
    let saved = '', failure: unknown = null;
    const agent = new OutsideAgent({
      model: 'boxed', slot, budgets: { toolCallsPerWake: 12 }, turnMs: 60_000,
      harness: { turn: async (_prompt, _signal) => { try {
        if (saved || failure) return {};
        // Only the repository's way of saving is offered, and the tools that would change a design by hand are not.
        const help = await sh(slot, work, branch, 'help');
        expect(help.out).toContain('save_design');
        expect(help.out).not.toMatch(/edit_design|set_parts|set_look/);
        expect((await sh(slot, work, branch, 'edit_design', '{"name":"miner","edits":[]}')).out).toMatch(/your designs come from your repository/);
        // A new design, written but not committed, cannot play.
        writeFileSync(join(work, 'bots/scout.ts'), scout);
        const m = JSON.parse(readFileSync(join(work, 'orewar.json'), 'utf8'));
        m.designs.push({ name: 'scout', kind: 'bot', source: 'bots/scout.ts', parts: { drive: 1, plant: 1, battery: 1, armour: 0, weapon: 0, cargo: 0, hitch: 0, antenna: 0, sensor: 1, cpu: 1 } });
        writeFileSync(join(work, 'orewar.json'), JSON.stringify(m, null, 2) + '\n');
        const dirty = await sh(slot, work, branch, 'save_design', '--name', 'scout');
        expect(dirty.code).toBe(2);
        expect(dirty.out, dirty.out).toMatch(/not committed[\s\S]*orewar\.json/);
        // Nor from another branch.
        git(work, 'checkout', '-q', 'main');
        expect((await sh(slot, work, branch, 'save_design', '--name', 'scout')).out).toMatch(/this match plays from match\/m1/);
        git(work, 'checkout', '-q', branch);
        // Committed: orewar pushes it and names the commit, and the game reads the design there.
        git(work, 'add', '-A'); git(work, 'commit', '-qm', 'scout');
        const ok = await sh(slot, work, branch, 'save_design', '--name', 'scout');
        expect(ok.code, ok.out).toBe(0);
        saved = git(work, 'rev-parse', 'HEAD');
        expect(ok.out).toContain(`bots/scout.ts at ${saved.slice(0, 12)}: saved`);
        expect(ok.out.split('\n').at(-1)).toBe(`saved "scout" at ${saved.slice(0, 7)}: builds queued from now on use it; bots already built or queued keep their version.`);
        expect(git(remote, 'rev-parse', branch)).toBe(saved); // pushed, so the branch keeps it
        // The game takes the commit it is given, not text: a design is read whole from the repository.
        expect((await sh(slot, work, branch, 'save_design', '{"name":"scout","commit":"' + saved + '","source":"x"}')).out).toMatch(/^not run \(not counted\): unknown argument "source"\. save_design takes --name \(required\), --commit \(required\)/);
        expect((await sh(slot, work, branch, 'queue_build', '--design', 'scout')).code).toBe(0);
        await sh(slot, work, branch, 'end_turn');
        return {};
      } catch (e) { failure = e; return {}; } } },
    });
    const r = await runMatch({
      map, seed: 2, sites: [0, 1], rules: { tickCap: 200 },
      factions: [
        { name: 'box', model: 'boxed', prep: setup, repo: { branch, commit: start }, makeAgent: () => agent },
        { name: 'scripted', model: 'scripted', prep: null, makeAgent: () => new ScriptedAgent(async () => {}) },
      ],
    });
    if (failure) throw failure;
    const replay = parseReplay(r.replay);
    expect(replay.header.factions[0].repo).toEqual({ branch, commit: start });
    expect(replay.header.factions[1].repo).toBeUndefined();
    const mine = replay.designs.filter((d) => d.faction === 0);
    const scoutLine = mine.find((d) => d.name === 'scout')!;
    expect(scoutLine.origin).toEqual({ commit: saved, path: 'bots/scout.ts', blob: await blobHash(scout) });
    // The designs it started with came from main, at the commit its branch started from.
    const base = mine.find((d) => d.kind === 'base')!;
    expect(base.origin).toMatchObject({ commit: start, path: `base/${base.name}.ts` });
    expect(base.origin!.blob).toBe(git(remote, 'rev-parse', `${start}:base/${base.name}.ts`));
    expect((await verifyReplay(replay)).ok).toBe(true);
  });

  it('are read by the runner from the hosted app, which says why it will not', async () => {
    const seen: string[] = [];
    const answers: Record<string, Response> = {};
    const fetcher = (async (u: string) => { seen.push(u); return answers[new URL(u).searchParams.get('path')!] ?? new Response('', { status: 404 }); }) as unknown as typeof fetch;
    const snap = httpRepo('http://box.internal/p/m/_orewar/repo', fetcher)('c'.repeat(40));
    answers['a b.ts'] = new Response('text');
    expect(await snap.read('a b.ts')).toBe('text');
    expect(seen[0]).toBe(`http://box.internal/p/m/_orewar/repo?commit=${'c'.repeat(40)}&path=a%20b.ts`);
    expect(await snap.read('none.ts')).toBeNull();
    answers['x.ts'] = new Response('commit cccc is not on your branch', { status: 409 });
    await expect(snap.read('x.ts')).rejects.toThrow(/not on your branch/);
  });
});

describe('looks from the repository', () => {
  it('save_design sends the look\'s picture back, and set_livery applies the livery and base look in orewar.json', async () => {
    const branch = 'match/m2';
    const { remote, work } = playerRepo(branch);
    const start = git(remote, 'rev-parse', 'main');
    const setup = await prepFromRepo(gitSnapshot(remote, start), 'boxed');
    const slot = door.slot();
    slot.repo = (commit) => gitSnapshot(remote, commit);
    const pictures = mkdtempSync(join(tmpdir(), 'ore-pictures-'));
    const run = async (...argv: string[]) => {
      const lines: string[] = [];
      const code = await orewar(argv, { OREWAR_GAME_URL: url, OREWAR_TOKEN: slot.token, OREWAR_BRANCH: branch, OREWAR_PICTURES: pictures }, (t) => lines.push(t), work);
      return { code, out: lines.join('\n') };
    };
    const picture = (out: string) => {
      const file = /Picture: (\S+\.png)/.exec(out)?.[1];
      expect(file, out).toBeDefined();
      expect(file!.startsWith(pictures)).toBe(true);
      expect([...readFileSync(file!).subarray(1, 4)].map((c) => String.fromCharCode(c)).join('')).toBe('PNG');
    };
    const edit = (f: (m: Record<string, any>) => void, msg: string) => {
      const m = JSON.parse(readFileSync(join(work, 'orewar.json'), 'utf8'));
      f(m);
      writeFileSync(join(work, 'orewar.json'), JSON.stringify(m, null, 2) + '\n');
      git(work, 'add', '-A'); git(work, 'commit', '-qm', msg);
    };
    const outs: Record<string, { code: number; out: string }> = {};
    let failure: unknown = null, done = false;
    const agent = new OutsideAgent({
      model: 'boxed', slot, budgets: { toolCallsPerWake: 12 }, turnMs: 60_000,
      harness: { turn: async () => { try {
        if (done || failure) return {};
        outs.design = await run('save_design', '--name', 'miner');
        edit((m) => { m.livery = { primary: '#3a9b5c', accent: '#abcdef' }; delete m.baseLook; }, 'livery');
        outs.plain = await run('set_livery');
        edit((m) => { m.baseLook = { colour: Array(24).fill('PPPPPPTTTTTT'), height: Array(24).fill('222222333333') }; }, 'base');
        outs.based = await run('set_livery');
        outs.extra = await run('set_livery', '--primary', '#000000');
        await run('end_turn');
        done = true;
        return {};
      } catch (e) { failure = e; return {}; } } },
    });
    await runMatch({
      map, seed: 2, sites: [0, 1], rules: { tickCap: 50 },
      factions: [
        { name: 'box', model: 'boxed', prep: setup, repo: { branch, commit: start }, makeAgent: () => agent },
        { name: 'scripted', model: 'scripted', prep: null, makeAgent: () => new ScriptedAgent(async () => {}) },
      ],
    });
    if (failure) throw failure;
    expect(outs.design.code, outs.design.out).toBe(0);
    picture(outs.design.out);
    expect(outs.plain.code, outs.plain.out).toBe(0);
    expect(outs.plain.out).toMatch(/orewar\.json at [0-9a-f]{12}: livery: primary #3a9b5c, accent #abcdef; base look: the default/);
    expect(outs.based.code, outs.based.out).toBe(0);
    expect(outs.based.out).toContain('base look: your own');
    picture(outs.based.out);
    expect(outs.extra.code).toBe(1);
    expect(outs.extra.out).toMatch(/^not run \(not counted\): unknown argument "\w+"\. set_livery takes --commit \(required\)/);
  });

  it('the rules tell a repository player to keep looks in orewar.json', () => {
    const budgets = { toolCallsPerWake: 10, outputTokensPerWake: 1000, maxTokensPerCall: 1000, contextTokens: 10_000 };
    const repo = systemPrompt({ mode: 'match', budgets, repo: true }), plain = systemPrompt({ mode: 'match', budgets });
    expect(repo).toMatch(/Your looks live in orewar\.json/);
    expect(repo).toContain('"baseLook"');
    expect(repo).toMatch(/saved with no "look" gets the plain default/);
    expect(repo).not.toContain('change it alone with set_look');
    expect(plain).toContain('change it alone with set_look');
    expect(plain).not.toContain('orewar.json');
    // A dev-box player is told what its dev box offers: no edit_design, set_parts or set_look, its own signing key,
    // game commands counted per wake-up and its setup turn in place of prep.
    expect(repo).not.toMatch(/edit_design|set_parts/);
    expect(plain).toContain('edit_design changes part of a saved source');
    expect(repo).toContain('a signing key made for your repository alone');
    expect(plain).toContain('including the same signing key');
    expect(repo).toContain('a wake-up. Your shell, your files and git are never counted');
    const setup = systemPrompt({ mode: 'prep', budgets, repo: true });
    expect(setup).toContain('# This turn: your setup');
    expect(setup).not.toContain('one preparation session');
    expect(setup).toContain('keep the old version there under another name');
    expect(systemPrompt({ mode: 'prep', budgets })).toContain('one preparation session');
  });
});
