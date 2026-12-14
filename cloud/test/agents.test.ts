import { afterEach, describe, expect, it } from 'vitest';
import type { AgentsPage, CodeTree } from '../../src/server/api';
import type { HeaderLine } from '../../src/replay/format';
import { CodeError, MAX_DIFF_FILES, MAX_DIFF_LINES, MAX_FILE_BYTES, agentsOf, codeAt, commitsSince, diffAt, fleetOf, replayHeader, type CommitMeta, type ReadableRepo } from '../src/agents';
import type { ArtifactsNamespace } from '../src/devbox';
import { E, get } from './helpers';
import { repoFiles, starterSetup } from '../../src/harness/repo';

const c = (n: number): string => String(n).repeat(40).slice(0, 40);
const START = c(1), A = c(2), B = c(3), LATER = c(4);
const HEADER: HeaderLine = {
  k: 'header', version: 7, map: { name: 'm', width: 1, height: 1, rows: ['.'], deposits: [], sites: [] }, seed: 1, rules: {} as HeaderLine['rules'], parts: {},
  factions: [
    { name: 'Red', site: 0, model: 'anthropic/claude-test', repo: { branch: 'match/abc', commit: START } },
    { name: 'Blue', site: 1, model: 'scripted' },
  ],
};

/** A repository: main's log newest first, and a tiny tree at every commit. */
function fakeRepo(log: CommitMeta[]): ReadableRepo & { asked: string[] } {
  const asked: string[] = [];
  const blobs: Record<string, string> = { b1: '{"version":1}\n', b2: 'export function tick() {}\n', b3: 'x\0y', big: 'z'.repeat(MAX_FILE_BYTES + 1) };
  const trees: Record<string, { name: string; hash: string; type: string }[]> = {
    root: [{ name: 'orewar.json', hash: 'b1', type: 'blob' }, { name: 'bots', hash: 'bots', type: 'tree' }, { name: 'vendor', hash: 'sub', type: 'gitlink' }, { name: 'a.bin', hash: 'b3', type: 'blob' }, { name: 'big.ts', hash: 'big', type: 'blob' }],
    bots: [{ name: 'miner.ts', hash: 'b2', type: 'blob' }],
  };
  return {
    asked,
    log: async (o) => { asked.push(o?.ref ?? ''); return log; },
    readCommit: async (hash) => (log.some((x) => x.hash === hash) ? { hash, treeHash: 'root' } : null),
    readTree: async (hash) => trees[hash] ?? null,
    readBlob: async (hash) => (blobs[hash] !== undefined ? new Blob([blobs[hash]]) : null),
  };
}
const ns = (repo: ReadableRepo, seen: string[] = []): ArtifactsNamespace => ({ get: async (name) => { seen.push(name); return repo as never; }, create: async () => ({}) });
const LOG: CommitMeta[] = [
  { hash: B, message: 'Raiders hold back until tick 600\n\nmore words', committedAt: 300 },
  { hash: A, message: 'miners first', committedAt: 200 },
  { hash: START, message: 'start', committedAt: 100 },
  { hash: c(9), message: 'older', committedAt: 50 },
];

describe("a side's commits in a match", () => {
  it('lists the commits since the start, oldest first, in ms', () => {
    expect(commitsSince(LOG, START)).toEqual([{ hash: A, message: 'miners first', at: 200_000 }, { hash: B, message: 'Raiders hold back until tick 600\n\nmore words', at: 300_000 }]);
    // A log that never reaches the start gives what it has; a commit with no hash ends it.
    expect(commitsSince([{ hash: B }, {}, { hash: A }], START)).toEqual([{ hash: B, message: '', at: 0 }]);
    expect(commitsSince([{ hash: START }], START)).toEqual([]);
    expect(commitsSince([{ hash: A, message: 'x'.repeat(5000) }], START)[0].message).toHaveLength(2000);
  });
  it('gives each repository side its branch, start and commits, and leaves out the others', async () => {
    const repo = fakeRepo(LOG), seen: string[] = [];
    const page = await agentsOf(ns(repo, seen), HEADER);
    expect(page.agents).toEqual([{ faction: 0, branch: 'match/abc', start: START, commits: commitsSince(LOG, START) }]);
    expect(seen).toEqual(['anthropic-claude-test']);
    expect(repo.asked).toEqual(['match/abc']);
    // No repositories, or one that cannot be read: the side is still listed, with no commits.
    expect((await agentsOf(undefined, HEADER)).agents[0].commits).toEqual([]);
    const broken: ArtifactsNamespace = { get: async () => { throw new Error('gone'); }, create: async () => ({}) };
    expect((await agentsOf(broken, HEADER)).agents[0].commits).toEqual([]);
  });
});

