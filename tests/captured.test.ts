// Enemy programs as files for an agent's repository: wrecks read with read_capture, and in the debrief the base
// program of a base its side destroyed (Nick, 2026-12-14: never for a tiebreak win).
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { debriefPrompt } from '../src/devbox/debrief';
import { orewar, writeRepoFiles } from '../src/devbox/orewar';
import { capturedDir, capturedFiles, fileName, mergeManifest, saveDir, savedLine } from '../src/harness/captured';
import { TurnDoor } from '../src/harness/door';
import { Library } from '../src/harness/library';
import { ToolExecutor } from '../src/harness/tools';
import { addDesign, BASIC, IDLE, open, run, world } from './helpers';

const SHOOT_BASE = `export function tick(): void { const n = scan(); for (let i = 0; i < n; i++) { if (seenKind(i) == BASE && seenFaction(i) != faction()) { fire(seenId(i)); return; } } }`;
const BASE_SRC = `// the enemy's base\nexport function tick(): void {}`;

describe('captured files', () => {
  it('name folders and files safely, and put a faction under captured/ unless told otherwise', () => {
    expect(fileName('Claude Sonnet 5.5')).toBe('Claude-Sonnet-5.5');
    expect(fileName('../..')).toBe('unnamed');
    expect(capturedDir('Gemini 3.5 Flash')).toBe('captured/gemini-3.5-flash');
    expect(saveDir(undefined, 'Red')).toBe('captured/red');
    expect(saveDir('', 'Red')).toBe('captured/red');
    expect(saveDir('loot/red/', 'Red')).toBe('loot/red');
    expect(() => saveDir('../out', 'Red')).toThrow(/save_to/);
    expect(() => saveDir(5, 'Red')).toThrow(/save_to/);
  });

  it('lay designs out as a repository does, once each, with an orewar.json entry for each', () => {
    const files = capturedFiles('captured/red', [
      { name: 'raider', kind: 'bot', parts: BASIC, source: 'a' },
      { name: 'raider', kind: 'bot', parts: BASIC, source: 'b' },
      { name: 'boss', kind: 'base', parts: null, source: 'c\n' },
    ]);
    expect(files).toEqual([
      { path: 'captured/red/bots/raider.ts', text: 'a\n' },
      { path: 'captured/red/base/boss.ts', text: 'c\n' },
      { path: 'captured/red/orewar.json', designs: [
        { name: 'raider', kind: 'bot', source: 'captured/red/bots/raider.ts', parts: BASIC },
        { name: 'boss', kind: 'base', source: 'captured/red/base/boss.ts' },
      ] },
    ]);
    expect(savedLine(files)).toBe('Saved to your repository (not committed): captured/red/bots/raider.ts, captured/red/base/boss.ts, captured/red/orewar.json');
  });

  it('merge into an orewar.json, replacing a design of the same name and keeping the rest', () => {
    const a = { name: 'a', kind: 'bot' as const, source: 'x/a.ts' }, b = { name: 'b', kind: 'bot' as const, source: 'x/b.ts' };
    expect(JSON.parse(mergeManifest(null, [a]))).toEqual({ version: 1, base: null, designs: [a] });
    expect(JSON.parse(mergeManifest('not json', [a]))).toEqual({ version: 1, base: null, designs: [a] });
    expect(JSON.parse(mergeManifest('{"version":1}', [a])).designs).toEqual([a]);
    const kept = mergeManifest(mergeManifest(null, [a, b]), [{ ...a, source: 'y/a.ts' }]);
    expect(JSON.parse(kept).designs).toEqual([b, { ...a, source: 'y/a.ts' }]);
    expect(kept.endsWith('\n')).toBe(true);
  });

  it('are written at the top of the repository, or where the command runs outside one', () => {
    const repo = mkdtempSync(join(tmpdir(), 'cap-')), sub = join(repo, 'src');
    execFileSync('git', ['init', '-q', repo]);
    execFileSync('mkdir', [sub]);
    writeRepoFiles(sub, capturedFiles('captured/red', [{ name: 'r', kind: 'bot', parts: BASIC, source: 'one' }]));
    writeRepoFiles(sub, capturedFiles('captured/red', [{ name: 's', kind: 'bot', parts: BASIC, source: 'two' }]));
    expect(readFileSync(join(repo, 'captured/red/bots/r.ts'), 'utf8')).toBe('one\n');
    expect(JSON.parse(readFileSync(join(repo, 'captured/red/orewar.json'), 'utf8')).designs.map((d: { name: string }) => d.name)).toEqual(['r', 's']);
    const plain = mkdtempSync(join(tmpdir(), 'cap-'));
    writeRepoFiles(plain, [{ path: 'x/y.ts', text: 'z' }]);
    expect(readFileSync(join(plain, 'x/y.ts'), 'utf8')).toBe('z');
    expect(() => writeRepoFiles(plain, [{ path: '/etc/passwd', text: 'no' }])).toThrow();
  });
});

