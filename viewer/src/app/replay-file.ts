// A finished match's replay, fetched and read once for everything on its page that needs it (box score, agents).
import { parseReplay } from '../../../src/replay/reader';
import type { Replay } from '../../../src/replay/format';

const loaded = new Map<string, Promise<Replay>>();

/** The replay at `url`, read; the same promise for every caller. Rejects if it cannot be had or read. */
export function loadReplay(url: string, doFetch: typeof fetch = fetch): Promise<Replay> {
  let p = loaded.get(url);
  if (!p) {
    p = (async () => {
      const res = await doFetch(url);
      if (!res.ok) throw new Error(`replay: ${res.status}`);
      return parseReplay(new Uint8Array(await res.arrayBuffer()));
    })();
    p.catch(() => loaded.delete(url));
    loaded.set(url, p);
  }
  return p;
}
