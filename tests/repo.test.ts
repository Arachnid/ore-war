import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { main } from '../src/cli';
import { Library } from '../src/harness/library';
import { LOOK } from '../src/look/types';
import { MANIFEST, RepoError, checkPath, fleetAt, notesLine, prepFromRepo, repoFiles, starterSetup, type RepoSnapshot } from '../src/harness/repo';
import { gitSnapshot, writeRepo } from '../src/harness/repo-git';

const tmp = () => mkdtempSync(join(tmpdir(), 'ore-repo-'));
const git = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
/** A commit held in memory: path -> text. */
const snapshot = (files: Record<string, string>): RepoSnapshot => ({ commit: 'c0ffee'.repeat(7), read: async (p) => files[p] ?? null });
const manifest = (m: object) => JSON.stringify({ version: 1, base: null, designs: [], ...m });
const MINER = 'export function tick(): void {}\n';

describe('setups kept in a git repository', () => {
  it('round-trips the example setup through a repository, and the game compiles it at the commit', async () => {
    const examples = await Library.withExamples();
    examples.notes = 'miners first';
    examples.tests.set('smoke', 'export function run(): void {}');
    const file = examples.toFile('examples');
    const dir = tmp();
    const commit = writeRepo(dir, file);
    expect(commit).toMatch(/^[0-9a-f]{40}$/);
    expect(JSON.parse(readFileSync(join(dir, MANIFEST), 'utf8')).base).toBe('base');
    expect(readFileSync(join(dir, 'NOTES.md'), 'utf8')).toBe('miners first\n');

    const back = await prepFromRepo(gitSnapshot(dir), 'm');
    expect(back.commit).toBe(commit);
    expect(back.baseProgram).toBe(file.baseProgram);
    expect(back.blueprints).toEqual(file.blueprints);
    expect(back.livery).toEqual(file.livery);
    expect(back.notes).toBe('miners first\n');
    expect(back.tests).toEqual([{ name: 'smoke', source: 'export function run(): void {}\n' }]);
    expect(back.designs.map((d) => [d.name, d.kind, d.parts, d.look])).toEqual(file.designs.map((d) => [d.name, d.kind, d.parts, d.look]));
    const lib = await Library.fromFile(back);
    expect([...lib.designs.keys()].sort()).toEqual([...examples.designs.keys()].sort());
  });

  it('reads the commit asked for, not the working tree, and only what is committed', async () => {
    const dir = tmp();
    const first = writeRepo(dir, (await Library.withExamples()).toFile('x'));
    writeFileSync(join(dir, 'bots/miner.ts'), '// uncommitted\n' + MINER);
    expect((await prepFromRepo(gitSnapshot(dir), 'm')).designs.find((d) => d.name === 'miner')!.source).not.toContain('uncommitted');
    git(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qam', 'second');
    expect((await prepFromRepo(gitSnapshot(dir), 'm')).designs.find((d) => d.name === 'miner')!.source).toContain('uncommitted');
    expect((await prepFromRepo(gitSnapshot(dir, first), 'm')).commit).toBe(first);
    expect(() => gitSnapshot(dir, 'no-such-branch')).toThrow(RepoError);
  });

  it('makes a repository of its own inside another one, never committing to the one around it', () => {
    const outer = tmp();
    git(outer, 'init', '-q');
    const inner = join(outer, 'player');
    mkdirSync(inner);
    writeRepo(inner, { version: 1, model: 'm', notes: '', baseProgram: null, designs: [], tests: [] });
    expect(existsSync(join(inner, '.git'))).toBe(true);
    expect(() => git(outer, 'rev-parse', 'HEAD')).toThrow();
  });

  it('writes one file per design, by kind, and leaves out what is empty', () => {
    const files = repoFiles({ version: 1, model: 'm', notes: '', baseProgram: 'b', designs: [
      { name: 'b', kind: 'base', parts: null, source: MINER }, { name: 'm', kind: 'bot', parts: { cargo: 1 } as never, source: 'x' },
    ], tests: [] });
    expect([...files.keys()].sort()).toEqual(['base/b.ts', 'bots/m.ts', MANIFEST]);
    expect(files.get('bots/m.ts')).toBe('x\n');
    const m = JSON.parse(files.get(MANIFEST)!);
    expect(m.designs).toEqual([{ name: 'b', kind: 'base', source: 'base/b.ts' }, { name: 'm', kind: 'bot', source: 'bots/m.ts', parts: { cargo: 1 } }]);
    expect(m).not.toHaveProperty('tests');
    expect(m).not.toHaveProperty('blueprints');
  });

  it('says what is wrong with a repository the game cannot read', async () => {
    const bad = async (files: Record<string, string>) => {
      try { await prepFromRepo(snapshot(files), 'm'); } catch (e) { expect(e).toBeInstanceOf(RepoError); return (e as Error).message; }
      throw new Error('accepted');
    };
    expect(await bad({})).toMatch(/no orewar\.json/);
    expect(await bad({ [MANIFEST]: '{' })).toMatch(/not valid JSON/);
    expect(await bad({ [MANIFEST]: '{"version":2}' })).toMatch(/"version": 1/);
    expect(await bad({ [MANIFEST]: '{"version":1}' })).toMatch(/must list "designs"/);
    expect(await bad({ [MANIFEST]: manifest({ designs: Array(99).fill({}) }) })).toMatch(/at most/);
    expect(await bad({ [MANIFEST]: manifest({ designs: [7] }) })).toMatch(/must be an object/);
    expect(await bad({ [MANIFEST]: manifest({ designs: [{ name: 'a', kind: 'tank', source: 'a.ts' }] }) })).toMatch(/kind must be/);
    expect(await bad({ [MANIFEST]: manifest({ designs: [{ name: 'a', kind: 'bot', source: 'bots/a.ts' }] }) })).toMatch(/bots\/a\.ts is not in commit c0ffeec0ffee/);
    expect(await bad({ [MANIFEST]: manifest({ tests: [{ name: 't', source: '../t.ts' }] }) })).toMatch(/not a path in the repository/);
    expect(await bad({ [MANIFEST]: manifest({ notes: '/etc/passwd' }) })).toMatch(/not a path/);
  });

  it('accepts a bare manifest: no notes, tests, blueprints or livery', async () => {
    const p = await prepFromRepo(snapshot({ [MANIFEST]: manifest({ base: 'b', designs: [{ name: 'b', kind: 'base', source: 'b.ts' }] }), 'b.ts': MINER }), 'm');
    expect(p).toMatchObject({ notes: '', baseProgram: 'b', tests: [], designs: [{ name: 'b', kind: 'base', parts: null, source: MINER }] });
    expect(p).not.toHaveProperty('blueprints');
  });

  it('checks paths', () => {
    for (const ok of ['a.ts', 'bots/a-b_c.ts', 'x/y/z.ts']) expect(checkPath(ok, 'p')).toBe(ok);
    for (const no of ['', '/a', 'a//b', './a', 'a/../b', '..', '.hidden', 'a b', 7]) expect(() => checkPath(no, 'p')).toThrow(RepoError);
  });
});

describe('command line with repositories', () => {
  async function cli(...argv: string[]): Promise<{ code: number; out: string }> {
    const lines: string[] = [];
    const code = await main(argv, (l) => lines.push(l));
    return { code, out: lines.join('\n') };
  }

  it('repo-init writes the examples or a prep file, and run plays a faction from its repository', async () => {
    const dir = tmp();
    const init = await cli('repo-init', join(dir, 'red'));
    expect(init.code, init.out).toBe(0);
    expect(init.out).toMatch(/at commit [0-9a-f]{40}/);
    const prep = join(dir, 'prep.json');
    writeFileSync(prep, JSON.stringify({ version: 1, model: 'm', notes: 'n', baseProgram: null, designs: [], tests: [] }));
    expect((await cli('repo-init', join(dir, 'blue'), '--from', prep)).code).toBe(0);
    expect(readFileSync(join(dir, 'blue', 'NOTES.md'), 'utf8')).toBe('n\n');
    expect((await cli('repo-init')).code).toBe(1);

    // A model faction whose gateway refuses every call: the match still runs, from the repository's setup.
    const server = http.createServer((req, res) => { req.resume(); req.on('end', () => { res.writeHead(401, { 'content-type': 'application/json' }); res.end('{"errors":[{"message":"no"}]}'); }); });
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    const names = ['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_API_TOKEN', 'AI_GATEWAY_URL'];
    const before = names.map((n) => process.env[n]);
    Object.assign(process.env, { CLOUDFLARE_ACCOUNT_ID: 'acct', CLOUDFLARE_API_TOKEN: 'cfat_fake-0123456789abcdef', AI_GATEWAY_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/ai/v1` });
    try {
      const cfg = join(dir, 'c.json');
      writeFileSync(cfg, JSON.stringify({ map: join(__dirname, '../maps/faultline.json'), factions: [
        { name: 'red', adapter: 'gateway', model: 'anthropic/claude-haiku-5.5', repo: 'red' },
        { name: 'blue', adapter: 'scripted' },
      ] }));
      const run = await cli('run', cfg, '--out', join(dir, 'out'), '--ticks', '200');
      expect(run.code, run.out).toBe(0);
      expect(run.out).toContain(`red: playing commit ${git(join(dir, 'red'), 'rev-parse', 'HEAD')} of red`);

      writeFileSync(cfg, JSON.stringify({ map: join(__dirname, '../maps/faultline.json'), factions: [
        { name: 'red', adapter: 'gateway', model: 'anthropic/claude-haiku-5.5', repo: 'red', ref: 'nope' },
        { name: 'blue', adapter: 'scripted' },
      ] }));
      const missing = await cli('run', cfg, '--out', join(dir, 'out'), '--ticks', '200');
      expect(missing.code).toBe(1);
      expect(missing.out).toMatch(/no commit "nope"/);
    } finally {
      server.close();
      names.forEach((n, i) => { if (before[i] === undefined) delete process.env[n]; else process.env[n] = before[i]; });
    }
  });
});

describe('a new player\'s repository', () => {
  it('starts with the same setup as the example library, written without compiling', async () => {
    const { starterSetup } = await import('../src/harness/repo');
    const lib = (await Library.withExamples()).toFile('starter');
    const s = starterSetup();
    expect(s.designs).toEqual(lib.designs);
    expect(s.livery).toEqual(lib.livery);
    // It starts on the base program that runs the factory, with the blueprints its slots expect, then the other bots.
    expect(s.baseProgram).toBe('foreman');
    expect(s.blueprints!.slice(0, 3)).toEqual(['miner', 'relay', 'raider']);
    expect([...s.blueprints!].sort()).toEqual([...lib.blueprints!].sort());
  });

  it('can carry a signing key of its own, the same in every example that signs', async () => {
    const { starterSetup } = await import('../src/harness/repo');
    const s = starterSetup(0xabc);
    const signing = s.designs.filter((d) => d.source.includes('const KEY'));
    expect(signing.length).toBeGreaterThan(1);
    for (const d of signing) {
      expect(d.source).toContain('const KEY: u32 = 0x00000ABC;');
      expect(d.source).not.toContain('5EED1234');
      expect(d.source).toContain('// working after WINDOW ticks. This key was made for your repository');
    }
    const lib = await Library.withExamples();
    for (const d of signing) expect(await lib.save(`${d.name}2`, d.kind, d.parts, d.source)).toMatchObject({ ok: true });
  });

  it('is written and pushed by the box at its first start, and left alone after', async () => {
    const { initWorkingCopy } = await import('../src/devbox/init');
    const origin = tmp(), work = tmp();
    git(origin, 'init', '-q', '--bare', '-b', 'main');
    execFileSync('git', ['clone', '-q', origin, work], { stdio: 'pipe' });
    expect(initWorkingCopy(work)).toBe(true);
    expect(git(origin, 'rev-parse', 'main')).toBe(git(work, 'rev-parse', 'HEAD'));
    const first = await prepFromRepo(gitSnapshot(origin, 'main'), 'm');
    expect(first.baseProgram).toBe('foreman');
    expect(first.designs.find((d) => d.name === 'foreman')!.source).not.toContain('0x5EED1234');
    expect(initWorkingCopy(work)).toBe(false);
  });
});

describe("a player's fleet, for its model page", () => {
  const snapOf = (files: Record<string, string>): RepoSnapshot => ({ commit: 'f'.repeat(40), read: async (p) => files[p] ?? null });
  it('lists the designs with parts and looks but no sources, the livery, and a line of the notes', async () => {
    const files = repoFiles({ ...starterSetup(), notes: '# Notes\n\n---\n| a | b |\nok\n- **Raiders** wait for the *second* wake-up before going east.\nmore' });
    const fleet = await fleetAt(snapOf(Object.fromEntries(files)));
    expect(fleet.commit).toBe('f'.repeat(40));
    expect(fleet.designs.length).toBeGreaterThan(2);
    expect(fleet.designs.every((d) => !('source' in d))).toBe(true);
    expect(fleet.designs.find((d) => d.kind === 'base')?.parts).toBeNull();
    expect(fleet.designs.find((d) => d.name === 'miner')?.parts?.cargo).toBeGreaterThan(0);
    expect(fleet.notes).toBe('Raiders wait for the second wake-up before going east.');
    // No notes file, a bad notes path, odd entries: what can be read is shown.
    const m = JSON.parse(files.get(MANIFEST)!) as { designs: unknown[]; notes?: string; livery?: unknown };
    m.designs.push(null, { name: 'x', kind: 'tank' });
    m.notes = '../secret'; m.livery = { primary: '#112233', accent: '#445566' };
    const odd = await fleetAt(snapOf({ [MANIFEST]: JSON.stringify(m) }));
    expect(odd.notes).toBe('');
    expect(odd.livery).toEqual({ primary: '#112233', accent: '#445566' });
    expect(odd.designs).toHaveLength(fleet.designs.length);
    await expect(fleetAt(snapOf({}))).rejects.toBeInstanceOf(RepoError);
  });
  it("draws its base in the faction's base look, repaired; the default look when it has none or it is unusable", async () => {
    const files = repoFiles(starterSetup());
    const m = JSON.parse(files.get(MANIFEST)!) as { base: string | null; baseLook?: unknown };
    const baseOf = async (man: unknown) => (await fleetAt(snapOf({ [MANIFEST]: JSON.stringify(man) }))).designs.find((d) => d.kind === 'base');
    expect((await baseOf({ ...m, baseLook: undefined }))?.look).toBeUndefined();
    expect((await baseOf({ ...m, baseLook: 'nonsense' }))?.look).toBeUndefined();
    const colour = Array.from({ length: LOOK.base.rows }, (_, y) => (y === 0 ? 'T'.repeat(LOOK.base.half) : 'P'.repeat(LOOK.base.half)));
    const look = (await baseOf({ ...m, baseLook: { colour } }))?.look;
    expect(look?.colour).toHaveLength(LOOK.base.rows);
  });
  it("shows only the base program and the bots its slots name, in slot order", async () => {
    const files = repoFiles(starterSetup());
    const m = JSON.parse(files.get(MANIFEST)!) as { base: string | null; blueprints?: string[]; designs: { name: string; kind: string; slots?: string[] }[] };
    const read = async (man: unknown) => fleetAt(snapOf({ [MANIFEST]: JSON.stringify(man) }));
    const names = (f: Awaited<ReturnType<typeof fleetAt>>) => f.designs.map((d) => d.name);
    // The starter base is foreman: its slots, not the other example bots or bases.
    expect(names(await read(m))).toEqual(['foreman', 'miner', 'relay', 'raider', 'heavy']);
    // Switch the base to rusher: only its bots.
    expect(names(await read({ ...m, base: 'rusher' }))).toEqual(['rusher', 'miner', 'fighter']);
    // A slot naming a design that is not there is skipped; a repeated one shows once.
    const odd = { ...m, designs: m.designs.map((d) => (d.name === 'rusher' ? { ...d, slots: ['fighter', 'ghost', 'fighter', 'miner'] } : d)), base: 'rusher' };
    expect(names(await read(odd))).toEqual(['rusher', 'fighter', 'miner']);
    // A base with no slots: the manifest's blueprints.
    const noSlots = { ...m, base: 'rusher', blueprints: ['raider', 'miner'], designs: m.designs.map((d) => (d.name === 'rusher' ? { ...d, slots: undefined } : d)) };
    expect(names(await read(noSlots))).toEqual(['rusher', 'raider', 'miner']);
    // Neither slots nor blueprints, or no base: every bot (and the base, if any).
    const bare = { ...noSlots, blueprints: undefined };
    const bots = m.designs.filter((d) => d.kind === 'bot').map((d) => d.name);
    expect(names(await read(bare)).sort()).toEqual(['rusher', ...bots].sort());
    expect(names(await read({ ...bare, base: null })).sort()).toEqual([...bots].sort());
  });
  it('picks a line of notes that reads as a sentence, cut short', () => {
    expect(notesLine('')).toBe('');
    expect(notesLine('# Only a heading\n\n```\ncode\n```')).toBe('');
    expect(notesLine('1. Build three miners first, then a guard.')).toBe('Build three miners first, then a guard.');
    expect(notesLine(`${'word '.repeat(60)}`, 20)).toBe('word word word word…');
  });
});
