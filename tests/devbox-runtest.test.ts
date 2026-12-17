// `orewar run_test` in a dev box: a test run here from the working tree, its designs as they are now, uncommitted
// changes included, with nothing cut from its output.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { orewar } from '../src/devbox/orewar';
import { localRunTestDef, runTestHere } from '../src/devbox/runtest';
import { TurnDoor } from '../src/harness/door';
import { Library } from '../src/harness/library';
import { repoFiles, starterSetup } from '../src/harness/repo';
import { ToolExecutor } from '../src/harness/tools';

const WALK = `export function run(): void {
  world(20, 10);
  const m = spawn("miner", 0, 2, 5);
  step(3);
  printUnit(m);
  expect(unitRuns(m, "miner"), 1, "runs the miner");
}
`;

/** A working tree holding the starter setup and a test listed in orewar.json; not a git repository. */
function tree(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orewar-test-'));
  for (const [path, body] of repoFiles(starterSetup())) { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), body); }
  mkdirSync(join(dir, 'tests'), { recursive: true });
  writeFileSync(join(dir, 'tests/walk.ts'), WALK);
  const m = JSON.parse(readFileSync(join(dir, 'orewar.json'), 'utf8'));
  writeFileSync(join(dir, 'orewar.json'), JSON.stringify({ ...m, tests: [{ name: 'walk', source: 'tests/walk.ts' }] }));
  return dir;
}
const sourceOf = (dir: string, design: string): string => JSON.parse(readFileSync(join(dir, 'orewar.json'), 'utf8')).designs.find((d: { name: string }) => d.name === design).source;

