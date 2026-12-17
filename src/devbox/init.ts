// Run when a dev box starts: makes sure the working copy holds a setup the game can read. A player's first
// box finds an empty repository and writes the starter setup into it (committed and pushed, so the game can read it
// back from the repository), with the default git hooks (src/devbox/hooks.ts); every later box finds the player's own
// work and leaves it alone.
//   tsx src/devbox/init.ts <working copy> [--no-push]
// Then, on every box, once the match's branch is checked out: the default hooks for a repository that never had them.
//   tsx src/devbox/init.ts <working copy> --hooks [--cloned]
import { execFileSync } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { MANIFEST, starterSetup } from '../harness/repo';
import { writeRepo } from '../harness/repo-git';
import { ensureHooks, writeHooks } from './hooks';

/** True when it wrote the starter setup. */
export function initWorkingCopy(dir: string, push = true): boolean {
  if (existsSync(join(dir, MANIFEST))) return false;
  writeHooks(dir);
  writeRepo(dir, starterSetup(randomInt(0x100000000)), 'Starter setup: the example designs, with a signing key of its own, and default git hooks');
  if (push) execFileSync('git', ['-C', dir, 'push', '-q', 'origin', 'HEAD:main'], { stdio: 'inherit' });
  // Set once the starter is pushed: its designs were never tested, and the pre-push hook would refuse them on main.
  execFileSync('git', ['-C', dir, 'config', 'core.hooksPath', 'hooks']);
  return true;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const dir = process.argv[2] ?? '/work', flags = process.argv.slice(3);
  if (flags.includes('--hooks')) console.log(ensureHooks(dir, flags.includes('--cloned')));
  else {
    const wrote = initWorkingCopy(dir, !flags.includes('--no-push'));
    console.log(wrote ? 'wrote the starter setup' : 'the repository already holds a setup');
  }
}
