// The render service: makes the shareable video of a hosted match's cut, one at a time, in its own Container
// (cloud/src/renderer.ts, image Dockerfile.render: Chromium, ffmpeg and a viewer build). It is told which match;
// it fetches the replay, the cut, the notes and the voiced lines' clips from the site (through the Worker, at
// ORE_WAR_SITE, so the Container needs no internet), records the cut frame by frame with `render` and keeps the
// MP4 until the site takes it.
//
//   POST /render {match, width?, height?, fps?}   202; 409 while one is being made
//   GET  /health                                  {state, ms, total, error?}: idle | rendering | done | failed
//   GET  /video                                   the MP4, once done
//   POST /poster {match, view?}                   200 image/jpeg: the match's poster (poster.ts), made there and then;
//                                                 view 'overview': the whole map at the first tick instead,
//                                                 also while the match is being played (from the replay so far:
//                                                 before its first tick, the opening made from its header);
//                                                 view 'card': the poster with the result over it (share-card.ts);
//                                                 409 while a video is being made
//
// Nothing here runs model-written text: the cut is checked as `arena render` checks it, and clip names must be
// plain file names before they are fetched or written.
import { createReadStream, mkdirSync, mkdtempSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { replayDigest } from '../commentary/digest';
import { openingReplay } from '../commentary/overview';
import { OVERVIEW, overviewCut, POSTER, posterCut, type StillView } from '../commentary/poster';
import { Previewer } from '../commentary/preview';
import { render, type RenderOptions, type RenderResult } from '../commentary/render';
import { parseReplay } from '../replay/reader';
import type { ShotsFile } from '../commentary/shots';
import type { MatchInfo } from './api';
import { cardData, drawCard, type CardFacts } from '../commentary/share-card';
import type { CardData } from '../../viewer/src/app/card';
import type { Fleet } from '../harness/repo';
import type { RatingsPage } from './ratings';
import { fleetPath, replayPath } from './api';

export interface RenderJob { state: 'idle' | 'rendering' | 'done' | 'failed'; match?: string; ms: number; total: number; error?: string; video?: string; bytes?: number }
export interface RenderServiceOptions {
  /** The site, as the Container reaches it. */
  site: string;
  /** The viewer build to record with. */
  dist?: string;
  log?: (line: string) => void;
  fetcher?: typeof fetch;
  /** For tests: what records (default `render`). */
  record?: (o: RenderOptions, log: (line: string) => void) => Promise<RenderResult>;
  /** For tests: what takes a still of a one-shot cut of a replay (default the viewer in Chromium, preview.ts). */
  still?: (replay: Uint8Array, file: ShotsFile, size: { width: number; height: number }) => Promise<Uint8Array>;
  /** For tests: what draws a share card (default the viewer build's card page in Chromium, share-card.ts). */
  card?: (poster: Uint8Array, data: CardData) => Promise<Uint8Array>;
}

export async function makeCard(site: string, id: string, poster: Uint8Array, draw: (poster: Uint8Array, data: CardData) => Promise<Uint8Array>, get: typeof fetch = fetch): Promise<Uint8Array> {
  const info = await (await okFrom(get, `${site}/api/matches/${id}`)).json() as MatchInfo;
  // The rest is a nicety: without labels a model is named by its tidied id; without a fleet its side has no robot.
  const quiet = async <T>(path: string): Promise<T | null> => { try { return await (await okFrom(get, `${site}${path}`)).json() as T; } catch { return null; } };
  const models = [...new Set(info.factions.map((f) => f.model).filter((m): m is string => !!m && m !== 'scripted'))];
  const [players, ratings, fleets] = await Promise.all([
    quiet<{ players: { model: string; label: string }[] }>('/api/players'),
    quiet<Partial<RatingsPage>>('/api/ratings'),
    Promise.all(models.map(async (m) => [m, await quiet<Fleet>(fleetPath(m))] as const)),
  ]);
  const facts: CardFacts = {
    labels: new Map((players?.players ?? []).map((p) => [p.model, p.label])),
    fleets: new Map(fleets),
    ratings: ratings && Array.isArray(ratings.models) ? { models: ratings.models, unranked: Array.isArray(ratings.unranked) ? ratings.unranked : [] } : null,
  };
  return draw(poster, cardData(info, facts));
}

/** A JPEG of a cut's first shot, as the viewer draws it. */
async function viewerStill(dist: string | undefined, replay: Uint8Array, file: ShotsFile, size: { width: number; height: number }): Promise<Uint8Array> {
  const p = await Previewer.open(replay, { dist, ...size });
  try { return await p.still(file, 0, 'middle', 'jpeg'); } finally { await p.close(); }
}

/** A match's poster: the replay fetched from the site, its liveliest moment framed (poster.ts) and drawn; or, with
 *  view 'overview', the whole map as the match opens. */
export async function makePoster(site: string, id: string, still: NonNullable<RenderServiceOptions['still']>, get: typeof fetch = fetch, view: StillView = 'poster'): Promise<Uint8Array> {
  if (view === 'overview') {
    // The replay as far as it goes: a live match's comes from its runner (the site asks it), and may be no more than
    // a header while the agents write their programs.
    const res = await get(`${site}${replayPath(id)}`);
    if (!res.ok) throw new Refused(409, `this match has no replay yet (the site answered ${res.status})`);
    const stored = new Uint8Array(await res.arrayBuffer());
    let opening: Uint8Array | null;
    try { opening = openingReplay(stored[0] === 0x1f && stored[1] === 0x8b ? new Uint8Array(gunzipSync(stored)) : stored); } catch (e) { throw new Refused(409, (e as Error).message); }
    // The file as the site serves it, when it has a tick to show already.
    const shown = opening ?? stored;
    const raw = shown[0] === 0x1f && shown[1] === 0x8b ? new Uint8Array(gunzipSync(shown)) : shown;
    return still(shown, overviewCut(parseReplay(raw), await replayDigest(raw)), OVERVIEW);
  }
  const info = await (await okFrom(get, `${site}/api/matches/${id}`)).json() as MatchInfo;
  if (!info.replayUrl) throw new Refused(409, 'this match has no replay');
  const stored = new Uint8Array(await (await okFrom(get, `${site}${info.replayUrl}`)).arrayBuffer());
  const raw = stored[0] === 0x1f && stored[1] === 0x8b ? new Uint8Array(gunzipSync(stored)) : stored;
  const replay = parseReplay(raw), digest = await replayDigest(raw);
  return still(stored, posterCut(replay, digest), POSTER);
}
async function okFrom(get: typeof fetch, url: string): Promise<Response> {
  const res = await get(url);
  if (!res.ok) throw new Error(`${new URL(url).pathname}: the site answered ${res.status}`);
  return res;
}
export const RENDER_DEFAULTS = { width: 1280, height: 720, fps: 30 } as const;
const CLIP = /^[\w-]+\.mp3$/, ID = /^[a-z0-9]{1,40}$/;

class Refused extends Error { constructor(readonly status: number, message: string) { super(message); } }

/** Fetch the match's files into `dir`: the replay, the cut, the notes if any, and the voiced lines' clips. */
export async function fetchCut(site: string, id: string, dir: string, get: typeof fetch = fetch): Promise<{ replay: string; shots: string; notes?: string; voice?: string }> {
  const fetchOk = async (path: string): Promise<Response> => {
    const res = await get(`${site}${path}`);
    if (!res.ok) throw new Error(`${path}: the site answered ${res.status}`);
    return res;
  };
  const info = await (await fetchOk(`/api/matches/${id}`)).json() as MatchInfo;
  const c = info.commentary;
  if (!info.replayUrl || !c?.shotsUrl) throw new Refused(409, 'this match has no cut');
  const replay = join(dir, 'match.replay.gz'), shots = join(dir, 'match.shots.json');
  writeFileSync(replay, new Uint8Array(await (await fetchOk(info.replayUrl)).arrayBuffer()));
  const shotsText = await (await fetchOk(c.shotsUrl)).text();
  writeFileSync(shots, shotsText);
  const out: { replay: string; shots: string; notes?: string; voice?: string } = { replay, shots };
  if (c.notesUrl) { out.notes = join(dir, 'match.notes.json'); writeFileSync(out.notes, await (await fetchOk(c.notesUrl)).text()); }
  const names = new Set<string>();
  for (const s of (JSON.parse(shotsText) as ShotsFile).shots ?? []) for (const l of s.lines ?? []) if (typeof l.audio === 'string') names.add(l.audio);
  if (names.size && c.voiceUrl) {
    out.voice = join(dir, 'voice');
    mkdirSync(out.voice);
    for (const name of names) {
      if (!CLIP.test(name)) throw new Error(`a clip has a name that is not a plain file name: ${name.slice(0, 40)}`);
      writeFileSync(join(out.voice, name), new Uint8Array(await (await fetchOk(`${c.voiceUrl}${name}`)).arrayBuffer()));
    }
  }
  return out;
}

export function renderService(o: RenderServiceOptions): { server: http.Server; job: () => RenderJob } {
  const log = o.log ?? ((l: string) => console.log(l)), record = o.record ?? render;
  const still = o.still ?? ((replay: Uint8Array, file: ShotsFile, size: { width: number; height: number }) => viewerStill(o.dist, replay, file, size));
  let job: RenderJob = { state: 'idle', ms: 0, total: 0 }, posing = false;
  const card = o.card ?? ((poster: Uint8Array, data: CardData) => {
    if (!o.dist) throw new Error('no viewer build to draw the card with');
    return drawCard(o.dist, poster, data);
  });
  /** The last poster made, so that the card asked for next (the studio asks poster, overview, card) need not draw it again. */
  let lastPoster: { id: string; jpeg: Uint8Array } | null = null;

  async function make(id: string, size: { width: number; height: number; fps: number }): Promise<void> {
    const dir = mkdtempSync(join(tmpdir(), 'render-'));
    try {
      const files = await fetchCut(o.site, id, dir, o.fetcher);
      // The MP4 alone: it is what the site serves, and a WebM as well would cost the render a second encoding.
      const mp4 = join(dir, 'cut.mp4');
      log(`render ${id}: ${size.width}x${size.height} at ${size.fps} fps${files.voice ? ', with voices' : ''}`);
      await record({ ...files, out: mp4, ...size, dist: o.dist }, (line) => {
        const m = /render: ([\d.]+) s of ([\d.]+) s/.exec(line);
        if (m) { job.ms = Math.round(Number(m[1]) * 1000); job.total = Math.round(Number(m[2]) * 1000); }
        log(`render ${id}: ${line}`);
      });
      job = { ...job, state: 'done', ms: job.total, video: mp4, bytes: statSync(mp4).size };
      log(`render ${id}: done, ${job.bytes} bytes`);
    } catch (e) {
      job = { ...job, state: 'failed', error: ((e as Error).message ?? String(e)).split('\n')[0].slice(0, 300) };
      log(`render ${id}: failed: ${(e as Error).stack ?? e}`);
    }
  }

  const server = http.createServer((req, res) => {
    const send = (status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    const path = (req.url ?? '/').split('?')[0];
    if (path === '/health' && req.method === 'GET') return send(200, { state: job.state, match: job.match, ms: job.ms, total: job.total, ...(job.error ? { error: job.error } : {}), ...(job.bytes ? { bytes: job.bytes } : {}) });
    if (path === '/video' && req.method === 'GET') {
      if (job.state !== 'done' || !job.video) return send(404, { error: 'there is no video yet' });
      res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': String(job.bytes) });
      createReadStream(job.video).pipe(res);
      return;
    }
    if (path === '/poster' && req.method === 'POST') {
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 4096) req.destroy(); });
      req.on('end', () => {
        void (async () => {
          try {
            if (job.state === 'rendering') throw new Refused(409, 'a video is being made');
            if (posing) throw new Refused(409, 'a poster is being made already');
            let body: { match?: unknown; view?: unknown };
            try { body = JSON.parse(raw); } catch { throw new Refused(400, 'the body must be JSON'); }
            if (typeof body.match !== 'string' || !ID.test(body.match)) throw new Refused(400, 'match: must be a match id');
            if (body.view !== undefined && body.view !== 'poster' && body.view !== 'overview' && body.view !== 'card') throw new Refused(400, 'view: must be poster, overview or card');
            const view: StillView | 'card' = body.view ?? 'poster', id = body.match;
            posing = true;
            const jpeg = await (async () => {
              if (view !== 'card') {
                const made = await makePoster(o.site, id, still, o.fetcher, view);
                if (view === 'poster') lastPoster = { id, jpeg: made };
                return made;
              }
              const poster = lastPoster?.id === id ? lastPoster.jpeg : await makePoster(o.site, id, still, o.fetcher, 'poster');
              return makeCard(o.site, id, poster, card, o.fetcher);
            })().finally(() => { posing = false; });
            log(`${view} ${body.match}: ${jpeg.length} bytes`);
            res.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': String(jpeg.length) });
            res.end(jpeg);
          } catch (e) {
            if (!(e instanceof Refused)) log(`poster: failed: ${(e as Error).stack ?? e}`);
            send(e instanceof Refused ? e.status : 500, { error: ((e as Error).message ?? String(e)).split('\n')[0].slice(0, 300) });
          }
        })();
      });
      return;
    }
    if (path === '/render' && req.method === 'POST') {
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 4096) req.destroy(); });
      req.on('end', () => {
        try {
          if (job.state === 'rendering') throw new Refused(409, 'a video is being made already');
          if (posing) throw new Refused(409, 'a poster is being made');
          let body: { match?: unknown; width?: unknown; height?: unknown; fps?: unknown };
          try { body = JSON.parse(raw); } catch { throw new Refused(400, 'the body must be JSON'); }
          if (typeof body.match !== 'string' || !ID.test(body.match)) throw new Refused(400, 'match: must be a match id');
          const num = (v: unknown, d: number) => (v === undefined ? d : Number.isInteger(v) ? (v as number) : NaN);
          const size = { width: num(body.width, RENDER_DEFAULTS.width), height: num(body.height, RENDER_DEFAULTS.height), fps: num(body.fps, RENDER_DEFAULTS.fps) };
          if (Object.values(size).some((v) => !Number.isFinite(v))) throw new Refused(400, 'width, height and fps must be whole numbers');
          job = { state: 'rendering', match: body.match, ms: 0, total: 0 };
          void make(body.match, size);
          send(202, { ok: true });
        } catch (e) { send(e instanceof Refused ? e.status : 500, { error: (e as Error).message }); }
      });
      return;
    }
    send(404, { error: 'not found' });
  });
  return { server, job: () => job };
}

export async function main(env: Record<string, string | undefined> = process.env, log: (line: string) => void = console.log): Promise<http.Server> {
  const { server } = renderService({ site: env.ORE_WAR_SITE ?? 'http://site.internal', dist: env.ORE_WAR_VIEWER_DIST, log });
  await new Promise<void>((ok) => server.listen(Number(env.PORT ?? 8080), env.HOST ?? '0.0.0.0', ok));
  log(`render service on port ${(server.address() as { port: number }).port}`);
  return server;
}