describe('run_test in a dev box', () => {
  it('runs a test from orewar.json on the designs as the working tree has them, and writes the whole output to a file', async () => {
    const dir = tree(), out = mkdtempSync(join(tmpdir(), 'orewar-out-'));
    // An uncommitted change to the miner: a log line on its first tick.
    const miner = join(dir, sourceOf(dir, 'miner'));
    writeFileSync(miner, readFileSync(miner, 'utf8').replace(/export function tick\(\): void \{/, '$& if (now() == 0) log("changed here");'));
    const said: string[] = [];
    expect(await runTestHere({ name: 'walk' }, dir, (t) => said.push(t), { tickCap: 700 }, out)).toBe(0);
    const text = said.join('\n'), lines = text.split('\n');
    expect(lines[0]).toMatch(/^Test "walk", run here from your working tree in [\d.]+ s\.$/);
    expect(text).toMatch(/\n\[unit \d+ miner t0\] changed here\n/);
    expect(text).toMatch(/\n\[unit \d+ miner t3\] faction 0 at \d+,\d+ hp \d+, charge \d+, cargo 0 ore 0 crystal, not linked; last tick: /);
    const file = /^PASSED\. Whole output also in (.+)$/.exec(lines.at(-1)!)![1];
    expect(readFileSync(file, 'utf8')).toBe([...lines.slice(0, -1), 'PASSED', ''].join('\n'));
  });

  it('takes the test as a path, as text, or by name, and says what there is when it finds none', async () => {
    const dir = tree(), said: string[] = [];
    const run = (input: Record<string, unknown>) => runTestHere(input, dir, (t) => said.push(t), undefined, join(dir, 'out'));
    expect(await run({ source: 'tests/walk.ts' })).toBe(0);
    expect(said.at(-1)).toMatch(/^Test "walk", run here from your working tree in [\d.]+ s \(the game could not be asked for this match's rules: standard rules\)\./);
    expect(await run({ name: 'tests/walk.ts' })).toBe(0);
    expect(await run({ name: 'inline', source: WALK })).toBe(0);
    expect(said.at(-1)).toMatch(/^Test "inline"/);
    expect(await run({ name: 'nosuch' })).toBe(1);
    expect(said.at(-1)).toBe('not run: no test "nosuch" in orewar.json, and no file nosuch. Tests in orewar.json: walk.');
    expect(await run({})).toBe(1);
    expect(said.at(-1)).toBe('not run: name a test: orewar run_test <test or file.ts>. Tests in orewar.json: walk.');
  });

  it('compiles only the designs the test names, says which of those do not compile, and fails a failing test', async () => {
    const dir = tree(), said: string[] = [];
    const run = (input: Record<string, unknown>) => runTestHere(input, dir, (t) => said.push(t), undefined, join(dir, 'out'));
    // A design the test does not name may be broken: it is not compiled.
    writeFileSync(join(dir, sourceOf(dir, 'fighter')), 'this is not a program');
    expect(await run({ name: 'walk' })).toBe(0);
    expect(said.at(-1)).not.toMatch(/fighter/);
    // One it names is.
    writeFileSync(join(dir, sourceOf(dir, 'miner')), 'nor is this');
    expect(await run({ name: 'walk' })).toBe(1);
    expect(said.at(-1)).toMatch(/\ndesign "miner" does not compile, so this test cannot use it:\nERROR /);
    expect(said.at(-1)).toContain(`in ${sourceOf(dir, 'miner')}(1,`);
    expect(said.at(-1)).toMatch(/\nfailed: no design named "miner" in your library\n/);
    expect(said.at(-1)).toMatch(/\nFAILED: 2 failed checks\. Whole output also in /);
    // A test that does not compile, named by its file.
    writeFileSync(join(dir, 'tests/bad.ts'), 'export function run(): void { nosuch(); }');
    expect(await run({ name: 'tests/bad.ts' })).toBe(1);
    expect(said.at(-1)).toMatch(/\ntest did not run\.\n[^]*in tests\/bad\.ts\(1,/);
  });

  it('prints everything, however long', async () => {
    const dir = tree(), said: string[] = [];
    writeFileSync(join(dir, 'long.ts'), 'export function run(): void { for (let i = 0; i < 500; i++) printi(i, i * 2); }');
    expect(await runTestHere({ name: 'long.ts' }, dir, (t) => said.push(t), undefined, join(dir, 'out'))).toBe(0);
    expect(said.join('\n')).toContain('\n499: 998\n');
  });

  it('runs a test from a file with no orewar.json, and says why a broken orewar.json stops it', async () => {
    const bare = mkdtempSync(join(tmpdir(), 'orewar-bare-')), said: string[] = [];
    writeFileSync(join(bare, 't.ts'), 'export function run(): void { world(10, 10); print("alone"); }');
    expect(await runTestHere({ name: 't.ts' }, bare, (t) => said.push(t), undefined, join(bare, 'out'))).toBe(0);
    expect(said.at(-1)).toContain('\nalone\n');
    const dir = tree();
    const m = JSON.parse(readFileSync(join(dir, 'orewar.json'), 'utf8'));
    writeFileSync(join(dir, 'orewar.json'), JSON.stringify({ ...m, designs: [...m.designs, { name: 'ghost', kind: 'bot', parts: m.designs[1].parts, source: 'bots/ghost.ts' }] }));
    expect(await runTestHere({ name: 'walk' }, dir, (t) => said.push(t), undefined, join(dir, 'out'))).toBe(1);
    expect(said.at(-1)).toMatch(/^not run: your setup cannot be used: .*bots\/ghost\.ts is not in your working tree$/);
  });

  it('is not a game command for a side that plays from its repository', async () => {
    const door = new TurnDoor(), slot = door.slot();
    slot.repo = () => ({ commit: 'x', read: async () => null });
    slot.open(new ToolExecutor(new Library()), 10);
    expect(slot.defs().map((d) => d.name)).not.toContain('run_test');
    const r = await slot.call('run_test', { name: 'walk', source: WALK });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/^run_test is not a game command here: `orewar run_test <test>` runs it in your dev box/);
  });

  it('is an orewar command that needs no game, with its own help', async () => {
    const dir = tree(), said: string[] = [];
    const env = { OREWAR_GAME_URL: 'http://127.0.0.1:9', OREWAR_PICTURES: join(dir, 'out') };
    expect(await orewar(['run_test', 'walk'], env, (t) => said.push(t), dir)).toBe(0);
    expect(said.at(-1)).toMatch(/PASSED\. Whole output also in .*\/out\/test-walk-\d+\.txt$/);
    expect(await orewar(['run_test', '--source', 'tests/walk.ts'], env, (t) => said.push(t), dir)).toBe(0);
    expect(await orewar(['run_test', '--nosuch'], env, (t) => said.push(t), dir)).toBe(2);
    said.length = 0;
    expect(await orewar(['help', 'run_test'], env, (t) => said.push(t), dir)).toBe(0);
    expect(await orewar(['run_test', '--help'], env, (t) => said.push(t), dir)).toBe(0);
    expect(said[0]).toBe(said[1]);
    expect(said[0]).toContain(localRunTestDef().description);
    expect(said[0]).toMatch(/about a second; simulate_match plays a whole practice match, which takes 10 to 50 s/);
    said.length = 0;
    expect(await orewar(['help'], env, (t) => said.push(t), dir)).toBe(2);
    expect(said[0]).toMatch(/\n {2}run_test <test> {4}run a test program here/);
  });
});
