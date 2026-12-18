// The packaged kit (scripts/build-kit.ts): one file, run with Node as a team would after `npm install -g orewar`,
// working offline (rules, examples, compiling a design) and with a site (signing in), which checks its version.
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { outdated } from '../cloud/src/kit-version';
import { AGENT_VERSION } from '../src/harness/releases';
import { KIT_HEADER, KIT_UPDATE } from '../src/server/api';
import { buildKit, kitVersion } from '../scripts/build-kit';
import { site } from './team-site';

const run = promisify(execFile);
const closers: (() => void)[] = [];
afterEach(() => { for (const c of closers.splice(0)) c(); });
let dir = '';
// Built inside the repository, so that its one dependency (the compiler) is found as an installed package would be.
beforeAll(async () => { dir = (await buildKit(join(__dirname, '..', 'out', `kit-test-${process.pid}`))).dir; }, 120_000);
afterAll(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });

const orewar = (args: string[], env: Record<string, string> = {}, cwd = mkdtempSync(join(tmpdir(), 'kit-'))) =>
  run(process.execPath, [join(dir, 'orewar.mjs'), ...args], { cwd, env: { PATH: process.env.PATH ?? '', HOME: cwd, ...env }, timeout: 60_000 }).then(
    (r) => ({ code: 0, out: r.stdout, err: r.stderr }), (e: { code?: number; stdout?: string; stderr?: string }) => ({ code: e.code ?? 1, out: e.stdout ?? '', err: e.stderr ?? '' }));

describe('the packaged kit', () => {
  it('is one file and a package.json that names its one dependency, the compiler the game uses', () => {
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { name: string; version: string; bin: Record<string, string>; dependencies: Record<string, string>; engines: { node: string } };
    const asc = (JSON.parse(readFileSync(join(__dirname, '../node_modules/assemblyscript/package.json'), 'utf8')) as { version: string }).version;
    expect(pkg).toMatchObject({ name: 'orewar', version: kitVersion(), bin: { orewar: 'orewar.mjs' }, dependencies: { assemblyscript: asc }, engines: { node: '>=22' } });
    expect(readFileSync(join(dir, 'orewar.mjs'), 'utf8').startsWith('#!/usr/bin/env node\n')).toBe(true);
    expect(readFileSync(join(dir, 'Dockerfile'), 'utf8')).toContain('ENTRYPOINT ["orewar"]');
  });

  it('works offline: its release, the rules, the examples, and a design compiled as the game compiles it', async () => {
    expect((await orewar(['version'])).out).toBe(`orewar kit, built at release ${AGENT_VERSION} of the game. \`${KIT_UPDATE}\` updates it.\n`);
    expect((await orewar(['rules'])).out).toMatch(/^You are playing Ore Wars/);
    const cwd = mkdtempSync(join(tmpdir(), 'kit-'));
    const miner = await orewar(['examples', 'miner'], {}, cwd);
    writeFileSync(join(cwd, 'miner.ts'), miner.out);
    const checked = await orewar(['check', 'miner.ts'], {}, cwd);
    expect(checked.out, checked.err).toMatch(/miner\.ts \(program\): compiles, \d+ bytes/);
    expect((await orewar(['help'])).out).toContain('Team commands (playing from your own machine):');
  }, 120_000);

  it('signs in with a site, saying its release on every call', async () => {
    const s = await site(closers);
    const cwd = mkdtempSync(join(tmpdir(), 'kit-'));
    const signed = await orewar(['login', '--handle', 'Packaged'], { OREWAR_SITE: s.url, OREWAR_CONFIG: join(cwd, 'team.json') }, cwd);
    expect(signed.out, signed.err).toMatch(/^Signed in as Packaged/);
    expect(signed.err).toMatch(/enter the code DEVC-\d{4}/);
  }, 60_000);
});

describe('the version check', () => {
  const ask = (version?: string) => new Request('http://site/api/team', { headers: version === undefined ? {} : { [KIT_HEADER]: version } });
  it('lets through a kit at the game\'s release, and a request from no kit', () => {
    expect(outdated(ask(String(AGENT_VERSION)))).toBeNull();
    expect(outdated(ask())).toBeNull();
  });
  it('refuses an older kit with what changed since it was built and the line that updates it', async () => {
    const r = outdated(ask(String(AGENT_VERSION - 1)), AGENT_VERSION)!;
    expect(r.status).toBe(426);
    const body = await r.json() as { error: string; text: string };
    expect(body.text).toBe(body.error);
    expect(body.text).toMatch(new RegExp(`^Your orewar kit is out of date: it was built at release ${AGENT_VERSION - 1}, and the game is at release ${AGENT_VERSION}\\. Update it with:\\n {2}npm install -g orewar@latest\\n`));
    expect(body.text).toContain(`## Version ${AGENT_VERSION} (`);
    expect(await (outdated(ask('nonsense'))!).json()).toMatchObject({ text: expect.stringContaining('built at release (unknown)') });
  });
  it('is answered to the kit, which says so and stops', async () => {
    const s = await site(closers);
    const r = await fetch(`${s.url}/api/team`, { headers: { [KIT_HEADER]: '1' } });
    expect(r.status).toBe(426);
  });
});
