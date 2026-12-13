// A smoke test for a deployed site: the pages answer, and a scripted match (no model, no cost) is created, plays
// to its end and leaves a replay. The deploy workflow (.github/workflows/deploy.yml) runs it after every deploy;
// anyone can run it by hand:
//   npx tsx scripts/smoke-hosted.ts https://ore-war.arachnid-857.workers.dev
// Exits 1 with the reason when anything is wrong. The match is private (`public: false`), so it stays out of the
// gallery, and scripted, so it is never rated.
import type { CreateMatchBody, CreateMatchResponse, MatchInfo } from '../src/server/api';

export interface SmokeOptions {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  log?: (line: string) => void;
  /** How long the match may take, from creation to `done`. */
  matchTimeoutMs?: number;
  /** How often the match is looked at. */
  pollMs?: number;
  /** How many times a create answered 429, 502 or 503 is tried again (after a deploy the runner may still be rolling out). */
  createRetries?: number;
}

export interface SmokeResult { id: string; ticks: number; seconds: number }

export const SMOKE_MATCH: CreateMatchBody = {
  map: 'faultline',
  seed: 1,
  rules: { tickCap: 3000 },
  factions: [{ name: 'red', adapter: 'scripted' }, { name: 'blue', adapter: 'scripted' }],
  public: false,
};

const GZIP_MAGIC = [0x1f, 0x8b];

export async function smoke(site: string, opts: SmokeOptions = {}): Promise<SmokeResult> {
  const f = opts.fetch ?? fetch;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const log = opts.log ?? ((line: string) => console.log(line));
  const matchTimeoutMs = opts.matchTimeoutMs ?? 10 * 60_000;
  const pollMs = opts.pollMs ?? 5_000;
  const createRetries = opts.createRetries ?? 4;
  const base = site.replace(/\/+$/, '');

  for (const page of ['/', '/matches', '/new']) {
    const r = await f(base + page);
    if (r.status !== 200) throw new Error(`GET ${page} answered ${r.status}`);
    log(`GET ${page}: 200`);
  }

  let made: CreateMatchResponse | undefined;
  for (let attempt = 0; !made; attempt++) {
    const r = await f(`${base}/api/matches`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(SMOKE_MATCH),
    });
    if (r.status === 201) { made = await r.json() as CreateMatchResponse; break; }
    const why = `POST /api/matches answered ${r.status}: ${(await r.text()).slice(0, 300)}`;
    if (![429, 502, 503].includes(r.status) || attempt >= createRetries) throw new Error(why);
    const wait = Math.min(Number(r.headers.get('retry-after')) || 30, 300) * 1000;
    log(`${why}; trying again in ${wait / 1000} s`);
    await sleep(wait);
  }
  log(`created ${made.id} (${base}${made.watchUrl})`);

  const started = Date.now();
  let info: MatchInfo;
  let waited = 0;
  for (;;) {
    const r = await f(`${base}/api/matches/${made.id}`);
    if (r.status !== 200) throw new Error(`GET /api/matches/${made.id} answered ${r.status}`);
    info = await r.json() as MatchInfo;
    if (info.status === 'done') break;
    if (info.status === 'failed') throw new Error(`match ${made.id} failed: ${info.error ?? 'no reason given'}`);
    if (waited >= matchTimeoutMs) throw new Error(`match ${made.id} still ${info.status} at tick ${info.ticks} after ${waited / 1000} s`);
    await sleep(pollMs);
    waited += pollMs;
  }
  if (!(info.ticks > 0)) throw new Error(`match ${made.id} ended at tick ${info.ticks}`);
  if (!info.replayUrl) throw new Error(`match ${made.id} has no replay`);

  const replay = await f(new URL(info.replayUrl, base + '/').toString());
  if (replay.status !== 200) throw new Error(`the replay answered ${replay.status}`);
  const bytes = new Uint8Array(await replay.arrayBuffer());
  if (bytes.length < 2 || bytes[0] !== GZIP_MAGIC[0] || bytes[1] !== GZIP_MAGIC[1]) throw new Error('the replay is not gzip');

  const seconds = Math.round((Date.now() - started) / 1000);
  log(`match ${made.id} done: ${info.ticks} ticks, replay ${bytes.length} bytes`);
  return { id: made.id, ticks: info.ticks, seconds };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const site = process.argv[2] ?? process.env.ORE_WAR_SITE;
  if (!site) { console.error('usage: tsx scripts/smoke-hosted.ts <site address>'); process.exit(2); }
  smoke(site).then(
    () => console.log('smoke test passed'),
    (e: unknown) => { console.error(`smoke test FAILED: ${e instanceof Error ? e.message : String(e)}`); process.exit(1); },
  );
}