async function linked() {
  const m = world(open(30, 12), { sites: [{ x: 2, y: 2 }, { x: 27, y: 9 }] });
  m.state.factions[1].name = 'Red Team';
  return { m, tools: new ToolExecutor(await Library.withExamples(), { match: m, faction: 0 }) };
}

describe('read_capture', () => {
  it('hands back the wreck\'s program and the firmware it carried as files under captured/<faction>', async () => {
    const { m, tools } = await linked();
    const prog = await addDesign(m, 1, IDLE), fw = await addDesign(m, 1, `${IDLE}\n// fw`);
    m.state.factions[0].captures.push({ id: 5, fromFaction: 1, designId: prog, partsDesign: prog, firmware: fw, memory: new Uint8Array(8), globals: [], tick: 1 });
    const r = await tools.call('read_capture', { id: 5 });
    expect(r.isError).toBeUndefined();
    const [p, f] = [m.designs[prog].name, m.designs[fw].name];
    expect(r.files!.map((x) => x.path)).toEqual([`captured/red-team/bots/${p}.ts`, `captured/red-team/bots/${f}.ts`, 'captured/red-team/orewar.json']);
    expect(r.files![0].text).toBe(`${IDLE}\n`);
    // What it learned of how that design was built: the report may now name the part levels of bots built the same way.
    expect(tools.studiedParts.get(prog)).toMatch(new RegExp(`^"${p}" \\(.*; as studied in wreck 5\\)$`));
    expect(tools.studiedParts.size).toBe(1);
    const other = await tools.call('read_capture', { id: 5, save_to: 'study' });
    expect(other.files!.at(-1)!.path).toBe('study/orewar.json');
    const bad = await tools.call('read_capture', { id: 5, save_to: '../x' });
    expect(bad.isError).toBe(true);
    expect(bad.text).toMatch(/save_to/);
  });

  it('writes them into the repository through `orewar`, saying where', async () => {
    const { m, tools } = await linked();
    const prog = await addDesign(m, 1, IDLE);
    m.state.factions[0].captures.push({ id: 7, fromFaction: 1, designId: prog, partsDesign: prog, firmware: prog, memory: new Uint8Array(8), globals: [], tick: 1 });
    const door = new TurnDoor(), slot = door.slot();
    const server = http.createServer(door.handler());
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    try {
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      slot.open(tools, 5);
      const work = mkdtempSync(join(tmpdir(), 'cap-'));
      execFileSync('git', ['init', '-q', work]);
      const lines: string[] = [];
      expect(await orewar(['read_capture', '--id', '7'], { OREWAR_GAME_URL: url, OREWAR_TOKEN: slot.token }, (t) => lines.push(t), work)).toBe(0);
      expect(lines.at(-1)).toMatch(/^Saved to your repository \(not committed\): captured\/red-team\/bots\/.+\.ts, captured\/red-team\/orewar\.json$/);
      expect(JSON.parse(readFileSync(join(work, 'captured/red-team/orewar.json'), 'utf8')).designs[0].name).toBe(m.designs[prog].name);
      // A file in the way: the answer is still printed, with why nothing was saved.
      writeFileSync(join(work, 'blocked'), 'x');
      lines.length = 0;
      expect(await orewar(['read_capture', '--id', '7', '--save_to', 'blocked'], { OREWAR_GAME_URL: url, OREWAR_TOKEN: slot.token }, (t) => lines.push(t), work)).toBe(0);
      expect(lines.at(-1)).toMatch(/^\(files came back but could not be saved/);
      expect(existsSync(join(work, 'blocked/orewar.json'))).toBe(false);
    } finally { server.close(); }
  });
});

describe('a destroyed base', () => {
  it('records who shot it down and the program it ran; a conceded base names nobody', async () => {
    const m = world(open(14, 8), { sites: [{ x: 1, y: 2 }, { x: 6, y: 2 }] });
    const boss = await addDesign(m, 1, BASE_SRC, {}, 'base');
    expect(m.apply([{ t: 'baseProgram', faction: 1, designId: boss }])[0]).toMatchObject({ ok: true });
    const gun = await addDesign(m, 0, SHOOT_BASE, { weapon: 1, sensor: 3 });
    m.spawn(0, gun, 4, 2);
    m.unit(m.state.factions[1].baseId)!.hp = 1;
    run(m, 3);
    const f = m.state.factions[1];
    expect(f.alive).toBe(false);
    expect(f.fell).toEqual({ tick: f.eliminatedAt, designId: boss, by: [0] });

    const c = world(open(14, 8));
    c.apply([{ t: 'concede', faction: 1 }]);
    run(c, 2);
    expect(c.state.factions[1].fell).toEqual({ tick: c.state.factions[1].eliminatedAt, designId: -1, by: [] });
  });
});

describe('read_fallen_base', () => {
  const fallen = [
    { name: 'Red Team', tick: 900, program: { name: 'boss', kind: 'base' as const, parts: null, source: Array.from({ length: 3 }, (_x, i) => `// line ${i + 1}`).join('\n') } },
    { name: 'Blue', tick: 950, program: { name: 'chief', kind: 'base' as const, parts: null, source: 'chief' } },
  ];

  it('is offered only in a debrief after destroying a base', async () => {
    const plain = new ToolExecutor(new Library());
    expect(plain.defs().map((d) => d.name)).not.toContain('read_fallen_base');
    expect((await plain.call('read_fallen_base', {})).text).toMatch(/only available in a debrief/);
    const won = new ToolExecutor(new Library(), undefined, { fallen });
    expect(won.defs().map((d) => d.name)).toContain('read_fallen_base');
  });

  it('shows the base program and hands it back as files, by faction if there were several', async () => {
    const t = new ToolExecutor(new Library(), undefined, { fallen });
    const first = await t.call('read_fallen_base', {});
    expect(first.text).toMatch(/^Red Team's base fell at tick 900, running the base program "boss"\. Your side also destroyed: Blue\.\n--- source ---\n\/\/ line 1/);
    expect(first.files!.map((f) => f.path)).toEqual(['captured/red-team/base/boss.ts', 'captured/red-team/orewar.json']);
    const blue = await t.call('read_fallen_base', { faction: 'Blue', save_to: 'loot' });
    expect(blue.files!.map((f) => f.path)).toEqual(['loot/base/chief.ts', 'loot/orewar.json']);
    expect((await t.call('read_fallen_base', { faction: 1 })).text).toMatch(/^Blue's base/);
    expect((await t.call('read_fallen_base', { faction: 'Green' })).text).toBe('no base of "Green" that your side destroyed. Destroyed: 0 Red Team, 1 Blue');
    expect((await t.call('read_fallen_base', { save_to: '/abs' })).isError).toBe(true);
    expect((await t.call('read_fallen_base', { from_line: 0 })).text).toMatch(/from_line/);
  });

  it('is named in the debrief prompt only when there is one', () => {
    const result = { ticks: 900, ranking: [0, 1], places: [0, 1], skippedWakeUps: 0 };
    const plain = debriefPrompt({ result, me: 0, names: ['a', 'Red'], minutes: 10 });
    expect(plain).not.toContain('read_fallen_base');
    const one = debriefPrompt({ result, me: 0, names: ['a', 'Red'], minutes: 10, fallen: ['Red'] });
    expect(one).toContain("Your side destroyed Red's base, so you get the base program it was running when it fell. `orewar read_fallen_base` shows it");
    const two = debriefPrompt({ result, me: 0, names: ['a', 'Red', 'Blue'], minutes: 10, fallen: ['Red', 'Blue'] });
    expect(two).toContain('the bases of Red and Blue');
    expect(two).toContain('`orewar read_fallen_base --faction <name>`');
  });
});
