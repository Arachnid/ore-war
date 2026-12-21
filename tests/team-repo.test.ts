// A team's repository (cloud/src/team-repo.ts, src/devbox/team-git.ts): who may read and push it, that a match plays
// nothing but what is committed there on its branch, and that it stays from match to match.
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { publicGitFetch } from '../cloud/src/git';
import { TEAM_PUSH_BYTES, teamGitFetch, teamRepoRead } from '../cloud/src/team-repo';
import { gitCredential, gitEnv, selfCommand } from '../src/devbox/team-git';
import { loadAccount, loadTeam } from '../src/devbox/kit';
import { TEAM_GIT_PATH } from '../src/server/api';
import { teamPreface } from '../src/server/runner';
import { parseReplay } from '../src/replay/reader';
import { player, site } from './team-site';

const closers: (() => void)[] = [];
afterEach(() => { for (const c of closers.splice(0)) c(); });
type Player = Awaited<ReturnType<typeof player>>;
/** Not execFileSync: the site it talks to is in this process. */
const git = async (cwd: string, args: string[], env?: NodeJS.ProcessEnv): Promise<string> => (await promisify(execFile)('git', args, { cwd, encoding: 'utf8', ...(env ? { env } : {}) })).stdout.trim();
const account = (p: Player) => loadAccount(p.env)!;

describe('a team\'s repository', () => {
  it('is its own: git is answered for its team token and nobody else, and never at the public address', async () => {
    const s = await site(closers);
    const a = await player(s.url, 'Aces'), b = await player(s.url, 'Bees');
    const at = (token: string | null, path = '/info/refs?service=git-upload-pack', scheme = 'Basic') => fetch(`${s.url}${TEAM_GIT_PATH}${path}`, { headers: token === null ? {} : { authorization: `${scheme} ${scheme === 'Basic' ? Buffer.from(`any:${token}`).toString('base64') : token}` } });
    for (const token of [null, '', 'owt_' + 'x'.repeat(43)]) {
      const r = await at(token);
      expect(r.status).toBe(401);
      expect(r.headers.get('www-authenticate')).toMatch(/^Basic /);
    }
    expect((await at(account(a).token)).status).toBe(200);
    expect((await at(account(a).token, undefined, 'Bearer')).status).toBe(200);
    // Only git's own requests go through.
    for (const path of ['/config', '/info/refs', '/objects/info/packs', '/info/refs?service=git-archive']) expect((await at(account(a).token, path)).status).toBe(404);
    // Each team has a repository of its own, by its id: neither sees the other's.
    const ids = [...s.accounts.teams.values()].map((t) => t.id);
    await at(account(b).token);
    for (const id of ids) await expect(s.gits.ns.get(`team-${id}`)).resolves.toBeTruthy();
    // The address anyone may clone a model player's repository from does not have it.
    const open = await publicGitFetch(new Request(`https://orewars.ai/git/team-${ids[0]}/info/refs?service=git-upload-pack`), (repo) => s.gits.ns.get(repo));
    expect(open.status).toBe(404);
  });

  it('refuses a push over the size limit, however it is sent, and answers 503 with no repositories', async () => {
    const s = await site(closers);
    const a = await player(s.url, 'Aces');
    const push = (headers: Record<string, string>, body: BodyInit | null, ns: typeof s.gits.ns | undefined = s.gits.ns) => teamGitFetch(new Request(`http://site${TEAM_GIT_PATH}/git-receive-pack`, { method: 'POST', headers: { authorization: `Bearer ${account(a).token}`, ...headers }, body, duplex: 'half' } as RequestInit), ns, s.accounts, Date.now());
    let left = TEAM_PUSH_BYTES / 65536 + 2;
    const chunked = new ReadableStream<Uint8Array>({ pull: (c) => { if (left-- > 0) c.enqueue(new Uint8Array(65536)); else c.close(); } });
    expect((await push({}, chunked)).status).toBe(413);
    expect(left).toBeGreaterThan(-1); // it was stopped there, not read to the end
    expect((await push({}, new Uint8Array(TEAM_PUSH_BYTES + 1))).status).toBe(413);
    expect((await teamGitFetch(new Request(`http://site${TEAM_GIT_PATH}/git-receive-pack`, { method: 'POST', headers: { authorization: `Bearer ${account(a).token}` }, body: '0000' }), undefined, s.accounts, Date.now())).status).toBe(503);
  });

  it('is read by the runner only as a team\'s repository, at a commit on the match\'s branch', async () => {
    const s = await site(closers), read = async (path: string) => (await teamRepoRead(new URL(`http://team.internal${path}`), s.gits.ns)).status;
    const q = `?commit=${'a'.repeat(40)}&path=orewar.json`;
    expect(await read(`/anthropic-claude/abcdefghjkmn${q}`)).toBe(404); // a model player's
    expect(await read(`/team-0123456789abcdef01/main${q}`)).toBe(404); // no match's branch
    expect(await read(`/team-0123456789abcdef01/abcdefghjkmn${q}`)).toBe(409); // nothing pushed
  });

  it('names itself to git by name when installed, and as it was started from a clone', () => {
    expect(selfCommand(['/usr/bin/node', '/usr/local/bin/orewar'], [])).toBe('orewar');
    expect(selfCommand(['/usr/bin/node', '/x y/orewar.ts'], ['--import', 'file:///it\'s'])).toBe(`'/usr/bin/node' '--import' 'file:///it'\\''s' '/x y/orewar.ts'`);
  });

  it('gives git the token for its own site only, and never on a command line or in an address', () => {
    const a = { site: 'https://orewars.ai', token: 'owt_secret', handle: 'Aces' };
    expect(gitCredential('get', 'protocol=https\nhost=orewars.ai\n', a)).toBe('username=team\npassword=owt_secret\n');
    expect(gitCredential('get', 'protocol=http\nhost=orewars.ai\n', a)).toBe('');
    expect(gitCredential('get', 'protocol=https\nhost=github.com\n', a)).toBe('');
    expect(gitCredential('store', 'protocol=https\nhost=orewars.ai\n', a)).toBe('');
    expect(gitCredential('get', 'protocol=https\nhost=orewars.ai\n', null)).toBe('');
    const env = gitEnv(a);
    expect(env.GIT_CONFIG_KEY_1).toBe('http.https://orewars.ai/.extraHeader');
    expect(JSON.stringify(env)).not.toContain('owt_secret');
  });
});

