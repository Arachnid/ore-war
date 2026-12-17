// Practice matches saved in the dev box, the short answer, and `orewar sim` asking them more; with --match, the same
// questions of the real match in the debrief, asked of the game, which keeps its fog rules.
import { execFileSync } from 'node:child_process';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { orewar } from '../src/devbox/orewar';
import { simulateHere, workingTree } from '../src/devbox/simulate';
import { boxText, KEEP, loadSim, saveSim, SIMS, simCommand, type SavedSim } from '../src/devbox/sims';
import { TurnDoor } from '../src/harness/door';
import { Library } from '../src/harness/library';
import { MatchRecord } from '../src/harness/record';
import { prepFromRepo, repoFiles, starterSetup } from '../src/harness/repo';
import { playPractice, ToolExecutor } from '../src/harness/tools';
import type { Replay } from '../src/replay/format';

/** A git repository holding the starter setup, committed. */
function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orewar-sims-'));
  for (const [path, body] of repoFiles(starterSetup())) { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), body); }
  const git = (...a: string[]) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  git('init', '-q', '-b', 'main'); git('add', '-A'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'start');
  return dir;
}
const ask = async (dir: string, ...argv: string[]): Promise<{ code: number; text: string }> => {
  const said: string[] = [];
  const code = await simCommand(argv, dir, (t) => said.push(t));
  return { code, text: said.join('\n') };
};

let dir: string;
let said: string[];
beforeAll(async () => {
  dir = repo();
  said = [];
  expect(await simulateHere({ ticks: 600, opponent: 'rush', seed: 2 }, dir, (t) => said.push(t), undefined)).toBe(0);
});

describe('a practice match in the box', () => {
  it('answers short, result first, and is saved where git does not look', () => {
    const text = said[0];
    expect(text).toMatch(/^Practice match against rush example, seed 2, starting at site 0, played here from your working tree in [\d.]+ s/);
    expect(text.split('\n')[1]).toMatch(/^RESULT: (YOU WON|YOU LOST|DRAW).*The match ran 600 ticks\.$/);
    expect(text).toContain('Over time (you | rush example):');
    expect(text).toContain('Your fleet by design:');
    expect(text).toMatch(/Most steps one run used, of its budget: base [\d,]+ of 20,000/);
    expect(text).toContain('Saved as sim 2-rush-0.');
    expect(text).not.toContain('=== Tick');
    expect(text.split('\n').length).toBeLessThan(45);
    expect(existsSync(join(dir, SIMS, '2-rush-0.jsonl.gz'))).toBe(true);
    expect(readFileSync(join(dir, '.git/info/exclude'), 'utf8')).toMatch(/^\.orewar\/$/m);
    expect(execFileSync('git', ['-C', dir, 'status', '--porcelain'], { encoding: 'utf8' })).toBe('');
    const s = loadSim(dir) as SavedSim;
    expect(s.setup.head).toMatch(/^[0-9a-f]{40}$/);
    expect(s.setup.dirty).toBe(false);
    expect(s.setup.designs.find((d) => d.name === 'miner')).toMatchObject({ file: 'bots/miner.ts', blob: expect.stringMatching(/^[0-9a-f]{40}$/) });
    expect(s.replay.ticks).toHaveLength(600);
    expect(s.replay.ticks.some((t) => t.acts?.length)).toBe(true);
    expect(s.reports.map((r) => r.tick)).toEqual([0, 100, 200, 300, 400, 500, 600]);
  });

  it('prints the whole report with --full, and names a second run of the same seed apart', async () => {
    const more: string[] = [];
    expect(await simulateHere({ ticks: 200, opponent: 'rush', seed: 2, full: true }, dir, (t) => more.push(t), undefined)).toBe(0);
    expect(more[0]).toContain('--- the match as your wake-up reports would have shown it');
    expect(more[0]).not.toContain('radio_log');
    expect(more[0]).toMatch(/Saved as sim 2-rush-0-2: `orewar sim` asks it more/);
    const list = await ask(dir, 'list');
    expect(list.text).toMatch(/^Saved practice matches, newest first \(2; the last 50 are kept\)/);
    expect(list.text).toMatch(/\n2-rush-0-2: \d+ min ago, against rush example, seed 2, starting at site 0; .*The match ran 200 ticks\. \(at [0-9a-f]{7}\)/);
    expect(JSON.parse((await ask(dir, 'list', '--json')).text).map((s: { name: string }) => s.name)).toEqual(['2-rush-0-2', '2-rush-0']);
    // The newest is read unless --sim names another.
    expect((await ask(dir, 'report')).text).toContain('Practice match 2-rush-0-2');
    expect((await ask(dir, 'report', '--sim', '2-rush-0')).text).toContain('Practice match 2-rush-0 ');
    const none = await ask(dir, 'report', '--sim', 'nope');
    expect(none).toEqual({ code: 1, text: expect.stringMatching(/^no saved practice match "nope"\. `orewar sim list` lists them; the newest is 2-rush-0-2/) });
  });

  it('keeps the last 50', () => {
    const d = mkdtempSync(join(tmpdir(), 'orewar-keep-'));
    const s = loadSim(dir, '2-rush-0-2') as SavedSim;
    const small: Omit<SavedSim, 'name'> = { ...s, replay: { ...s.replay, ticks: s.replay.ticks.slice(0, 2) }, reports: [] };
    for (let i = 0; i < KEEP + 3; i++) saveSim(d, { ...small, args: { seed: i } });
    const kept = readdirSync(join(d, SIMS));
    expect(kept.filter((f) => f.endsWith('.jsonl.gz'))).toHaveLength(KEEP);
    expect(kept.filter((f) => f.endsWith('.json'))).toHaveLength(KEEP);
    expect(kept).not.toContain('0-examples-0.jsonl.gz');
    expect(kept).toContain(`${KEEP + 2}-examples-0.jsonl.gz`);
  });
});

