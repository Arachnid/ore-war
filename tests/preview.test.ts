// Stills of a cut from the built viewer: a shot at its start, middle and end, as the recording would show it.
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PNG } from 'pngjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { main } from '../src/cli';
import { replayDigest } from '../src/commentary/digest';
import { Previewer, momentMs } from '../src/commentary/preview';
import { shotStarts, type ShotsFile } from '../src/commentary/shots';
import { viewerDist } from './viewer-build';

let bytes: Uint8Array, cut: ShotsFile, p: Previewer;
beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'preview-test-'));
  expect(await main(['run', join(__dirname, '..', 'examples/scripted.json'), '--out', dir, '--ticks', '300'], () => {})).toBe(0);
  bytes = new Uint8Array(readFileSync(join(dir, 'match-1.replay.gz')));
  cut = { version: 1, replay: await replayDigest(bytes), author: 'hand', title: 'Stills', shots: [
    { from: 0, to: 99, speed: 50, camera: { fit: 'map' }, narration: 'The whole map.' },
    { from: 200, to: 200, speed: 0, holdMs: 3000, camera: { x: 5, y: 5, zoom: 4 }, narration: 'Close.', hud: false },
  ] };
  p = await Previewer.open(bytes, { dist: viewerDist(), width: 640, height: 360 });
}, 120_000);
afterAll(async () => { await p?.close(); });

describe('stills of a cut', () => {
  it('knows where a moment of a shot is', () => {
    const [a, b] = shotStarts(cut);
    expect(momentMs(cut, 0, 'start')).toBe(a + 400);
    expect(momentMs(cut, 0, 'middle')).toBe(a + 1000);
    expect(momentMs(cut, 0, 'end')).toBe(a + 1800);
    expect(momentMs(cut, 1, 'end')).toBe(b + 2800);
  });

  it('takes a picture of a shot as the recording shows it, and a different one for a different shot', async () => {
    const one = PNG.sync.read(Buffer.from(await p.still(cut, 0, 'middle')));
    expect([one.width, one.height]).toEqual([640, 360]);
    const two = await p.still(cut, 1, 'start');
    expect(Buffer.from(two).equals(Buffer.from(await p.still(cut, 0, 'middle')))).toBe(false);
    // A changed cut is loaded afresh; a cut the viewer refuses says why.
    const moved = { ...cut, shots: [{ ...cut.shots[0], camera: { x: 2, y: 2, zoom: 6 } }, cut.shots[1]] };
    expect(Buffer.from(await p.still(moved, 0, 'middle')).equals(Buffer.from(await p.still(cut, 0, 'middle')))).toBe(false);
    await expect(p.still({ ...cut, replay: 'ab'.repeat(32) }, 0, 'start')).rejects.toThrow(/the viewer would not play the cut/);
  }, 120_000);
});