describe("a side's code at a commit", () => {
  const at = (commit: string, path = '', faction = 0) => codeAt(ns(fakeRepo(LOG)), HEADER, faction, commit, path);
  const refused = async (p: Promise<unknown>): Promise<number> => { try { await p; return 0; } catch (e) { expect(e).toBeInstanceOf(CodeError); return (e as CodeError).status; } };
  it('lists folders, folders first, and gives files as text', async () => {
    const top = await at(B);
    expect('tree' in top && top.tree).toEqual({ commit: B, path: '', entries: [
      { name: 'bots', path: 'bots', type: 'folder' }, { name: 'a.bin', path: 'a.bin', type: 'file' }, { name: 'big.ts', path: 'big.ts', type: 'file' }, { name: 'orewar.json', path: 'orewar.json', type: 'file' },
    ] } satisfies CodeTree);
    const bots = await at(START, 'bots');
    expect('tree' in bots && bots.tree.entries).toEqual([{ name: 'miner.ts', path: 'bots/miner.ts', type: 'file' }]);
    expect(await at(A, 'bots/miner.ts')).toEqual({ file: 'export function tick() {}\n' });
  });
  it('refuses what is not one of the side\'s commits in the match, or not a readable text file', async () => {
    expect(await refused(at(c(9)))).toBe(404); // before the match
    expect(await refused(at(LATER))).toBe(404);
    expect(await refused(at('abc'))).toBe(400);
    expect(await refused(at(A, '../x'))).toBe(400);
    expect(await refused(at(A, '', 1))).toBe(404); // played without a repository
    expect(await refused(at(A, '', 5))).toBe(404);
    expect(await refused(at(A, 'nope.ts'))).toBe(404);
    expect(await refused(at(A, 'orewar.json/x'))).toBe(404);
    expect(await refused(at(A, 'vendor'))).toBe(404);
    expect(await refused(at(A, 'a.bin'))).toBe(415);
    expect(await refused(at(A, 'big.ts'))).toBe(413);
    expect(await refused(codeAt(undefined, HEADER, 0, A, ''))).toBe(503);
    expect(await refused(codeAt(ns({}), HEADER, 0, A, ''))).toBe(503);
    const noCommit = { ...fakeRepo(LOG), readCommit: async () => null };
    expect(await refused(codeAt(ns(noCommit), HEADER, 0, A, ''))).toBe(404);
    const noBlob = { ...fakeRepo(LOG), readBlob: async () => null };
    expect(await refused(codeAt(ns(noBlob), HEADER, 0, A, 'orewar.json'))).toBe(404);
  });
});