describe('what a team plays', () => {
  it('is what it has committed on the match\'s branch, and stays in its repository for the next match', async () => {
    const s = await site(closers, { tickCap: 250 });
    const a = await player(s.url, 'Aces'), b = await player(s.url, 'Bees');
    expect((await a.run('team', '--model', 'Claude Opus 5.5')).code).toBe(0);
    const dir = await a.repo();
    expect(await git(dir, ['log', '--format=%s'])).toBe('Starter setup');
    expect(readFileSync(join(dir, 'CLAUDE.md'), 'utf8')).toBe('@AGENTS.md\n');
    expect(await git(dir, ['ls-files'])).toMatch(/^NOTES\.md$/m);
    expect(readFileSync(join(dir, '.git/config'), 'utf8')).not.toContain(account(a).token);
    expect((await a.run('challenge')).code).toBe(0);
    const { code, token } = loadTeam(a.env)!;
    expect((await b.run('accept', code)).code).toBe(0);

    const other = (async () => { for (;;) { const w = await b.run('wait'); if (w.code !== 0 || /^The match is over/.test(w.out)) return w.out; } })();
    const first = await a.run('wait');
    // The report that opens the match says which model the team is listed under, and how to change it.
    expect(first.out).toContain('Your team is listed on the site as playing with "Claude Opus 5.5". If that is not the model you are, by name and version, put it right now: `orewar team --model "<name and version>"`.');

    const call = async (input: unknown) => (await (await fetch(`${s.url}/api/challenges/${code}/door/call`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'save_design', input }) })).json()) as { text: string; isError?: boolean };
    const manifest = JSON.parse(readFileSync(join(dir, 'orewar.json'), 'utf8')) as { designs: { name: string; kind?: string; source: string }[] };
    const { name, source: file } = manifest.designs.find((d) => d.kind !== 'base')!;
    // Source sent as text is not taken, with a commit beside it or without.
    const text = readFileSync(join(dir, file), 'utf8'), start = await git(dir, ['rev-parse', 'HEAD']);
    expect(await call({ name, kind: 'bot', source: text })).toMatchObject({ isError: true });
    // A commit that is in the repository (main has it) but not on this match's branch is not taken either.
    expect((await call({ name, commit: start })).isError).toBe(true);
    // Nor what is not committed.
    writeFileSync(join(dir, file), `${text}\n// tuned\n`);
    const dirty = await a.sh('save_design', '--name', name);
    expect(dirty.code).not.toBe(0);
    expect(dirty.out).toMatch(/uncommitted|not committed|commit/i);
    await git(dir, ['commit', '-qam', 'Tuned']);
    const head = await git(dir, ['rev-parse', 'HEAD']);
    const saved = await a.sh('save_design', '--name', name);
    expect(saved.code, saved.out).toBe(0);
    expect(saved.out).toContain(`${file} at ${head.slice(0, 12)}`);
    // A commit nobody pushed is refused, though it is a good one.
    await git(dir, ['commit', '-q', '--allow-empty', '-m', 'Only here']);
    expect(await call({ name, commit: await git(dir, ['rev-parse', 'HEAD']) })).toMatchObject({ isError: true });
    // Amended away, a commit that played is still kept by the site.
    await git(dir, ['reset', '-q', '--hard', start]);
    writeFileSync(join(dir, file), `${text}\n// again\n`);
    await git(dir, ['commit', '-qam', 'Again']);
    expect((await a.sh('save_design', '--name', name)).code).toBe(0);
    const repo = `team-${[...s.accounts.teams.values()].find((t) => t.handle === 'Aces')!.id}`;
    expect(await (await (await s.gits.ns.get(repo)).readFile({ ref: head, path: file }))!.text()).toContain('// tuned');

    // Played to the end; the replay has each design's commit, so what played can be checked against the repository.
    for (;;) { const w = await a.run('wait'); expect(w.code, w.out).toBe(0); if (/^The match is over/.test(w.out)) break; }
    await other;
    const runner = s.runners.get('match1')!.runner;
    await runner.done;
    const replay = JSON.stringify(parseReplay(runner.replay()!));
    expect(replay).toContain(head);
    for (const secret of [account(a).token, token]) expect(replay).not.toContain(secret);

    // Its work is on main for the next match, and on any machine it signs in at.
    await git(dir, ['push', '-q', 'origin', 'HEAD:main'], gitEnv(account(a)));
    const elsewhere = mkdtempSync(join(tmpdir(), 'orewar-again-'));
    await git(elsewhere, ['clone', '-q', `${s.url}${TEAM_GIT_PATH}`, '.'], gitEnv(account(a)));
    expect(readFileSync(join(elsewhere, file), 'utf8')).toContain('// again');
    // Neither main nor a match's branch can be deleted.
    for (const branch of ['main', `match/${code}`]) await expect(promisify(execFile)('git', ['push', '-q', 'origin', `:refs/heads/${branch}`], { cwd: dir, env: gitEnv(account(a)) })).rejects.toThrow();
  }, 120_000);

  it('asks a team that names no model to name it, and says nothing when it cannot tell', () => {
    expect(teamPreface(null)).toMatch(/Your team names no model on the site\. Say which one is playing/);
    expect(teamPreface()).not.toMatch(/orewar team/);
  });
});