describe('orewar sim, on a saved practice match', () => {
  const S = ['--sim', '2-rush-0'];

  it('shows the wake-up report at a tick, and the map as known then or as it was', async () => {
    const r = await ask(dir, 'report', '--at', '250', ...S);
    expect(r.code).toBe(0);
    expect(r.text).toMatch(/would have read \(there is one every 100 ticks, and one at the end, tick 600\):\n=== Wake-up at tick 200 of at most/);
    expect(r.text).not.toMatch(/radio_log|read_map|Your notes/);
    expect(JSON.parse((await ask(dir, 'report', '--at', '0', '--json', ...S)).text)).toMatchObject({ tick: 0, ticks: [0, 100, 200, 300, 400, 500, 600] });
    const known = await ask(dir, 'map', '--at', '100', ...S);
    expect(known.text).toMatch(/the map as your side knew it at tick 100 .*'\?' not yet seen/);
    expect(known.text).toMatch(/\n {2}0 [.#~^?Ee]+\n/);
    const truth = await ask(dir, 'map', '--at', '300', '--truth', ...S);
    expect(truth.text).toMatch(/the map at tick 300 as it was \(practice: the whole truth\)/);
    expect(truth.text).toContain('B');
    expect(truth.text).not.toMatch(/\n +\d+ [^\n]*\?/);
    expect(JSON.parse((await ask(dir, 'map', '--truth', '--json', ...S)).text).tick).toBe(599);
  });

  it('lists events by type, unit, design and ticks, a page at a time', async () => {
    const all = await ask(dir, 'events', ...S);
    expect(all.text).toMatch(/events in ticks 0 to 599, of every type but log, shot and radio \(--type log,shot,radio for those\): \d+\./);
    expect(all.text).toMatch(/\ntick \d+ \[built\] you built #\d+ \(you miner\) from "miner"/);
    const built = JSON.parse((await ask(dir, 'events', '--type', 'built', '--json', ...S)).text) as { tick: number; units: number[]; text: string }[];
    const miner = built.find((e) => e.text.startsWith('you built') && e.text.includes('miner'))!;
    expect(miner).toBeDefined();
    const one = await ask(dir, 'events', '--unit', String(miner.units[0]), '--type', 'built', ...S);
    expect(one.text).toMatch(new RegExp(`involving #${miner.units[0]}, of type built: 1\\.`));
    const theirs = await ask(dir, 'events', '--design', 'fighter', '--type', 'built', '--from', '50', '--to', '400', ...S);
    expect(theirs.text).toMatch(/events in ticks 50 to 400 involving bots built as fighter, of type built: [1-9]/);
    expect(theirs.text).not.toContain('miner');
    expect((await ask(dir, 'events', '--design', 'nothing', ...S)).text).toMatch(/^no unit was built as "nothing" in this match\. Built: /);
    expect(await ask(dir, 'events', '--type', 'nonsense', ...S)).toMatchObject({ code: 1, text: expect.stringMatching(/^there is no event type "nonsense"/) });
    // Shots are many: a page, and how to get the next.
    const shots = await ask(dir, 'events', '--type', 'shot,radio', ...S);
    const more = /add --row (\d+)\./.exec(shots.text);
    if (more) {
      const next = await ask(dir, 'events', '--type', 'shot,radio', '--row', more[1], ...S);
      expect(next.text).toMatch(new RegExp(`… rows ${more[1]}-\\d+ of \\d+\\.`));
    }
    expect((await ask(dir, 'events', '--row', '100000', ...S)).text).toMatch(/^--row 100000 is past the end/);
    expect(await ask(dir, 'events', '--from', 'x', ...S)).toMatchObject({ code: 2, text: '--from must be a whole number, 0 or more' });
  });

  it('follows one unit tick by tick, with what each action came to', async () => {
    const built = JSON.parse((await ask(dir, 'events', '--type', 'built', '--json', ...S)).text) as { units: number[]; text: string }[];
    const id = built.find((e) => e.text.startsWith('you built') && e.text.includes('miner'))!.units[0];
    const r = await ask(dir, 'unit', String(id), ...S);
    expect(r.code).toBe(0);
    expect(r.text).toMatch(new RegExp(`^Practice match 2-rush-0 \\(against rush example, seed 2, starting at site 0\\), unit ${id}:\\n#${id}: a bot built as "miner"`));
    expect(r.text).toContain('Tick by tick (where it was;');
    expect(r.text).toMatch(/\nticks? \d+(-\d+)? \(\d+,\d+\)( to \(\d+,\d+\))?: (walking: \d+ steps? taken|mine [A-Z]+: mined \d+ \(30\))/);
    const json = JSON.parse((await ask(dir, 'unit', String(id), '--from', '0', '--to', '300', '--json', ...S)).text);
    expect(json.life).toContain(`#${id}`);
    expect(json.ticks.length).toBeGreaterThan(0);
    const later = await ask(dir, 'unit', String(id), '--row', '2', ...S);
    expect(later.text).not.toContain('a bot built as');
    expect((await ask(dir, 'unit', ...S)).code).toBe(2);
    expect((await ask(dir, 'unit', '999999', ...S)).text).toMatch(/^there is no unit 999999/);
  });

  it('gives the match record, and finds text in every event', async () => {
    const r = await ask(dir, 'record', ...S);
    expect(r.text).toMatch(/^Practice match 2-rush-0 .*:\nYour match as you/);
    expect(r.text).toContain('This is practice: every side\'s bots are named.');
    expect(r.text).toContain('`orewar sim unit <id>` follows one of your units');
    expect(r.text).not.toMatch(/--match|Your agent woke/);
    const f = await ask(dir, 'find', 'fighter', ...S);
    expect(f.text).toMatch(/events in ticks 0 to 599, saying "fighter": [1-9]/);
    expect(JSON.parse((await ask(dir, 'find', 'zzzz-nothing', '--json', ...S)).text)).toEqual([]);
    expect((await ask(dir, 'find', ...S)).code).toBe(2);
  });

  it('says what it takes, and refuses what it cannot read', async () => {
    expect((await ask(dir)).text).toMatch(/^orewar sim <query>/);
    expect((await ask(dir, 'what')).text).toMatch(/^no query "what"/);
    expect((await ask(dir, 'list', '--at')).code).toBe(2);
    expect(await ask(mkdtempSync(join(tmpdir(), 'orewar-empty-')), 'report')).toMatchObject({ code: 1, text: expect.stringMatching(/^no practice match is saved here yet/) });
    expect((await ask(dir, 'record', '--match')).text).toBe('--match needs the game, which cannot be reached');
    const help: string[] = [];
    expect(await orewar(['help', 'sim'], {}, (t) => help.push(t), dir)).toBe(0);
    expect(help[0]).toContain('report [--at <tick>]');
    expect(await orewar(['sim', 'list'], {}, (t) => help.push(t), dir)).toBe(0);
    expect(help[1]).toMatch(/^Saved practice matches/);
  });

  it('points practice at its own commands where a report names the game\'s', () => {
    expect(boxText('heard 3 (channel 1: 3). See radio_log. Your base sent 2 word(s), which radio_log does not show: no unit hears its own.'))
      .toBe('heard 3 (channel 1: 3). `orewar sim events --type radio` lists what was sent. Your base sent 2 word(s): no unit hears its own.');
    expect(boxText('Map: 12 cells. It is too large to show here: read_map shows it, whole or in part.')).toBe('Map: 12 cells. `orewar sim map --at <tick>` shows it.');
  });
});

describe('orewar sim --match, in the debrief', () => {
  /** A finished match for faction 0 to ask about: a practice match's record, with one wake-up of its own. */
  async function served(record: boolean): Promise<{ url: string; close: () => void; slot: ReturnType<TurnDoor['slot']> }> {
    const lib = await Library.fromFile(await prepFromRepo(workingTree(dir), 'p'));
    const r = await playPractice({ ticks: 300, opponent: 'rush' }, lib, {}, () => Library.withExamples(), true);
    if ('error' in r) throw new Error(r.error);
    const replay: Replay = { ...r.report.kept!.replay };
    replay.wakes = [0, 100].map((tick) => ({ k: 'wake', tick, faction: 0, observation: { text: `=== Wake-up at tick ${tick} ===\n\nMap: 4 of 9 cells known\n  0 .?.\n\nRadio: none` }, transcript: [], commands: [], dms: [], notes: '' }));
    const door = new TurnDoor(), slot = door.slot();
    slot.repo = () => workingTree(dir);
    slot.open(new ToolExecutor(new Library(), undefined, { repo: true, ...(record ? { record: new MatchRecord(replay, 0) } : {}) }), 1);
    const server = http.createServer(door.handler());
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close(), slot };
  }

  it('asks the game, under the same commands, without listing or counting the game\'s own', async () => {
    const g = await served(true);
    try {
      const env = { OREWAR_GAME_URL: g.url, OREWAR_TOKEN: g.slot.token };
      const run = async (...argv: string[]) => { const said: string[] = []; const code = await orewar(['sim', ...argv], env, (t) => said.push(t), dir); return { code, text: said.join('\n') }; };
      expect(g.slot.defs().map((d) => d.name)).not.toEqual(expect.arrayContaining(['match_record']));
      expect(g.slot.defs().map((d) => d.name).filter((n) => /^match_|unit_history/.test(n))).toEqual([]);
      const rec = await run('record', '--match');
      expect(rec.text).toMatch(/^Your match as you/);
      expect(rec.text).toContain('`orewar sim unit <id> --match` follows one of your units');
      const died = await run('events', '--type', 'built', '--match');
      expect(died.code).toBe(0);
      expect(died.text).toMatch(/^Events in ticks 0 to 299, of type built/);
      const page = /add --row (\d+)\./.exec((await run('events', '--type', 'shot,built', '--match')).text);
      if (page) expect((await run('events', '--type', 'shot,built', '--row', page[1], '--match')).text).toMatch(new RegExp(`… rows ${page[1]}-`));
      const found = await run('find', 'miner', '--match');
      expect(found.text).toMatch(/saying "miner"/);
      const rep = await run('report', '--at', '150', '--match');
      expect(rep.text).toMatch(/^Your wake-up report at tick 100 \(wake-up 2 of 2; the others were at ticks 0\):\n=== Wake-up at tick 100/);
      expect((await run('map', '--match')).text).toBe('The map as your report at tick 100 showed it:\nMap: 4 of 9 cells known\n  0 .?.');
      expect(await run('map', '--truth', '--match')).toMatchObject({ code: 1, text: expect.stringMatching(/^--truth is not for the real match/) });
      expect((await run('events', '--design', 'miner', '--match')).text).toMatch(/^--design reads practice matches only/);
      expect((await run('list', '--match')).code).toBe(2);
      expect(JSON.parse((await run('record', '--json', '--match')).text).text).toMatch(/^Your match as you/);
      // Other sides' units are theirs: refused, as the game's command refuses them.
      const theirs = r0(g);
      if (theirs !== undefined) expect((await run('unit', String(theirs), '--match')).text).toMatch(/was never yours/);
      expect((await run('unit', '--from', '0', '--match')).code).toBe(2);
      // None of it spent the turn's one game command.
      expect(g.slot.calls).toBe(0);
    } finally { g.close(); }
  });

  it('says when there is no match to read', async () => {
    const g = await served(false);
    try {
      const said: string[] = [];
      expect(await orewar(['sim', 'record', '--match'], { OREWAR_GAME_URL: g.url, OREWAR_TOKEN: g.slot.token }, (t) => said.push(t), dir)).toBe(1);
      expect(said[0]).toMatch(/^--match reads the match you played, in your debrief once it is over/);
    } finally { g.close(); }
  });
});

/** A unit of faction 1 in the slot's record, if any. */
function r0(g: { slot: ReturnType<TurnDoor['slot']> }): number | undefined {
  const rec = (g.slot as unknown as { tools: { practice: { record?: MatchRecord } } }).tools.practice.record!;
  for (const t of rec.replay.ticks) for (const u of t.units) if (u[2] === 1 && u[1] === 0) return u[0];
  return undefined;
}
