// What a dev-box agent has for writing programs: the bot and test API as documented declarations (orewar.d.ts,
// orewar-test.d.ts, written from the compiler's own tables), `orewar rules api`, and `orewar check`, which compiles
// programs with the game's compiler in the box.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { TEST_API } from '../src/bench/testbench';
import { BOT_API, BOT_CONSTANTS, BOT_PRELUDE, apiReference } from '../src/bot/prelude';
import { apiPart, check, orewar } from '../src/devbox/orewar';
import { BOT_SECTIONS, TEST_SECTIONS, TYPE_FILES, botDeclarations, testDeclarations, writeTypes } from '../src/devbox/types';
import { DEFAULT_BUDGETS } from '../src/harness/match';
import { systemPrompt } from '../src/harness/prompt';
import { repoFiles, starterSetup } from '../src/harness/repo';

const root = mkdtempSync(join(tmpdir(), 'api-docs-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** A working copy holding the starter setup. */
function starterRepo(name: string): string {
  const dir = join(root, name);
  for (const [path, text] of repoFiles(starterSetup(7))) { mkdirSync(join(dir, path, '..'), { recursive: true }); writeFileSync(join(dir, path), text); }
  execFileSync('git', ['init', '-q', dir]);
  return dir;
}

describe('the API declarations', () => {
  const bot = botDeclarations(), test = testDeclarations();

  it('declare every bot call, constant and helper, each with its documentation', () => {
    for (const a of BOT_API.filter((x) => !x.legacy)) {
      expect(bot).toContain(`declare function ${a.name}(`);
      const at = bot.indexOf(`declare function ${a.name}(`);
      expect(bot.slice(Math.max(0, at - 6), at)).toMatch(/\*\/\n$/); // a doc comment right above it
    }
    for (const [, name, value] of BOT_CONSTANTS.matchAll(/const (\w+): i32 = (\d+);/g)) expect(bot).toContain(`declare const ${name}: i32; // = ${value}`);
    for (const [, name] of BOT_PRELUDE.matchAll(/ function ([a-z]\w*)\(/g)) if (!BOT_API.find((x) => x.name === name)?.legacy) expect(bot).toContain(`declare function ${name}(`);
    expect(bot).toContain('declare function transmit(channel: i32, word: i32, power?: i32): i32;'); // a default becomes optional
    expect(bot).not.toContain('world(');
    // A legacy call still compiles but does nothing, so agents are not shown it.
    expect(BOT_API.find((a) => a.name === 'radioStrength')?.legacy).toBe(true);
    expect(bot).not.toContain('radioStrength');
    expect(apiReference()).not.toContain('radioStrength');
  });

  it('declare the test API apart, since a test program sees only it', () => {
    for (const a of TEST_API.filter((x) => !x.legacy)) expect(test).toContain(`declare function ${a.name}(`);
    expect(test).not.toContain('sentPower');
    expect(test).toContain('declare function sendTouch(');
    expect(test).not.toContain('declare function scan(');
  });

  it('head each group with a section that names a real call', () => {
    for (const k of Object.keys(BOT_SECTIONS)) expect(BOT_API.some((a) => a.name === k)).toBe(true);
    for (const k of Object.keys(TEST_SECTIONS)) expect(TEST_API.some((a) => a.name === k)).toBe(true);
    expect(bot).toContain('// ---- Sight: scan() and what it found ----');
  });

  it('are written into a working copy', () => {
    const dir = join(root, 'types');
    mkdirSync(dir);
    expect(writeTypes(dir)).toEqual(TYPE_FILES);
    expect(readFileSync(join(dir, 'orewar.d.ts'), 'utf8')).toBe(bot);
    expect(readFileSync(join(dir, 'orewar-test.d.ts'), 'utf8')).toBe(test);
  });
});

describe('orewar rules api', () => {
  it('prints only the API part of the rulebook, bot and test', () => {
    const rules = systemPrompt({ mode: 'prep', budgets: DEFAULT_BUDGETS, repo: true });
    const api = apiPart(rules);
    expect(api.length).toBeLessThan(rules.length / 2);
    expect(api).toContain('- Constants: N=0');
    expect(api).toContain('scan(): i32');
    expect(api).toContain('world(w: i32, h: i32): void');
    expect(api).not.toContain('# The world');
    expect(api).not.toContain('Example test:');
    expect(apiPart('no api here')).toBe('no api here');
  });

  it('tells agents where the declarations are and how to check a program', () => {
    const rules = systemPrompt({ mode: 'match', budgets: DEFAULT_BUDGETS, repo: true, simulate: true });
    expect(rules).toContain('`orewar.d.ts`');
    expect(rules).toContain('`orewar check`');
    expect(systemPrompt({ mode: 'prep', budgets: DEFAULT_BUDGETS })).not.toContain('orewar.d.ts');
    expect(readFileSync(join(__dirname, '../cloud/devbox/AGENTS.md'), 'utf8')).toContain('`orewar check`');
  });

  it('help lists the local commands even with no game to ask', async () => {
    const lines: string[] = [];
    expect(await orewar(['help'], { OREWAR_GAME_URL: 'http://127.0.0.1:1' }, (t) => lines.push(t))).toBe(2);
    expect(lines.join('\n')).toMatch(/check \[name \.\.\.\]/);
    expect(lines.join('\n')).toContain('orewar.d.ts');
  });
});

describe('orewar check', () => {
  it('compiles every design and test in orewar.json, with save_design\'s warnings', async () => {
    const dir = starterRepo('all');
    mkdirSync(join(dir, 'tests'), { recursive: true });
    writeFileSync(join(dir, 'tests/t.ts'), 'export function run(): void { world(10, 10); check(true, "x"); }\n');
    const m = JSON.parse(readFileSync(join(dir, 'orewar.json'), 'utf8'));
    m.tests = [{ name: 't', source: 'tests/t.ts' }];
    writeFileSync(join(dir, 'orewar.json'), JSON.stringify(m));
    const lines: string[] = [];
    expect(await check([], dir, (t) => lines.push(t))).toBe(0);
    const out = lines.join('\n');
    expect(out).toMatch(/bots\/miner\.ts \(bot\): compiles, \d+ bytes/);
    expect(out).toMatch(/tests\/t\.ts \(test\): compiles/);
    expect(out).toMatch(/base\/base\.ts \(base\): compiles, \d+ bytes\n {2}warning: it never calls build\(\)/);
    expect(lines.at(-1)).toMatch(/^All \d+ compile/);
  }, 60_000);

  it('names a design, a test or a file, and says where a program does not compile', async () => {
    const dir = starterRepo('some');
    mkdirSync(join(dir, 'scratch'));
    writeFileSync(join(dir, 'scratch/bad.ts'), 'export function tick(): void {\n  let x: i32 = posX(;\n}\n');
    writeFileSync(join(dir, 'scratch/t.ts'), 'export function run(): void { step(1); }\n');
    const lines: string[] = [];
    expect(await check(['miner', 'bad.ts', 't.ts', 'nothere.ts'], join(dir, 'scratch'), (t) => lines.push(t))).toBe(1);
    const out = lines.join('\n');
    expect(out).toMatch(/bots\/miner\.ts \(bot\): compiles/);
    expect(out).toMatch(/scratch\/bad\.ts \(program\): does not compile\n[\s\S]*in scratch\/bad\.ts\(2,/);
    expect(out).toMatch(/scratch\/t\.ts \(test\): compiles/); // run() and no tick(): a test
    expect(out).toMatch(/scratch\/nothere\.ts: cannot read it/);
    expect(lines.at(-1)).toBe('2 of 4 did not compile.');
  }, 60_000);

  it('needs orewar.json or the files named', async () => {
    const dir = join(root, 'empty');
    mkdirSync(dir);
    const lines: string[] = [];
    expect(await check([], dir, (t) => lines.push(t))).toBe(2);
    expect(lines.at(-1)).toMatch(/cannot read .*orewar\.json.*Name the files/);
    writeFileSync(join(dir, 'orewar.json'), '{}');
    expect(await orewar(['check'], {}, (t) => lines.push(t), dir)).toBe(2);
    expect(lines.at(-1)).toMatch(/nothing to check/);
  });
});
