// Makes the New match page's random maps off the page's thread: a four-site map can take seconds to make, and the
// page lays out a few of them at once. Each message is a pick (random-map.ts); each answer is its map, or why not.
import { makeRandomMap, type RandomPick } from './random-map';

export interface MapAsk { n: number; pick: RandomPick }
export interface MapAnswer { n: number; map: ReturnType<typeof makeRandomMap> }

self.onmessage = (e: MessageEvent<MapAsk>) => {
  const { n, pick } = e.data;
  (self as unknown as Worker).postMessage({ n, map: makeRandomMap(pick) } satisfies MapAnswer);
};
