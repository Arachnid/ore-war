// Batches of practice matches in the dev box: a start seed and a time limit, one table; A/B against a commit; and
// opponents named in orewar.json.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseFor } from '../src/devbox/batch';
import { orewar } from '../src/devbox/orewar';
import { localSimulateDef, simulateHere } from '../src/devbox/simulate';
import { repoFiles, starterSetup } from '../src/harness/repo';

function repo(): { dir: string; git: (...a: string[]) => string } {
  const dir = mkdtempSync(join(tmpdir(), 'orewar-batch-'));
  for (const [path, body] of repoFiles(starterSetup())) { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), body); }
  const git = (...a: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  git('init', '-q', '-b', 'main'); git('add', '-A'); git('commit', '-q', '-m', 'start');
  return { dir, git };
}
const play = async (dir: string, input: Record<string, unknown>): Promise<{ code: number; text: string }> => {
  const said: string[] = [];
  const code = await simulateHere(input, dir, (t) => said.push(t), undefined);
  return { code, text: said.join('\n') };
};

describe('a batch of practice matches', () => {
  it('reads a time limit', () => {
    expect(parseFor('90s')).toBe(90_000);
    expect(parseFor('3m')).toBe(180_000);
    expect(parseFor('2m30s')).toBe(150_000);
    expect(parseFor('9m')).toBe(540_000);
    expect(parseFor('10m')).toMatch(/^--for is at most 9m: one shell command is stopped at 10 minutes/);
    for (const bad of ['3', 'x', '0s', '', undefined]) expect(parseFor(bad)).toMatch(/^--for takes a time such as 90s or 3m/);
  });

  it('plays seed after seed, cycling through the opponents and both sites, in one table', async () => {
    const { dir } = repo();
    const r = await play(dir, { ticks: 60, seed: 4, opponent: 'rush,mirror' });
    expect(r.code).toBe(0);
    const lines = r.text.split('\n');
    expect(lines[0]).toMatch(/^2 practice matches in \d+s \(about \d+ s each\), from seed 4\. Results are yours/);
    expect(lines[1]).toMatch(/^seed +opponent +site +result +end +base hp +lost +out of steps +sim$/);
    expect(lines[2]).toMatch(/^4 +rush +0 +(won|lost|drawn) +60 +\d+ +\d+ +\d+ +4-rush-0$/);
    expect(lines[3]).toMatch(/^5 +mirror +0 +\w+ +60 +.* 5-mirror-0$/);
    expect(lines[4]).toMatch(/^Totals: won \d, lost \d, drawn \d; bots lost \d+; out of steps \d+\.$/);
    expect(lines[5]).toContain('`orewar sim <query> --sim <name>`');
    // Until the time is up: the run under way finishes, and the sites alternate once round the opponents.
    const t = await play(dir, { ticks: 30, seed: 1, for: '2s' });
    expect(t.text).toMatch(/; no new run started after 2s\./);
    const rows = t.text.split('\n').filter((l) => /^\d+ +examples /.test(l));
    expect(rows.length).toBeGreaterThanOrEqual(1);
    if (rows.length > 1) expect(rows[1]).toMatch(/^2 +examples +1 /);
    expect((await play(dir, { for: '20m' })).text).toMatch(/^not played: --for is at most 9m/);
    expect((await play(dir, { for: '1s', seed: -1 })).text).toBe('not played: seed must be a whole number, 0 or more');
    expect((await play(dir, { opponent: 'rush,nobody', ticks: 10 })).text).toMatch(/^run 2 not played: opponent must be "examples", "rush", .* or "mirror"/);
  });

  it('compares the working tree with a commit, a pair per seed', async () => {
    const { dir, git } = repo();
    const same = await play(dir, { ticks: 40, compare: 'HEAD', opponent: 'rush' });
    expect(same.code).toBe(0);
    expect(same.text).toMatch(/^Note: your working tree plays the same setup as HEAD/);
    expect(same.text).toMatch(/\n2 practice matches in .*from seed 1\. /);
    expect(same.text).toMatch(/\nseed +opponent +site +result@HEAD +end@HEAD +base hp@HEAD +lost@HEAD +out of steps@HEAD +\| +result +end +base hp +lost +out of steps +better +sims\n/);
    expect(same.text).toMatch(/\n1 +rush +0 .*\| .* same +1-rush-0-HEAD, 1-rush-0\n/);
    expect(same.text).toMatch(/Working tree against HEAD: better in 0, worse in 0, the same in 1 \(by result/);
    // A change to a design's file: no note, still a pair per seed.
    const miner = join(dir, 'bots/miner.ts');
    writeFileSync(miner, readFileSync(miner, 'utf8') + '\n// changed\n');
    git('add', '-A'); git('commit', '-q', '-m', 'changed');
    const diff = await play(dir, { ticks: 40, compare: 'HEAD~1', opponent: 'rush', for: '1s' });
    expect(diff.text).not.toMatch(/^Note:/);
    expect(diff.text).toMatch(/no new pair started after 1s/);
    expect((await play(dir, { compare: 'no-such-ref' })).text).toMatch(/^not played: the setup at no-such-ref cannot be used: no commit "no-such-ref"/);
  });
});

describe('opponents named in orewar.json', () => {
  it('plays a named setup, or a base design with its slots', async () => {
    const { dir } = repo();
    const m = JSON.parse(readFileSync(join(dir, 'orewar.json'), 'utf8'));
    writeFileSync(join(dir, 'orewar.json'), JSON.stringify({ ...m, setups: { old: { base: 'foreman', blueprints: ['miner', 'relay', 'raider'] }, broken: { base: 7 } } }));
    expect((await play(dir, { ticks: 30, opponent: 'old' })).text).toMatch(/^Practice match against old, seed 1/);
    expect((await play(dir, { ticks: 30, opponent: 'foreman' })).text).toMatch(/^Practice match against foreman, seed 1/);
    expect((await play(dir, { ticks: 30, opponent: 'broken' })).code).toBe(1);
    const help = localSimulateDef();
    expect(help.description).toContain('a minute buys about 3 to 6 runs');
    expect(help.description).toContain('"setups"');
    expect(Object.keys((help.schema as { properties: object }).properties)).toEqual(expect.arrayContaining(['for', 'compare', 'full']));
    // A switch at the prompt needs no value.
    const said: string[] = [];
    expect(await orewar(['simulate_match', '--ticks', '20', '--full'], { OREWAR_GAME_URL: 'http://127.0.0.1:9' }, (t) => said.push(t), dir)).toBe(0);
    expect(said.join('\n')).toContain('--- the match as your wake-up reports would have shown it');
  });
});
