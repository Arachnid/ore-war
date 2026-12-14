// The revision round (src/harness/revise.ts, `arena revise`): a model reads how its setup did in a series,
// practises against the setups it met, and saves a new prep file.
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { main, revisedPath } from '../src/cli';
import { Library, type PrepFile } from '../src/harness/library';
import { runRevision } from '../src/harness/prep';
import { exampleEntry, playSeries, prepEntry, type SeriesEntry, type SeriesFile, type SeriesGame } from '../src/harness/rate';
import { REVISION, met, revisionBrief, turnedReport, worstGame } from '../src/harness/revise';
import { ScriptedAgent } from '../src/harness/scripted';
import type { SimReport } from '../src/harness/simulate';
import type { MapFile } from '../src/sim/types';
import { open } from './helpers';

const root = join(__dirname, '..');
const small = (name: string): MapFile => ({
  name, width: 32, height: 14, rows: open(32, 14),
  deposits: [{ x: 7, y: 4, kind: 'ore', amount: 1500 }, { x: 24, y: 9, kind: 'ore', amount: 1500 }, { x: 5, y: 8, kind: 'crystal', amount: 400 }, { x: 26, y: 5, kind: 'crystal', amount: 400 }],
  sites: [{ x: 2, y: 2 }, { x: 29, y: 11 }],
});
const game = (result: 1 | 0 | -1, hp: [number, number], o: Partial<SeriesGame> = {}): SeriesGame => ({ map: 'm', seed: 1, site: 0, ticks: 100, result, hp, killedAt: -1, ...o });

describe('choosing what to show', () => {
  it('the worst game is a loss before a draw, then the widest margin, then the soonest', () => {
    const games = [game(1, [400, 0]), game(0, [400, 400]), game(-1, [100, 400], { seed: 2 }), game(-1, [0, 400], { seed: 3, ticks: 900 }), game(-1, [0, 400], { seed: 4, ticks: 500 })];
    expect(worstGame(games, false).seed).toBe(4);
    // From the other side the first game is the loss.
    expect(worstGame(games, true)).toBe(games[0]);
    expect(worstGame([game(0, [400, 400]), game(1, [400, 300], { seed: 9 })], true).seed).toBe(9);
  });

  it('a report can be turned to read from the second side', () => {
    const r = { ticks: 9, places: [0, 1], factions: [{ name: 'a' }, { name: 'b' }], wakeInterval: 100, updates: [{ every: 100, text: ['seen by b'] }] } as unknown as SimReport;
    const t = turnedReport(r);
    expect(t.places).toEqual([1, 0]);
    expect(t.factions.map((f) => f.name)).toEqual(['b', 'a']);
    expect(t.updates).toBe(r.updates);
    expect(turnedReport(t)).toEqual(r);
  });
});

