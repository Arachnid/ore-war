import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { gzipSync } from 'fflate';
import { matchBytes, replayDigest, replayNames } from '../src/commentary/digest';

const enc = (s: string) => new TextEncoder().encode(s);
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const header = '{"k":"header","version":7}', tick = '{"k":"tick","t":1}', end = '{"k":"end","tick":1}';
const setup = '{"k":"setup","faction":0,"transcript":[]}', debrief = '{"k":"debrief","faction":1,"transcript":[]}';

describe('replay digest', () => {
  it('is the plain SHA-256 of a replay with no setup or debrief lines, gzipped or not', async () => {
    const text = [header, tick, end].join('\n');
    expect(await replayDigest(enc(text))).toBe(sha(text));
    expect(await replayDigest(gzipSync(enc(text)))).toBe(sha(text));
    expect(await replayNames(enc(text))).toEqual([sha(text)]);
  });

  it('leaves out the setup and debrief lines, so the stored replay has the digest of the match as it ended', async () => {
    const played = [header, tick, end].join('\n'), stored = [header, setup, tick, end, debrief, debrief].join('\n');
    expect(new TextDecoder().decode(matchBytes(enc(stored)))).toBe(played);
    expect(await replayDigest(gzipSync(enc(stored)))).toBe(sha(played));
    // A file made from the whole stored replay (before this rule) still names it.
    expect(await replayNames(gzipSync(enc(stored)))).toEqual([sha(played), sha(stored)]);
  });

  it('keeps a trailing newline and lines that only mention setup', async () => {
    const text = `${header}\n{"k":"tick","note":"{\\"k\\":\\"setup\\"}"}\n`;
    expect(new TextDecoder().decode(matchBytes(enc(text)))).toBe(text);
    expect(new TextDecoder().decode(matchBytes(enc(`${header}\n${debrief}\n`)))).toBe(`${header}\n`);
  });
});
