// Before a deploy: waits while a model match is running on the site. A deploy rolls the Container images out, which
// stops every running dev box; a box stopped half way through a match loses its wake-ups, and a match whose side
// loses a quarter of them is void (match x7r27b5y4t9iwedi, 2026-12-14: GLM's box stopped at a deploy and 9 of its 16
// wake-ups failed). Scripted matches (the deploy's own smoke test) are not waited for: they have no box.
//   npx tsx scripts/wait-for-matches.ts https://orewars.ai [max minutes, default 330]
// Exits 0 once no model match is running, 1 if one still is when the time is up (the next deploy tries again).
// Only public matches are listed by the site, so a private model match is not seen.
import type { MatchInfo } from '../src/server/api';

export interface WaitOptions { fetch?: typeof fetch; sleep?: (ms: number) => Promise<void>; log?: (line: string) => void; pollMs?: number; now?: () => number }

/** The running matches with a model side, from the site's list (every public match, tests included). The list's first
 *  page carries what is on now under `running`; `matches` holds only finished ones. */
export async function runningModelMatches(site: string, f: typeof fetch = fetch): Promise<string[]> {
  const res = await f(`${site.replace(/\/$/, '')}/api/matches?tests`);
  if (!res.ok) throw new Error(`${site}/api/matches answered ${res.status}`);
  const { matches = [], running = [] } = (await res.json()) as { matches?: MatchInfo[]; running?: MatchInfo[] };
  return [...running, ...matches].filter((m) => m.status === 'running' && m.factions.some((x) => x.adapter !== 'scripted')).map((m) => m.id);
}

export async function waitForMatches(site: string, maxMs: number, o: WaitOptions = {}): Promise<boolean> {
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((ok) => setTimeout(ok, ms)));
  const log = o.log ?? console.log, now = o.now ?? Date.now, until = now() + maxMs;
  for (;;) {
    let running: string[];
    try { running = await runningModelMatches(site, o.fetch); }
    catch (e) { log(`could not list matches (${(e as Error).message}); deploying anyway`); return true; }
    if (!running.length) return true;
    if (now() >= until) { log(`still running: ${running.join(', ')}; giving up`); return false; }
    log(`waiting for ${running.join(', ')} to finish`);
    await sleep(o.pollMs ?? 60_000);
  }
}

if (process.argv[1]?.endsWith('wait-for-matches.ts')) {
  const [site, minutes] = process.argv.slice(2);
  if (!site) { console.error('usage: wait-for-matches.ts <site> [max minutes]'); process.exit(2); }
  waitForMatches(site, Number(minutes ?? 330) * 60_000).then((ok) => process.exit(ok ? 0 : 1));
}