describe('a revision', () => {
  let examples: Library, idleLib: Library;
  let strong: SeriesEntry, strong2: SeriesEntry, idle: SeriesEntry;
  let series: SeriesFile;
  const maps = [small('north'), small('south')];
  const byName = new Map(maps.map((m) => [m.name, m]));
  beforeAll(async () => {
    examples = await Library.withExamples();
    strong = exampleEntry(examples);
    strong2 = { ...exampleEntry(examples, 'other#1'), model: 'other' };
    idleLib = await Library.withExamples();
    idleLib.baseProgram = null;
    idleLib.notes = 'Keep the miners near home.';
    idle = prepEntry(idleLib, { id: 'idle#1', model: 'idle', prep: 'idle.json' });
    // idle is the second entry against the examples and the first against "other".
    series = playSeries([strong, idle, strong2], { maps, seeds: 2, ticks: 1500 });
  });
  const input = (id: string, lib: Library) => ({ series, id, entries: new Map([strong, idle, strong2].map((e) => [e.id, e])), maps: byName, lib });

  it('lists the setups it met, hardest first', () => {
    const faced = met(series, 'idle#1');
    expect(faced.map((m) => m.label)).toEqual(['rival-1', 'rival-2']);
    // It was the second entry against the examples and the first against "other".
    expect(faced.map((m) => [m.rival, m.flip]).sort()).toEqual([['examples#1', true], ['other#1', false]]);
    expect(faced.map((m) => m.rival).sort()).toEqual(['examples#1', 'other#1']);
    const mine = (m: (typeof faced)[number]) => (m.flip ? 1 - m.pair.score : m.pair.score);
    expect(mine(faced[0])).toBeLessThanOrEqual(mine(faced[1]));
    expect(met(series, 'nobody#1')).toEqual([]);
  });

  it('tells the agent how its setup did, with its worst game against each rival in full', () => {
    const { text, rivals } = revisionBrief(input('idle#1', idleLib));
    expect(rivals.map((r) => r.name)).toEqual(['rival-1', 'rival-2']);
    expect(text).toMatch(/^This is a revision session\. Your setup has played a series with nobody awake on either side: 8 games against each of 2 other setup\(s\), on 2 map\(s\) \(north, south\), 2 seeds a map/);
    expect(text).toContain('base program NONE (your base built nothing)');
    expect(text).toContain('Your notes:\nKeep the miners near home.');
    // Never the other setups' names: only labels.
    expect(text).not.toContain('examples#1');
    expect(text).not.toContain('other#1');
    for (const m of met(series, 'idle#1')) {
      const games = m.pair.games, sign = m.flip ? -1 : 1;
      const w = games.filter((g) => g.result * sign > 0).length, l = games.filter((g) => g.result * sign < 0).length;
      expect(w).toBe(0);
      expect(text).toContain(`${m.label}: 0-${8 - l}-${l}, margin `);
      const worst = worstGame(games, m.flip);
      expect(text).toContain(`=== against ${m.label}: map ${worst.map}, seed ${worst.seed}, you started at site ${m.flip ? 1 - worst.site : worst.site} ===`);
      // The report is of the recorded game: the same base hit points, read from the agent's side.
      const [mine, theirs] = m.flip ? [worst.hp[1], worst.hp[0]] : worst.hp;
      const section = text.slice(text.indexOf(`=== against ${m.label}`));
      expect(section).toMatch(new RegExp(`--- opponent \\(${m.label}\\), the truth at the end ---\\nbase ${theirs} hp`));
      expect(section).toMatch(mine < theirs ? /\nYOU LOST/ : /\nDRAW/);
      // The match is told from the agent's own side, whichever entry of the pair it was: its base built nothing.
      expect(section).toContain('--- the match as your wake-up reports would have shown it');
    }
    expect(text).toMatch(/by map: north 0-\d-\d, south 0-\d-\d/);
    expect(text).toMatch(/by your starting site: site 0 0-\d-\d, site 1 0-\d-\d/);
    expect(text).toContain('opponent "rival-1", "rival-2"');
    expect(text).toContain('full reports: your worst game against each');
  });

  it('reports only the hardest rivals in full when there are many', () => {
    const many = Array.from({ length: REVISION.reports + 1 }, (_x, i) => ({ ...exampleEntry(examples, `m${i}#1`), model: `m${i}` }));
    const big = playSeries([idle, ...many], { maps: [maps[0]], seeds: 1, ticks: 40 });
    const { text, rivals } = revisionBrief({ series: big, id: 'idle#1', entries: new Map([idle, ...many].map((e) => [e.id, e])), maps: byName, lib: idleLib });
    expect(rivals.length).toBe(REVISION.reports + 1);
    expect(text).toContain(`full reports: your worst game against the ${REVISION.reports} hardest`);
    expect(text.match(/=== against rival-/g)!.length).toBe(REVISION.reports);
    expect(text).not.toContain('Your notes:\nKeep the miners near home.\n\nYour notes:');
  });

  it('refuses a setup or a map the series does not have', () => {
    expect(() => revisionBrief(input('ghost#1', idleLib))).toThrow('the series has no setup "ghost#1". It has: examples#1, idle#1, other#1');
    const alone = playSeries([idle, { ...idle, id: 'idle#2' }, strong], { maps: [maps[0]], seeds: 1, ticks: 30 });
    const lonely: SeriesFile = { ...alone, pairs: alone.pairs.filter((p) => p.a !== 'idle#1' && p.b !== 'idle#1') };
    expect(() => revisionBrief({ ...input('idle#1', idleLib), series: lonely })).toThrow('"idle#1" played nobody in this series');
    expect(() => revisionBrief({ ...input('idle#1', idleLib), maps: new Map() })).toThrow(/names a map "(north|south)" that was not given/);
    expect(() => revisionBrief({ ...input('idle#1', idleLib), entries: new Map([[idle.id, idle]]) })).toThrow(/names a setup "(examples|other)#1" that was not given/);
  });

  it('the agent can practise against the setups it met and save a changed setup', async () => {
    const { text, rivals } = revisionBrief(input('idle#1', idleLib));
    const said: string[] = [];
    const agent = new ScriptedAgent(async (obs, tools) => {
      said.push(obs.text);
      const before = await tools.call('simulate_match', { opponent: 'rival-1', ticks: 300 });
      said.push(before.text);
      said.push((await tools.call('simulate_match', { opponent: 'rival-9' })).text);
      await tools.call('set_base_program', { design: 'foreman', blueprints: ['miner', 'relay', 'raider', 'heavy'] });
      await tools.call('write_notes', { text: 'Revised: the foreman now runs the factory.' });
      await tools.call('end_turn', {});
    });
    const before = idleLib.toFile('idle');
    const file = await runRevision(agent, 'idle', before, text, { rivals });
    expect(said[0]).toBe(text);
    expect(said[1]).toMatch(/^Practice match 1 against rival-1, seed 1, starting at site 0\./);
    expect(said[2]).toBe('opponent must be "examples", "rush", "rival-1", "rival-2" or "mirror"');
    expect(file).toMatchObject({ version: 1, model: 'idle', baseProgram: 'foreman', blueprints: ['miner', 'relay', 'raider', 'heavy'], notes: 'Revised: the foreman now runs the factory.' });
    expect(file.skipped).toBeUndefined();
    // The library it started from is untouched: a revision is a new file.
    expect(idleLib.baseProgram).toBeNull();
    expect(before.baseProgram).toBeNull();
    // An agent that breaks leaves the setup as it was, and says so.
    const broken = await runRevision({ model: 'x', wake: async () => { throw new Error('boom'); } }, 'idle', before, text);
    expect(broken).toMatchObject({ baseProgram: null, skipped: 'agent failed: boom' });
  });
});

