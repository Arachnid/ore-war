// Repositories on this machine, through the git command: reading a commit, and writing a setup in and committing it.
import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { PrepFile } from './library';
import { RepoError, repoFiles, type RepoSnapshot } from './repo';

/** A commit of a git repository on this machine. `ref` is anything git names a commit by. */
export function gitSnapshot(dir: string, ref = 'HEAD'): RepoSnapshot {
  const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 << 20 });
  let commit: string;
  try { commit = git('rev-parse', '--verify', '--quiet', `${ref}^{commit}`).trim(); } catch { throw new RepoError(`no commit "${ref}" in the git repository at ${dir}`); }
  return {
    commit,
    read: async (path) => {
      try { return git('show', `${commit}:${path}`); } catch { return null; }
    },
  };
}

/** Write a setup's files into `dir` and commit them, making the repository if there is none. Answers the commit. */
export function writeRepo(dir: string, file: PrepFile, message = 'Ore Wars setup'): string {
  for (const [path, body] of repoFiles(file)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), body);
  }
  const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  // A directory inside some other repository gets one of its own: never commit into the repository around it.
  let top = '';
  try { top = realpathSync(git('rev-parse', '--show-toplevel').trim()); } catch { /* not in a repository */ }
  if (top !== realpathSync(dir)) git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('-c', 'user.name=Ore Wars', '-c', 'user.email=ore-war@localhost', 'commit', '-q', '--allow-empty', '-m', message);
  return git('rev-parse', 'HEAD').trim();
}
