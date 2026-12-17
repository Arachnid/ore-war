// `orewar status`, the check `orewar end_turn` makes first, the record of tested versions, and the default git hooks
// (src/devbox/status.ts, src/devbox/hooks.ts). Muse Wonder ended a wake-up with its tested fix unsaved (match opob);
// Fable committed on main while it practised on its match branch; MiniMax M3.1 was puzzled by bots of old versions.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ensureHooks, HOOK_FILES, prePush, preCommit, runHook, writeHooks } from '../src/devbox/hooks';
import { initWorkingCopy } from '../src/devbox/init';
import { orewar } from '../src/devbox/orewar';
import { simulateHere } from '../src/devbox/simulate';
import { designHash, endTurnProblems, excludeState, localState, recordTested, statusText, TESTED, wasTested } from '../src/devbox/status';
import { TurnDoor, type DoorSlot } from '../src/harness/door';
import { Library } from '../src/harness/library';
import { gitSnapshot } from '../src/harness/repo-git';
import { ToolExecutor } from '../src/harness/tools';
import { BASIC, IDLE, open, world } from './helpers';

const root = mkdtempSync(join(tmpdir(), 'orewar-status-'));
const git = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const door = new TurnDoor();
let server: http.Server, url = '';
beforeAll(async () => {
  server = http.createServer(door.handler());
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => { server.close(); rmSync(root, { recursive: true, force: true }); });

const BASE = 'export function tick(): void {}\n';
const MANIFEST = { version: 1, base: 'b', blueprints: ['w'], designs: [{ name: 'b', kind: 'base', source: 'base/b.ts' }, { name: 'w', kind: 'bot', source: 'bots/w.ts', parts: BASIC }], tests: [{ name: 't', source: 'tests/t.ts' }] };
const TEST = 'export function run(): void {}\n';

let n = 0;
/** A bare remote and a clone on a match branch, holding one base and one bot design and a test, all pushed. */
function playerRepo(branch = 'match/m1'): { remote: string; work: string } {
  const dir = join(root, `p${n++}`), remote = join(dir, 'remote.git'), work = join(dir, 'work');
  mkdirSync(dir);
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
  execFileSync('git', ['clone', '-q', remote, work], { stdio: 'ignore' });
  for (const [k, v] of [['user.name', 't'], ['user.email', 't@t'], ['commit.gpgsign', 'false']]) git(work, 'config', k, v);
  git(work, 'checkout', '-q', '-b', 'main');
  put(work, { 'orewar.json': JSON.stringify(MANIFEST, null, 2), 'base/b.ts': BASE, 'bots/w.ts': IDLE + '\n', 'tests/t.ts': TEST });
  git(work, 'add', '-A'); git(work, 'commit', '-qm', 'start'); git(work, 'push', '-q', 'origin', 'main');
  git(work, 'checkout', '-q', '-b', branch); git(work, 'push', '-q', '-u', 'origin', branch);
  return { remote, work };
}
function put(dir: string, files: Record<string, string>): void {
  for (const [p, body] of Object.entries(files)) { mkdirSync(dirname(join(dir, p)), { recursive: true }); writeFileSync(join(dir, p), body); }
}
const commit = (work: string, msg: string) => { git(work, 'add', '-A'); git(work, 'commit', '-qm', msg); };

async function sh(slot: DoorSlot | null, cwd: string, ...argv: string[]): Promise<{ code: number; out: string }> {
  const lines: string[] = [];
  const code = await orewar(argv, { OREWAR_GAME_URL: slot ? url : 'http://127.0.0.1:9', OREWAR_TOKEN: slot?.token, OREWAR_BRANCH: 'match/m1' }, (t) => lines.push(t), cwd, undefined, () => '');
  return { code, out: lines.join('\n') };
}

describe('the tested record', () => {
  it('knows a design by its entry and source, whatever order the entry\'s keys are in', () => {
    expect(designHash({ name: 'w', kind: 'bot' }, 'x')).toBe(designHash({ kind: 'bot', name: 'w' }, 'x'));
    expect(designHash({ name: 'w', kind: 'bot' }, 'x')).not.toBe(designHash({ name: 'w', kind: 'bot' }, 'y'));
    expect(designHash({ name: 'w', parts: { a: 1 } }, null)).not.toBe(designHash({ name: 'w', parts: { a: 2 } }, null));
  });

  it('keeps versions out of git, and knows one tested before after a change is undone', () => {
    const { work } = playerRepo();
    recordTested(work, ['w']);
    expect(git(work, 'status', '--porcelain')).toBe('');
    expect(readFileSync(join(work, '.git/info/exclude'), 'utf8')).toContain('.orewar/');
    excludeState(work); // once only
    expect(readFileSync(join(work, '.git/info/exclude'), 'utf8').match(/\.orewar\//g)).toHaveLength(1);
    const tested = () => localState(work)!.designs.filter((d) => d.tested).map((d) => d.name);
    expect(tested()).toEqual(['w']);
    writeFileSync(join(work, 'bots/w.ts'), IDLE + '\n// v2\n');
    expect(tested()).toEqual([]);
    writeFileSync(join(work, 'bots/w.ts'), IDLE + '\n');
    expect(tested()).toEqual(['w']);
    recordTested(work);
    expect(tested()).toEqual(['b', 'w']);
    // A record it cannot read is no record; one it cannot write is not kept, and nothing fails.
    writeFileSync(join(work, TESTED), 'not json');
    expect(tested()).toEqual([]);
    expect(() => recordTested(join(root, 'nowhere'))).not.toThrow();
  });

  it('is kept by a practice match for the designs it played, as they were when it began', async () => {
    const { work } = playerRepo();
    const said: string[] = [];
    expect(await simulateHere({ ticks: 5, opponent: 'mirror', opening: [{ design: 'w' }] }, work, (t) => said.push(t), undefined)).toBe(0);
    const s = localState(work)!;
    expect(s.designs.map((d) => [d.name, d.tested])).toEqual([['b', true], ['w', true]]);
    expect(wasTested(work, 'w', s.designs[1].tree!.hash)).toBe(true);
  }, 60_000);
});

describe('orewar status outside a match', () => {
  it('shows the branch and each design, and says the game did not answer', async () => {
    const { work } = playerRepo();
    let r = await sh(null, work, 'status');
    expect(r.code).toBe(0);
    expect(r.out).toContain('On branch match/m1: all pushed.');
    expect(r.out).toContain('b (base): not tested or simulated as it is now');
    expect(r.out).toContain('The game did not answer (you are not woken): only your repository is shown.');
    recordTested(work);
    put(work, { 'notes.txt': 'x' }); commit(work, 'notes');
    writeFileSync(join(work, 'bots/w.ts'), IDLE + '\n// v2\n');
    r = await sh(null, work, 'status');
    expect(r.out).toContain('On branch match/m1: 1 commit not pushed.');
    expect(r.out).toContain('w (bot): changes not committed; not tested or simulated as it is now');
    expect(r.out).toContain('  b: committed and tested as they are');
    // A turn outside a match (setup, debrief): the game answers, with nothing in play.
    const slot = door.slot();
    slot.open(new ToolExecutor(new Library()), 10);
    r = await sh(slot, work, 'status');
    expect(r.out).toContain('No match is in play in this turn: only your repository is shown.');
    slot.close();
    expect((await sh(null, root, 'status')).code).toBe(2);
  });

  it('describes a branch never pushed, a repository with no designs, and designs removed or new', () => {
    const dir = join(root, 'bare-work');
    mkdirSync(dir);
    git(dir, 'init', '-q', '-b', 'main');
    const s = localState(dir)!;
    expect(statusText(s, undefined)).toMatch(/^On branch main: not pushed \(git push -u origin HEAD\)\.\nNo designs: orewar\.json cannot be read\./);
    const { work } = playerRepo();
    const m = JSON.parse(readFileSync(join(work, 'orewar.json'), 'utf8'));
    m.designs = [m.designs[0], { name: 'x', kind: 'bot', source: 'bots/x.ts', parts: BASIC }];
    writeFileSync(join(work, 'orewar.json'), JSON.stringify(m));
    const text = statusText(localState(work)!, undefined);
    expect(text).toContain('w (bot): removed from orewar.json in the working tree, not committed');
    expect(text).toContain('x (bot): not committed; not tested or simulated as it is now');
    // Outside a match, end_turn minds only what is not committed and not pushed.
    expect(endTurnProblems(localState(work)!, undefined)).toEqual(['x and w have changes not committed']);
    expect(endTurnProblems(localState(dir)!, undefined)).toEqual(['main is not pushed']);
  });
});

describe('in a match', () => {
  async function match() {
    const { remote, work } = playerRepo();
    const m = world(open(30, 12), { sites: [{ x: 2, y: 2 }, { x: 27, y: 9 }] });
    const tools = new ToolExecutor(new Library(), { match: m, faction: 0 });
    const slot = door.slot();
    slot.repo = (c) => gitSnapshot(remote, c);
    const wake = () => { slot.close(); tools.beginWake(); slot.open(tools, 50); };
    wake();
    for (const d of ['b', 'w']) expect((await sh(slot, work, 'save_design', '--name', d)).code).toBe(0);
    expect((await sh(slot, work, 'set_base_program', '--design', 'b', '--blueprints', 'w')).out).toContain('base program is now "b"');
    const [w1] = m.state.factions[0].blueprints;
    m.spawn(0, w1, 4, 4); m.spawn(0, w1, 5, 4);
    return { work, m, tools, slot, wake };
  }

  it('shows what the base and the bots run, and which saved version is older', async () => {
    const { work, slot, tools, m } = await match();
    const at = git(work, 'rev-parse', 'HEAD').slice(0, 7);
    recordTested(work);
    let r = await sh(slot, work, 'status');
    expect(r.out).toContain('  b, w: committed, saved and tested as they are');
    expect(r.out).toContain(`In play at tick 0:\n  base program: b@${at}\n  blueprints: 0 w@${at}\n  bots: 2 w@${at}`);
    // The game's own view: GET /status, versions by commit, with what each was saved from.
    const st = tools.status();
    expect(st.saved.find((d) => d.name === 'w')?.origin?.path).toBe('bots/w.ts');
    expect(st.field).toEqual([{ design: 'w', version: `@${at}`, older: false, count: 2 }]);
    // A design saved again: the base and the bots keep the old version, and say so.
    writeFileSync(join(work, 'bots/w.ts'), IDLE + '\n// v2\n');
    commit(work, 'w v2');
    r = await sh(slot, work, 'status');
    expect(r.out).toContain('w (bot): committed but not saved (saved: ');
    await sh(slot, work, 'save_design', '--name', 'w');
    r = await sh(slot, work, 'status');
    expect(r.out).toContain(`blueprints: 0 w@${at} (older than saved)`);
    expect(r.out).toContain(`bots: 2 w@${at} (older than saved)`);
    // Prep's library, outside a match, has nothing in play; a dead bot is not counted.
    expect(new ToolExecutor(new Library()).status()).toEqual({ match: false, saved: [], blueprints: [], field: [] });
    m.state.units.find((u) => u.kind === 'bot')!.hp = 0;
    expect(tools.status().field[0].count).toBe(1);
  });

  it('end_turn refuses once what is not as it should be, and ends the turn when asked again', async () => {
    const { work, slot, tools, wake } = await match();
    // All in order: quiet, and the turn ends.
    let r = await sh(slot, work, 'end_turn');
    expect(r.code).toBe(0);
    expect(tools.ended).toBe(true);
    // A design in play changed and not committed.
    wake();
    writeFileSync(join(work, 'bots/w.ts'), IDLE + '\n// v2\n');
    r = await sh(slot, work, 'end_turn');
    expect(r.code).toBe(1);
    expect(r.out).toBe('Turn not ended: w is in play with changes not committed. Run save_design, set_base_program or reflash as needed, or run orewar end_turn again to end it as it is.');
    expect(tools.ended).toBe(false);
    r = await sh(slot, work, 'end_turn');
    expect(r.code).toBe(0);
    expect(tools.ended).toBe(true);
    // The next wake-up: the same problems are refused again, once.
    wake();
    commit(work, 'w v2');
    r = await sh(slot, work, 'end_turn');
    expect(r.out).toContain('Turn not ended: w is committed but not saved.');
    // Saved: now the base and the bots hold the old version.
    await sh(slot, work, 'save_design', '--name', 'w');
    r = await sh(slot, work, 'end_turn');
    const at = git(work, 'rev-parse', 'HEAD~1').slice(0, 7);
    expect(r.out).toContain(`Turn not ended: your base still builds w@${at}, older than saved; 2 bots run w@${at}, older than saved.`);
    await sh(slot, work, 'set_base_program', '--design', 'b');
    r = await sh(slot, work, 'end_turn');
    expect(r.out).toContain(`Turn not ended: 2 bots run w@${at}, older than saved.`);
    expect((await sh(slot, work, 'end_turn')).code).toBe(0);
    // Not woken: nothing to check against, and the game says it is not the turn.
    slot.close();
    expect((await sh(slot, work, 'end_turn')).out).toContain('not your turn');
  });

  it('names a base on an old version, and versions numbered where there is no commit', () => {
    const s = { top: root, branch: 'x', unpushed: 0, designs: [] };
    expect(endTurnProblems(s, { match: true, tick: 5, saved: [], base: { design: 'b', version: 'v1', older: true }, blueprints: [], field: [{ design: 'w', version: 'v2', older: true, count: 1 }] }))
      .toEqual(['your base still runs b v1, older than saved', '1 bot run w v2, older than saved']);
    expect(statusText(s, { turn: 1, game: { match: true, tick: 5, saved: [], base: null, blueprints: [], field: [] } })).toContain('base program: none\n  blueprints: none\n  bots: none');
  });

  it('records the designs a test ran, as the working tree has them', async () => {
    const { work, slot } = await match();
    writeFileSync(join(work, 'base/b.ts'), BASE + '// changed\n');
    // A local test compiles the designs it names: here "w", not the changed "b".
    writeFileSync(join(work, 'tests/t.ts'), 'export function run(): void { print("w"); }\n');
    const r = await sh(slot, work, 'run_test', 't');
    expect(r.code).toBe(0);
    expect(localState(work)!.designs.map((d) => [d.name, d.tested])).toEqual([['b', false], ['w', true]]);
  });
});

describe('the default git hooks', () => {
  const hooked = () => { const { remote, work } = playerRepo(); writeHooks(work); commit(work, 'hooks'); git(work, 'config', 'core.hooksPath', 'hooks'); return { remote, work }; };

  it('are written executable, and do nothing where there is no orewar', () => {
    const { work } = hooked();
    for (const p of Object.keys(HOOK_FILES)) expect(statSync(join(work, p)).mode & 0o111).toBeTruthy();
    // With no orewar on the PATH a commit goes through.
    writeFileSync(join(work, 'bots/w.ts'), 'not a program');
    git(work, 'add', '-A');
    execFileSync('git', ['-C', work, 'commit', '-qm', 'broken'], { env: { ...process.env, PATH: '/usr/bin:/bin' } });
  });

  it('pre-commit refuses a staged program that does not compile, and is quiet otherwise', async () => {
    const { work } = hooked();
    const said: string[] = [];
    expect(await preCommit(work, (t) => said.push(t))).toBe(0); // nothing staged
    writeFileSync(join(work, 'bots/w.ts'), IDLE + '\n// v2\n');
    git(work, 'add', '-A');
    expect(await preCommit(work, (t) => said.push(t))).toBe(0);
    expect(said).toEqual([]);
    writeFileSync(join(work, 'tests/t.ts'), 'export function run(): void { nope(); }\n');
    git(work, 'add', '-A');
    writeFileSync(join(work, 'tests/t.ts'), TEST); // the working tree is fixed, the index is not: the index is checked
    expect(await runHook(['pre-commit'], work, (t) => said.push(t), () => '')).toBe(1);
    expect(said.at(-1)).toMatch(/tests\/t\.ts \(t\) does not compile:\n[\s\S]*\ncommit refused by hooks\/pre-commit: 1 of the programs it changes does not compile \(orewar check shows why\)\. Fix them, or git commit --no-verify to commit anyway\.$/);
  });

  it('pre-push to main refuses designs that do not compile or changed since their last test, and lets other branches be', async () => {
    const { work } = hooked();
    const said: string[] = [];
    const push = (ref: string) => {
      const local = git(work, 'rev-parse', 'HEAD'), remote = git(work, 'rev-parse', 'origin/main');
      return prePush(work, `HEAD ${local} ${ref} ${remote}\n`, (t) => said.push(t));
    };
    writeFileSync(join(work, 'bots/w.ts'), IDLE + '\n// v2\n');
    commit(work, 'w v2');
    expect(await push('refs/heads/match/m1')).toBe(0);
    expect(await push('refs/heads/main')).toBe(1);
    expect(said.at(-1)).toBe('push to main refused by hooks/pre-push: w changed since its last test or simulate_match. Fix and test them first, or git push --no-verify to push anyway.');
    recordTested(work, ['w']);
    expect(await push('refs/heads/main')).toBe(0);
    // A design that does not compile, on a main the remote does not have yet: every design is checked.
    writeFileSync(join(work, 'base/b.ts'), 'export function tick(): void { nope(); }\n');
    commit(work, 'broken b');
    said.length = 0;
    expect(await runHook(['pre-push', 'origin', 'x'], work, (t) => said.push(t), () => `HEAD ${git(work, 'rev-parse', 'HEAD')} refs/heads/main ${'0'.repeat(40)}\n`)).toBe(1);
    expect(said.at(-1)).toMatch(/^base\/b\.ts \(b\) does not compile:\n[\s\S]*\npush to main refused by hooks\/pre-push: b does not compile\. Fix/);
    // A branch deleted on main (no local commit) is not checked.
    expect(await prePush(work, `(delete) ${'0'.repeat(40)} refs/heads/main abc\n`, () => {})).toBe(0);
    expect(await runHook(['other'], work, () => {}, () => '')).toBe(2);
    expect(await runHook(['pre-commit'], root, () => {}, () => '')).toBe(2);
  });

  it('are written once into a repository that never had them, committed and pushed, and never again once removed', () => {
    const { remote, work } = playerRepo();
    expect(ensureHooks(work)).toBe('wrote the default hooks in hooks/');
    expect(git(work, 'config', 'core.hooksPath')).toBe('hooks');
    expect(git(remote, 'show', 'match/m1:hooks/pre-commit')).toContain('orewar hook pre-commit');
    expect(git(work, 'status', '--porcelain')).toBe('');
    expect(ensureHooks(work)).toBe('hooks/ is there: left as it is');
    // A fresh clone has no config of its own: hooks/ that is there is turned on.
    git(work, 'config', '--unset', 'core.hooksPath');
    expect(ensureHooks(work, true)).toBe('hooks/ is there: core.hooksPath set');
    // Removed by the agent: left so, and its choice of hooksPath with it.
    git(work, 'rm', '-rq', 'hooks'); commit(work, 'no hooks'); git(work, 'config', '--unset', 'core.hooksPath');
    expect(ensureHooks(work)).toBe('hooks/ was removed: left so');
    expect(existsSync(join(work, 'hooks'))).toBe(false);
  });

  it('come with a new player\'s starter setup, turned on once it is pushed', () => {
    const dir = join(root, 'starter');
    mkdirSync(dir);
    expect(initWorkingCopy(dir, false)).toBe(true);
    expect(git(dir, 'show', 'HEAD:hooks/pre-push')).toContain('orewar hook pre-push');
    expect(git(dir, 'config', 'core.hooksPath')).toBe('hooks');
  });
});