describe('arena revise', () => {
  const tmp = () => mkdtempSync(join(tmpdir(), 'arena-revise-'));
  async function cli(...argv: string[]): Promise<{ code: number; out: string }> {
    const lines: string[] = [];
    const code = await main(argv, (l) => lines.push(l));
    return { code, out: lines.join('\n') };
  }
  let server: http.Server, url: string, status = 200;
  const bodies: string[] = [];
  beforeAll(async () => {
    // An OpenAI-compatible endpoint whose model says one line and stops.
    server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        bodies.push(body);
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(status === 200
          ? { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'Nothing to change.' } }], usage: { prompt_tokens: 100, completion_tokens: 5 } }
          : { error: { message: `bad key ${req.headers.authorization}` } }));
      });
    });
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
    process.env.ARENA_TEST_REVISE_KEY = 'sk-fake-revise-0123456789';
  });
  afterAll(() => { server.closeAllConnections(); server.close(); delete process.env.ARENA_TEST_REVISE_KEY; });

  it('names the file a revision is saved as', () => {
    expect(revisedPath('/x/prep-red.json')).toBe('/x/prep-red.r2.json');
    expect(revisedPath('/x/prep-red.r2.json')).toBe('/x/prep-red.r3.json');
    expect(revisedPath('prep-red-1.r9.json')).toBe('prep-red-1.r10.json');
    expect(revisedPath('prep')).toBe('prep.r2');
  });

  it('shows a model its series and saves what it leaves, beside the prep it revised', async () => {
    const dir = tmp();
    const lib = await Library.withExamples();
    lib.baseProgram = null;
    writeFileSync(join(dir, 'prep-a.json'), JSON.stringify(lib.toFile('model-a')));
    const maps = [join(root, 'maps/faultline.json'), join(root, 'maps/highlands.json')];
    const seriesCfg = join(dir, 'series.json');
    writeFileSync(seriesCfg, JSON.stringify({ maps, seeds: 1, ticks: 150, entries: [{ model: 'model-a', preps: ['prep-a.json'] }, { model: 'examples', preps: ['examples'] }] }));
    const cfg = join(dir, 'match.json');
    const faction = { name: 'red', adapter: 'gateway', model: 'model-a', baseUrl: url, apiKeyEnv: 'ARENA_TEST_REVISE_KEY' };
    writeFileSync(cfg, JSON.stringify({ map: maps[0], prep: { toolCalls: 5 }, factions: [faction, { name: 'blue', adapter: 'scripted' }] }));
    const args = ['revise', cfg, 'red', '--series', seriesCfg, '--entry', 'model-a#1'];

    expect((await cli('revise', cfg, 'red')).out).toContain('usage: arena revise');
    expect((await cli(...args)).out).toMatch(/no series results at .*out\/series\.json\. Play the series first/);
    expect((await cli('rate', seriesCfg)).code).toBe(0);
    expect((await cli('revise', cfg, 'blue', '--series', seriesCfg, '--entry', 'model-a#1')).out).toContain('no model faction called "blue"');
    expect((await cli('revise', cfg, 'red', '--series', seriesCfg, '--entry', 'examples#1')).out).toContain('--entry must be a setup of the series that came from a prep file. It has: model-a#1');
    writeFileSync(join(dir, 'bad-results.json'), '{}');
    expect((await cli(...args, '--results', join(dir, 'bad-results.json'))).out).toContain('is not a series file');
    expect(bodies.length).toBe(0);

    const r = await cli(...args);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('model-a#1: revision with model-a (5 tool calls');
    expect(r.out).toContain('against 1 setup(s) it met');
    expect(r.out).toContain('To play the next round, list prep-a.r2.json in place of prep-a.json');
    const sent = JSON.parse(bodies[0]) as { messages: { role: string; content: unknown }[] };
    const shown = JSON.stringify(sent.messages);
    expect(shown).toContain('This is a revision session.');
    expect(shown).toContain('=== against rival-1: map ');
    expect(JSON.stringify(JSON.parse(bodies[0]).tools)).toContain('rival-1');
    const revised: PrepFile = JSON.parse(readFileSync(join(dir, 'prep-a.r2.json'), 'utf8'));
    expect(revised).toMatchObject({ version: 1, model: 'model-a', baseProgram: null });
    expect(revised.usage?.calls).toBe(1);
    expect(readFileSync(join(dir, 'prep-a.r2.json'), 'utf8')).not.toContain('sk-fake');

    // Another model may do the revising; the file goes where it is told; a failed session still leaves a file, and says so.
    writeFileSync(cfg, JSON.stringify({ map: maps[0], practiceMap: 'nowhere.json', factions: [{ ...faction, model: 'model-z' }, { name: 'blue', adapter: 'scripted' }] }));
    expect((await cli(...args)).out).toContain('no such practice map file');
    writeFileSync(join(dir, 'broken-map.json'), '{"name":"x"}');
    writeFileSync(cfg, JSON.stringify({ map: maps[0], practiceMap: 'broken-map.json', factions: [{ ...faction, model: 'model-z' }, { name: 'blue', adapter: 'scripted' }] }));
    expect((await cli(...args)).out).toMatch(/practice map .*broken-map\.json: /);
    writeFileSync(cfg, JSON.stringify({ map: maps[0], practiceMap: maps[0], factions: [{ ...faction, model: 'model-z' }, { name: 'blue', adapter: 'scripted' }] }));
    status = 401;
    const failed = await cli(...args, '--out', join(dir, 'deep', 'again.json'));
    status = 200;
    expect(failed.code).toBe(1);
    expect(failed.out).toContain('note: "model-a#1" was prepared by model-a; it is being revised by model-z');
    expect(failed.out).toContain('the revision did not finish');
    expect(failed.out).not.toContain('sk-fake');
    expect(existsSync(join(dir, 'deep', 'again.json'))).toBe(true);
    expect(readFileSync(join(dir, 'deep', 'again.json'), 'utf8')).not.toContain('sk-fake');

    // Results played from other prep files are refused.
    const other = await Library.withExamples();
    writeFileSync(join(dir, 'prep-a.json'), JSON.stringify(other.toFile('model-a')));
    expect((await cli(...args)).out).toContain('was not played from the prep files the config lists now (setup "model-a#1" has changed)');
    const results = join(dir, 'out', 'series.json');
    const played: SeriesFile = JSON.parse(readFileSync(results, 'utf8'));
    played.entries[0] = { ...played.entries[0], hash: createHash('sha256').update(readFileSync(join(dir, 'prep-a.json'))).digest('hex') };
    played.entries[1] = { ...played.entries[1], id: 'stranger#1' };
    played.pairs[0] = { ...played.pairs[0], b: 'stranger#1' };
    writeFileSync(results, JSON.stringify(played));
    expect((await cli(...args)).out).toContain('(setup "stranger#1" is not in the config)');
  });
});