describe('what a commit changed', () => {
  /** A repository whose commits each have their own tree, given as path -> text. */
  function treesRepo(at: Record<string, Record<string, string>>): ReadableRepo {
    const blobs = new Map<string, string>(), trees = new Map<string, { name: string; hash: string; type: string }[]>();
    const build = (files: [string, string][]): string => {
      const here = new Map<string, [string, string][]>(), entries: { name: string; hash: string; type: string }[] = [];
      for (const [path, text] of files) {
        const [head, ...rest] = path.split('/');
        if (rest.length) here.set(head, [...(here.get(head) ?? []), [rest.join('/'), text]]);
        else { const hash = `blob:${text}`; blobs.set(hash, text); entries.push({ name: head, hash, type: 'blob' }); }
      }
      for (const [name, inner] of here) entries.push({ name, hash: build(inner), type: 'tree' });
      const hash = `tree:${JSON.stringify(entries)}`;
      trees.set(hash, entries);
      return hash;
    };
    const roots = new Map(Object.entries(at).map(([c, files]) => [c, build(Object.entries(files))]));
    return {
      log: async () => LOG,
      readCommit: async (hash) => (roots.has(hash) ? { hash, treeHash: roots.get(hash) } : null),
      readTree: async (hash) => trees.get(hash) ?? null,
      readBlob: async (hash) => (blobs.has(hash) ? new Blob([blobs.get(hash)!]) : null),
    };
  }
  const STEPS: Record<string, Record<string, string>> = {
    [START]: { 'orewar.json': '{"version":1}\n', 'bots/miner.ts': 'a\nb\nc\n', 'bots/old.ts': 'gone\n', 'same/x.ts': 'x\n', 'shape': 'file\n' },
    [A]: { 'orewar.json': '{"version":1}\n', 'bots/miner.ts': 'a\nB\nc\n', 'bots/new.ts': 'hi\n', 'same/x.ts': 'x\n', 'shape/inner.ts': 'now a folder\n', 'bin': 'x\0y' },
    [B]: { 'orewar.json': '{"version":2}\n', 'bots/miner.ts': 'a\nB\nc\n', 'bots/new.ts': 'hi\n', 'same/x.ts': 'x\n', 'shape/inner.ts': 'now a folder\n', 'bin': 'x\0z', 'big.ts': 'z'.repeat(MAX_FILE_BYTES + 1) },
  };
  const refused = async (p: Promise<unknown>): Promise<number> => { try { await p; return 0; } catch (e) { expect(e).toBeInstanceOf(CodeError); return (e as CodeError).status; } };

  it("diffs a side's first commit against the start, and later ones against the commit before", async () => {
    const repo = ns(treesRepo(STEPS));
    const first = await diffAt(repo, HEADER, 0, A);
    expect(first.parent).toBe(START);
    expect(first.more).toBe(0);
    expect(first.files.map((f) => `${f.change} ${f.path} +${f.adds} -${f.dels}${f.note ? ` (${f.note})` : ''}`)).toEqual([
      'added bin +0 -0 (not text)', 'changed bots/miner.ts +1 -1', 'added bots/new.ts +1 -0', 'removed bots/old.ts +0 -1', 'added shape/inner.ts +1 -0', 'removed shape +0 -1',
    ]);
    expect(first.files.find((f) => f.path === 'bots/miner.ts')?.hunks).toEqual([{ lines: [
      { k: 'same', text: 'a', a: 1, b: 1 }, { k: 'del', text: 'b', a: 2 }, { k: 'add', text: 'B', b: 2 }, { k: 'same', text: 'c', a: 3, b: 3 },
    ] }]);
    const second = await diffAt(repo, HEADER, 0, B);
    expect(second.parent).toBe(A);
    expect(second.files.map((f) => [f.path, f.change, f.note])).toEqual([['big.ts', 'added', 'too big to show'], ['bin', 'changed', 'not text'], ['orewar.json', 'changed', undefined]]);
  });
  it('leaves out files past the most shown, and lines past the most counted', async () => {
    const many = Object.fromEntries(Array.from({ length: MAX_DIFF_FILES + 5 }, (_, i) => [`f${String(i).padStart(3, '0')}.ts`, `${i}\n`]));
    const wide = await diffAt(ns(treesRepo({ [START]: {}, [A]: many })), HEADER, 0, A);
    expect(wide.files).toHaveLength(MAX_DIFF_FILES);
    expect(wide.more).toBe(5);
    const long = 'x\n'.repeat(MAX_DIFF_LINES / 2 + 1);
    const tall = await diffAt(ns(treesRepo({ [START]: {}, [A]: { 'a.ts': long, 'b.ts': long } })), HEADER, 0, A);
    expect(tall.files.map((f) => f.note)).toEqual([undefined, 'too many changed lines to show']);
    expect(tall.files[1]).toMatchObject({ adds: MAX_DIFF_LINES / 2 + 1, hunks: [] });
  });
  it('refuses the start commit, commits outside the match, and sides without a repository', async () => {
    const repo = ns(treesRepo(STEPS));
    expect(await refused(diffAt(repo, HEADER, 0, START))).toBe(404);
    expect(await refused(diffAt(repo, HEADER, 0, c(9)))).toBe(404);
    expect(await refused(diffAt(repo, HEADER, 0, 'abc'))).toBe(400);
    expect(await refused(diffAt(repo, HEADER, 1, A))).toBe(404);
    expect(await refused(diffAt(undefined, HEADER, 0, A))).toBe(503);
    expect(await refused(diffAt(ns({}), HEADER, 0, A))).toBe(503);
    expect(await refused(diffAt(ns(treesRepo({ [A]: {} })), HEADER, 0, A))).toBe(404); // the start cannot be read
    const noBlob = { ...treesRepo(STEPS), readBlob: async () => null };
    expect((await diffAt(ns(noBlob), HEADER, 0, A)).files[0].note).toBe('cannot be read');
  });
});

const gz = async (text: string): Promise<ReadableStream<Uint8Array>> => new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));

describe('the replay header', () => {
  it('reads only the first line', async () => {
    expect(await replayHeader(await gz(`${JSON.stringify(HEADER)}\n{"k":"tick"}\n`))).toEqual(HEADER);
    expect(await replayHeader(await gz(JSON.stringify(HEADER)))).toEqual(HEADER);
    expect(await replayHeader(await gz('{"k":"tick"}\n'))).toBeNull();
    expect(await replayHeader(await gz('not json\n'))).toBeNull();
    expect(await replayHeader(new Blob(['not gzip at all']).stream())).toBeNull();
  });
});

