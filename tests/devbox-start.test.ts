// The dev box's start script (cloud/devbox/start.sh), run here with a local repository, a local store for its disk
// and a stand-in for OpenCode: a player's first box, then a later box on a fresh machine that gets the disk back.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const root = mkdtempSync(join(tmpdir(), 'devbox-start-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

async function until(ok: () => boolean, what: string, ms = 30_000): Promise<void> {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

describe('a dev box starting', () => {
  it('starts a new player on main, each match on its own branch, and keeps its disk from match to match', async () => {
    const remote = join(root, 'remote.git'), home = join(root, 'home'), work = join(root, 'work'), src = join(root, 'game');
    git('init', '-q', '--bare', '-b', 'main', remote);
    mkdirSync(src);
    symlinkSync(join(__dirname, '../src'), join(src, 'src'));
    writeFileSync(join(src, 'AGENTS.md'), '# rules for agents\n');
    let disk: Buffer | null = null;
    const store = http.createServer((req, res) => {
      const parts: Buffer[] = [];
      req.on('data', (c) => parts.push(c));
      req.on('end', () => {
        if (req.method === 'PUT') { disk = Buffer.concat(parts); res.writeHead(201).end(); return; }
        if (disk) res.writeHead(200).end(disk); else res.writeHead(404).end();
      });
    });
    await new Promise<void>((ok) => store.listen(0, '127.0.0.1', ok));
    const storeUrl = `http://127.0.0.1:${(store.address() as AddressInfo).port}/home.tgz`;

    const boot = (branch: string): { box: ChildProcess; out: () => string; exited: Promise<number | null> } => {
      mkdirSync(home, { recursive: true });
      let out = '';
      const box = spawn('sh', [join(__dirname, '../cloud/devbox/start.sh')], {
        env: { PATH: `${join(__dirname, '../node_modules/.bin')}:${process.env.PATH}`, HOME: home, OREWAR_BRANCH: branch, OREWAR_REPO_URL: remote, OREWAR_STORE_URL: storeUrl, OREWAR_WORK: work, OREWAR_SRC: src, OREWAR_SERVE: 'sleep 60', GIT_CONFIG_NOSYSTEM: '1', OREWAR_MODEL: 'google/gemini-3.5-flash', OREWAR_OPENCODE_CONFIG: join(root, 'opencode.json') },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      box.stdout!.on('data', (c) => (out += c));
      box.stderr!.on('data', (c) => (out += c));
      return { box, out: () => out, exited: new Promise((ok) => box.on('exit', ok)) };
    };
    const ready = async (b: ReturnType<typeof boot>, branch: string) => {
      // Ready once it says so: a stop signal before then (before its trap is set) would kill it without saving.
      await until(() => b.out().includes('box ready') || b.box.exitCode !== null, `the box (${b.out()})`);
      expect(b.box.exitCode, b.out()).toBeNull();
      await until(() => { try { return !!git('-C', remote, 'rev-parse', '-q', '--verify', `refs/heads/${branch}`); } catch { return false; } }, branch);
    };

    try {
      // A new player: the starter setup is pushed to main, and the match works on its own branch made from it.
      const first = boot('match/1');
      await ready(first, 'match/1');
      expect(git('-C', remote, 'show', 'main:orewar.json')).toContain('"designs"');
      expect(git('-C', work, 'branch', '--show-current')).toBe('match/1');
      expect(git('-C', work, 'status', '--porcelain')).toBe(''); // AGENTS.md is the game's, not the player's
      // The starter comes with the default git hooks, turned on, and the box's own state (.orewar/) is kept out of git.
      expect(git('-C', remote, 'show', 'main:hooks/pre-commit')).toContain('orewar hook pre-commit');
      expect(git('-C', work, 'config', 'core.hooksPath')).toBe('hooks');
      expect(readFileSync(join(work, '.git/info/exclude'), 'utf8')).toContain('.orewar/');
      expect(readFileSync(join(work, 'orewar.d.ts'), 'utf8')).toContain('declare function scan(): i32;'); // the API, documented, outside git
      expect(readFileSync(join(work, 'orewar-test.d.ts'), 'utf8')).toContain('declare function world(w: i32, h: i32): void;');
      // OpenCode is given the player's own model, served at ai.internal.
      const cfg = JSON.parse(readFileSync(join(root, 'opencode.json'), 'utf8'));
      expect(cfg.model).toBe('orewar/google/gemini-3.5-flash');
      expect(cfg.provider.orewar.options.baseURL).toBe('http://ai.internal/v1');
      expect(Object.keys(cfg.provider.orewar.models)).toEqual(['google/gemini-3.5-flash']);
      // Compacted no sooner than the model's own window makes it (src/harness/catalogue-context.json), keeping room
      // for one reply; and after a compaction it is not told to stop and ask (the plugin).
      expect(cfg.provider.orewar.models['google/gemini-3.5-flash'].limit).toEqual({ context: 1_048_576, output: 32000 });
      expect(cfg.compaction).toEqual({ auto: true, prune: false });
      expect(cfg.plugin).toEqual([`file://${src}/src/devbox/opencode-plugin.ts`]);
      expect(cfg.permission).toMatchObject({ question: 'deny', webfetch: 'deny', bash: 'allow', edit: 'allow', doom_loop: 'deny', external_directory: 'allow', read: 'allow' });
      expect(cfg.tools).toEqual({ task: false, skill: false });
      // Our own agent prompt in place of OpenCode's coding-assistant one, no title call, and the box's AGENTS.md read
      // by its full path (project files are off in the image).
      expect(cfg.agent.build.prompt).toBe(readFileSync(join(__dirname, '../src/devbox/opencode-prompt.md'), 'utf8').trim());
      expect(cfg.agent.title).toEqual({ disable: true });
      expect(cfg.instructions).toEqual([join(work, 'AGENTS.md')]);
      // The agent leaves things lying about, in its repository and in its home.
      writeFileSync(join(work, 'idea.ts'), 'unfinished\n');
      writeFileSync(join(home, 'scratch.txt'), 'kept\n');
      first.box.kill('SIGTERM');
      expect(await first.exited).toBe(0);
      expect(first.out()).toContain('saved the disk');
      expect(disk).not.toBeNull();

      // The next match, on a fresh machine: the disk comes back, the work left lying about is committed on the
      // branch it was on, and this match starts on a new branch from main.
      rmSync(work, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
      const second = boot('match/2');
      await ready(second, 'match/2');
      expect(second.out()).toContain('put back the disk');
      expect(readFileSync(join(home, 'scratch.txt'), 'utf8')).toBe('kept\n');
      expect(git('-C', remote, 'show', 'match/1:idea.ts')).toBe('unfinished');
      expect(git('-C', work, 'branch', '--show-current')).toBe('match/2');
      expect(existsSync(join(work, 'idea.ts'))).toBe(false);
      expect(git('-C', work, 'rev-parse', 'HEAD')).toBe(git('-C', remote, 'rev-parse', 'main'));

      // Stopped in the middle of match 2 (a deploy) with work pushed and work not, then started again for the same
      // match on a fresh machine: it carries on from the match's branch, losing neither.
      writeFileSync(join(work, 'pushed.ts'), 'pushed\n');
      git('-C', work, 'add', 'pushed.ts');
      git('-C', work, '-c', 'user.name=test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'pushed');
      git('-C', work, 'push', '-q', 'origin', 'match/2');
      writeFileSync(join(work, 'later.ts'), 'not pushed\n');
      second.box.kill('SIGTERM');
      expect(await second.exited).toBe(0);
      rmSync(work, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
      const again = boot('match/2');
      await ready(again, 'match/2');
      expect(git('-C', work, 'branch', '--show-current')).toBe('match/2');
      expect(readFileSync(join(work, 'pushed.ts'), 'utf8')).toBe('pushed\n');
      expect(readFileSync(join(work, 'later.ts'), 'utf8')).toBe('not pushed\n');
      expect(git('-C', remote, 'show', 'match/2:later.ts')).toBe('not pushed');
      again.box.kill('SIGTERM');
      expect(await again.exited).toBe(0);
    } finally {
      store.close();
    }
  }, 90_000);

  it('gives OpenCode each model\'s own window, else 200,000, and keeps a small window mostly for the conversation', () => {
    // The script's config writer alone: the lines between `node -e '` and its closing quote.
    const sh = readFileSync(join(__dirname, '../cloud/devbox/start.sh'), 'utf8');
    const from = sh.indexOf("node -e '") + "node -e '".length, script = sh.slice(from, sh.indexOf("'\n", from));
    const limit = (model: string) => {
      const out = join(root, `cfg-${model.replace(/\W/g, '_')}.json`);
      execFileSync('node', ['-e', script], { env: { ...process.env, MODEL: model, AI_URL: 'http://ai.internal/v1', GAME_SRC: join(__dirname, '..'), OPENCODE_CONFIG: out } });
      return JSON.parse(readFileSync(out, 'utf8')).provider.orewar.models[model].limit;
    };
    expect(limit('openai/gpt-5')).toEqual({ context: 128_000, output: 32_000 });
    expect(limit('typesafe/jev')).toEqual({ context: 32_000, output: 8_000 });
    expect(limit('custom-mine/some-model')).toEqual({ context: 200_000, output: 32_000 });
  });
});
