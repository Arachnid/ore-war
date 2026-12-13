// The viewer is built once for the whole run, into a folder of its own. Every browser test serves that build
// (or a copy of it). Each test file used to build for itself: several builds at once starved slow machines, and
// Vite refuses a second build from the same root while one is running.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export default function setup(): () => void {
  const dir = mkdtempSync(join(tmpdir(), 'ore-war-viewer-')), dist = join(dir, 'dist');
  execFileSync('npx', ['vite', 'build', 'viewer', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: join(__dirname, '..'), stdio: 'inherit' });
  process.env.ORE_WAR_VIEWER_DIST = dist;
  return () => rmSync(dir, { recursive: true, force: true });
}
