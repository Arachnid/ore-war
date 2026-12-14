// Run once when a dev box starts: makes sure the working copy holds a setup the game can read. A player's first
// box finds an empty repository and writes the starter setup into it (committed and pushed, so the game can read it
// back from the repository); every later box finds the player's own work and leaves it alone.
//   tsx src/devbox/init.ts <working copy>
import { execFileSync } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { MANIFEST, starterSetup } from '../harness/repo';
import { writeRepo } from '../harness/repo-git';

/** True when it wrote the starter setup. */
export function initWorkingCopy(dir: string, push = true): boolean {
  if (existsSync(join(dir, MANIFEST))) return false;
  writeRepo(dir, starterSetup(randomInt(0x100000000)), 'Starter setup: the example designs, with a signing key of its own');
  if (push) execFileSync('git', ['-C', dir, 'push', '-q', 'origin', 'HEAD:main'], { stdio: 'inherit' });
  return true;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const wrote = initWorkingCopy(process.argv[2] ?? '/work', process.argv[3] !== '--no-push');
  console.log(wrote ? 'wrote the starter setup' : 'the repository already holds a setup');
}
