// A match's opening, for its overview still (poster.ts overviewCut): the replay so far, and when it has no tick yet
// (the agents are still writing their programs) the first tick made here from its header. The simulator puts the
// bases on their sites just as the match will, so the still shows the map as the match opens, before it opens.
import { checkHeader, parseReplayLines } from '../replay/reader';
import { packLines } from '../replay/writer';
import type { HeaderLine, ReplayLine } from '../replay/format';
import { loadMap } from '../sim/map';
import { Match } from '../sim/sim';

/** `bytes` (a replay so far, packed or not) with its opening tick added, packed; null when it has a tick already.
 *  Throws when it has no header. */
export function openingReplay(bytes: Uint8Array): Uint8Array | null {
  const lines = parseReplayLines(bytes);
  if (lines.some((l) => l.k === 'tick')) return null;
  const header = lines.find((l): l is HeaderLine => l.k === 'header');
  if (!header) throw new Error('the replay has no header yet');
  checkHeader(header);
  const match = new Match({
    map: loadMap(header.map, header.factions.length), seed: header.seed, rules: header.rules, parts: header.parts,
    factions: header.factions.map((f) => ({ name: f.name, site: f.site })),
  });
  return packLines([...lines, { k: 'tick', ...match.tick() } as ReplayLine]);
}