describe('the agents and code calls', () => {
  afterEach(async () => { await E.DB.exec('DELETE FROM matches'); });
  const ID = 'agentsmatch00001';
  const insert = (key: string | null) => E.DB.prepare("INSERT INTO matches (id, created, finished, status, map, seed, ticks, factions, public, stop_token_hash, replay_key) VALUES (?, 1, 2, 'done', 'faultline', 1, 50, '[]', 1, 'h', ?)").bind(ID, key).run();

  it('answers each repository side from the replay header; 404 with no match or no replay', async () => {
    expect((await get(`/api/matches/${ID}/agents`)).status).toBe(404);
    await insert(null);
    expect((await get(`/api/matches/${ID}/agents`)).status).toBe(404);
    await E.DB.exec('DELETE FROM matches');
    await insert('replays/agents.replay.gz');
    await E.REPLAYS.put('replays/agents.replay.gz', await new Response(await gz(`${JSON.stringify(HEADER)}\n`)).arrayBuffer());
    const r = await get(`/api/matches/${ID}/agents`);
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('public, max-age=300');
    // The tests have no repositories bound: the side is listed with no commits.
    expect(await r.json()).toEqual({ agents: [{ faction: 0, branch: 'match/abc', start: START, commits: [] }] } satisfies AgentsPage);
    expect((await get(`/api/matches/${ID}/code/0?commit=${A}`)).status).toBe(503);
    expect((await get(`/api/matches/${ID}/code/1?commit=${A}`)).status).toBe(404);
    expect((await get(`/api/matches/nope/code/0`)).status).toBe(404);
    expect((await get(`/api/matches/${ID}/diff/0?commit=${A}`)).status).toBe(503);
    expect((await get(`/api/matches/${ID}/diff/1?commit=${A}`)).status).toBe(404);
    expect((await get(`/api/matches/nope/diff/0`)).status).toBe(404);
    expect((await get(`/api/matches/nope/agents`)).status).toBe(404);
    expect((await E.REPLAYS.put('replays/agents.replay.gz', 'broken'))).toBeTruthy();
    expect((await get(`/api/matches/${ID}/agents`)).status).toBe(500);
    expect((await get(`/api/matches/${ID}/code/0?commit=${A}`)).status).toBe(500);
    expect((await get(`/api/matches/${ID}/diff/0?commit=${A}`)).status).toBe(500);
    const post = await (await import('./helpers')).app.fetch(new Request(`https://ore.example/api/matches/${ID}/code/0`, { method: 'POST' }));
    expect(post.status).toBe(405);
  });
});

describe("a model's fleet", () => {
  const files = repoFiles({ ...starterSetup(), notes: '# Notes\nMiners first, raiders at the second wake-up.\n' });
  const repo = (head: string | null, has = files) => ({
    log: async () => (head ? [{ hash: head }] : []),
    readFile: async ({ path }: { path: string }) => (has.has(path) ? new Blob([has.get(path)!]) : null),
    createToken: async () => 'x', info: async () => ({ remote: '' }),
  });
  const refused = async (p: Promise<unknown>): Promise<number> => { try { await p; return 0; } catch (e) { expect(e).toBeInstanceOf(CodeError); return (e as CodeError).status; } };
  it("reads main's designs and a line of notes", async () => {
    const seen: string[] = [];
    const fleet = await fleetOf({ get: async (n) => { seen.push(n); return repo(A); }, create: async () => ({}) }, 'anthropic/claude-test');
    expect(seen).toEqual(['anthropic-claude-test']);
    expect(fleet.commit).toBe(A);
    expect(fleet.notes).toBe('Miners first, raiders at the second wake-up.');
    expect(fleet.designs.some((d) => d.name === 'miner' && d.kind === 'bot')).toBe(true);
  });
  it('is a 404 for a model with no repository, no main, or no manifest; 503 with no repositories', async () => {
    const ns = (r: unknown): ArtifactsNamespace => ({ get: async () => r as never, create: async () => ({}) });
    expect(await refused(fleetOf(undefined, 'a/b'))).toBe(503);
    expect(await refused(fleetOf(ns(repo(A)), 'scripted'))).toBe(404);
    expect(await refused(fleetOf(ns(repo(A)), ''))).toBe(404);
    expect(await refused(fleetOf({ get: async () => { throw new Error('no such repo'); }, create: async () => ({}) }, 'a/b'))).toBe(404);
    expect(await refused(fleetOf(ns(repo(null)), 'a/b'))).toBe(404);
    expect(await refused(fleetOf(ns(repo(A, new Map())), 'a/b'))).toBe(404);
    const broken = { ...repo(A), readFile: async () => { throw new Error('down'); } };
    await expect(fleetOf(ns(broken), 'a/b')).rejects.toThrow('down');
  });
  it('answers over HTTP', async () => {
    expect((await get('/api/models/fleet?name=a%2Fb')).status).toBe(503); // no repositories bound in the tests
    const post = await (await import('./helpers')).app.fetch(new Request('https://ore.example/api/models/fleet?name=a', { method: 'POST' }));
    expect(post.status).toBe(405);
  });
});
