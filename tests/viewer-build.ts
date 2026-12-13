import { cpSync } from 'node:fs';

/** The viewer build made once for this test run (tests/global-setup.ts). Read only: copy it to change it. */
export function viewerDist(): string {
  const dist = process.env.ORE_WAR_VIEWER_DIST;
  if (!dist) throw new Error('no viewer build: run the tests through vitest, whose global set-up makes one');
  return dist;
}
/** A copy of the build in `into`, for a test that serves its own files beside it. */
export function copyViewerDist(into: string): string { cpSync(viewerDist(), into, { recursive: true }); return into; }
