// The render service (src/server/render-service.ts): told a match, it fetches the cut's files from the site, has
// them recorded, says how it goes and hands over the MP4; it refuses a second job, a bad body, a cut that is not
// there and a clip whose name is not a plain file name. The recording itself is a stand-in here (render.test.ts
// records for real).
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { RenderOptions } from '../src/commentary/render';
import { gunzipSync, gzipSync } from 'node:zlib';
import { strFromU8, strToU8 } from 'fflate';
import { parseReplay } from '../src/replay/reader';
import { main, renderService } from '../src/server/render-service';
import type { ShotsFile } from '../src/commentary/shots';
import { replayDigest } from '../src/commentary/digest';
import { signalMatch } from './fixtures/signal-match';

const closers: (() => void)[] = [];
afterAll(() => { for (const c of closers) c(); });
async function listen(server: http.Server): Promise<string> {
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  closers.push(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
const CUT = { version: 1, title: 'T', cast: [{ name: 'A', voice: 'v' }], shots: [{ from: 0, to: 9, speed: 10, camera: { fit: 'map' }, narration: '', lines: [{ speaker: 0, text: 'Hi.', audio: 's01-l01.mp3', ms: 500 }] }] };
/** A site with two matches: `good`, with a voiced cut, and `evil`, whose cut names a clip outside its folder. */
async function site(): Promise<{ url: string; asked: string[] }> {
  const asked: string[] = [];
  const files: Record<string, string> = {
    '/api/matches/good': JSON.stringify({ replayUrl: '/api/matches/good/replay', commentary: { shotsUrl: '/api/matches/good/shots', notesUrl: '/api/matches/good/notes', voiceUrl: '/api/matches/good/voice/' } }),
    '/api/matches/good/replay': 'REPLAY', '/api/matches/good/shots': JSON.stringify(CUT), '/api/matches/good/notes': '{"notes":[]}', '/api/matches/good/voice/s01-l01.mp3': 'MP3',
    '/api/matches/evil': JSON.stringify({ replayUrl: '/api/matches/evil/replay', commentary: { shotsUrl: '/api/matches/evil/shots', voiceUrl: '/api/matches/evil/voice/' } }),
    '/api/matches/evil/replay': 'REPLAY', '/api/matches/evil/shots': JSON.stringify({ ...CUT, shots: [{ ...CUT.shots[0], lines: [{ ...CUT.shots[0].lines[0], audio: '../../etc.mp3' }] }] }),
    '/api/matches/bare': JSON.stringify({ replayUrl: '/api/matches/bare/replay', commentary: null }),
  };
  const url = await listen(http.createServer((req, res) => {
    asked.push(req.url!);
    const body = files[req.url!];
    res.writeHead(body === undefined ? 404 : 200);
    res.end(body ?? '');
  }));
  return { url, asked };
}
const call = async (base: string, path: string, body?: unknown) => {
  const res = await fetch(`${base}${path}`, body === undefined ? {} : { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) });
  return { status: res.status, text: await res.text(), type: res.headers.get('content-type') };
};
const until = async (f: () => Promise<boolean>) => { for (let i = 0; i < 200 && !(await f()); i++) await new Promise((ok) => setTimeout(ok, 25)); };

describe('the render service', () => {
  it('fetches the cut, records it, says how it goes, and hands over the MP4', async () => {
    const s = await site();
    let seen: RenderOptions | null = null, release!: () => void;
    const gate = new Promise<void>((ok) => { release = ok; });
    const svc = renderService({ site: s.url, dist: '/viewer', log: () => {}, record: async (o, log) => {
      seen = o;
      log('render: 2.0 s of 8.0 s');
      await gate;
      writeFileSync(o.out, 'MP4 BYTES');
      return { out: o.out, vtt: '', cutMs: 8000, recordMs: 1, width: 1280, height: 720 };
    } });
    const base = await listen(svc.server);
    expect(JSON.parse((await call(base, '/health')).text)).toEqual({ state: 'idle', ms: 0, total: 0 });
    expect((await call(base, '/video')).status).toBe(404);
    for (const bad of ['not json', { match: '../x' }, { match: 'good', fps: 2.5 }]) expect((await call(base, '/render', bad)).status).toBe(400);
    expect((await call(base, '/render', { match: 'good' })).status).toBe(202);
    await until(async () => JSON.parse((await call(base, '/health')).text).ms === 2000);
    expect(JSON.parse((await call(base, '/health')).text)).toEqual({ state: 'rendering', match: 'good', ms: 2000, total: 8000 });
    expect((await call(base, '/render', { match: 'good' })).status).toBe(409);
    // What it was given to record: the files, fetched from the site, and the size asked for (the defaults).
    expect(seen).toMatchObject({ width: 1280, height: 720, fps: 30, dist: '/viewer' });
    expect(seen!.out).toMatch(/\.mp4$/); // the MP4 alone: no WebM to encode as well
    expect(seen!.mp4).toBeUndefined();
    expect(readFileSync(seen!.replay, 'utf8')).toBe('REPLAY');
    expect(JSON.parse(readFileSync(seen!.shots, 'utf8'))).toEqual(CUT);
    expect(readFileSync(seen!.notes!, 'utf8')).toBe('{"notes":[]}');
    expect(readFileSync(join(seen!.voice!, 's01-l01.mp3'), 'utf8')).toBe('MP3');
    release();
    await until(async () => JSON.parse((await call(base, '/health')).text).state === 'done');
    expect(JSON.parse((await call(base, '/health')).text)).toMatchObject({ state: 'done', ms: 8000, bytes: 9 });
    expect(await call(base, '/video')).toEqual({ status: 200, text: 'MP4 BYTES', type: 'video/mp4' });
    expect((await call(base, '/elsewhere')).status).toBe(404);
  });

  it('fails a match with no cut, and a clip whose name is not a plain file name', async () => {
    const s = await site();
    const svc = renderService({ site: s.url, log: () => {}, record: async () => { throw new Error('not reached'); } });
    const base = await listen(svc.server);
    for (const [match, why] of [['bare', 'this match has no cut'], ['evil', 'a clip has a name that is not a plain file name: ../../etc.mp3'], ['gone', '/api/matches/gone: the site answered 404']]) {
      expect((await call(base, '/render', { match })).status).toBe(202);
      await until(async () => JSON.parse((await call(base, '/health')).text).state === 'failed');
      expect(JSON.parse((await call(base, '/health')).text)).toMatchObject({ state: 'failed', match, error: why });
    }
    expect(s.asked).not.toContain('/api/matches/evil/voice/../../etc.mp3');
    expect(existsSync('/etc.mp3')).toBe(false);
  });

  it('makes a poster there and then: a one-shot still of the replay, as a JPEG', async () => {
    const raw = await signalMatch(), gz = gzipSync(raw);
    const replays: Record<string, Uint8Array> = { '/api/matches/pic/replay': gz };
    const url = await listen(http.createServer((req, res) => {
      if (req.url === '/api/matches/pic') { res.writeHead(200); return res.end(JSON.stringify({ replayUrl: '/api/matches/pic/replay', commentary: null, ticks: 700, rated: true,
        factions: [{ name: 'A', adapter: 'devbox', model: 'anthropic/claude-opus-5.5', place: 0 }, { name: 'B', adapter: 'devbox', model: 'openai/gpt-6-luna', place: 1 }] })); }
      if (req.url === '/api/players') { res.writeHead(200); return res.end(JSON.stringify({ players: [{ model: 'anthropic/claude-opus-5.5', label: 'Claude Opus 5.5' }] })); }
      if (req.url === '/api/matches/none') { res.writeHead(200); return res.end(JSON.stringify({ replayUrl: null })); }
      const body = replays[req.url!];
      res.writeHead(body ? 200 : 404); res.end(body ?? '');
    }));
    let given: { replay: Uint8Array; file: ShotsFile; size: { width: number; height: number } } | null = null;
    const drawn: { poster: number[]; data: import('../viewer/src/app/card').CardData }[] = [];
    const svc = renderService({ site: url, log: () => {}, still: async (replay, file, size) => { given = { replay, file, size }; return new Uint8Array([0xff, 0xd8, 0xff, 0xd9]); },
      card: async (poster, data) => { drawn.push({ poster: [...poster], data }); return new Uint8Array([0xff, 0xd8, 0xff, 0xd9]); } });
    const base = await listen(svc.server);
    const res = await fetch(`${base}/poster`, { method: 'POST', body: JSON.stringify({ match: 'pic' }) });
    expect([res.status, res.headers.get('content-type'), [...new Uint8Array(await res.arrayBuffer())]]).toEqual([200, 'image/jpeg', [0xff, 0xd8, 0xff, 0xd9]]);
    expect(given!.size).toEqual({ width: 1200, height: 630 });
    expect([...given!.replay]).toEqual([...gz]);
    expect(given!.file).toMatchObject({ replay: await replayDigest(raw), shots: [{ speed: 0, narration: '', hud: false }] });
    // The overview: the whole map at the first tick, 16:9.
    const over = await fetch(`${base}/poster`, { method: 'POST', body: JSON.stringify({ match: 'pic', view: 'overview' }) });
    expect(over.status).toBe(200);
    const map = parseReplay(raw).header.map;
    expect(given!.size).toEqual({ width: 1280, height: 720 });
    expect(given!.file.shots[0]).toMatchObject({ from: parseReplay(raw).ticks[0].t, speed: 0, hud: false, camera: { fit: { x: 0, y: 0, width: map.width, height: map.height } } });
    // The share card: the poster just made, with the result over it in the players' labels.
    expect((await call(base, '/poster', { match: 'pic', view: 'card' })).status).toBe(200);
    expect(drawn).toHaveLength(1);
    expect(drawn[0].poster).toEqual([0xff, 0xd8, 0xff, 0xd9]); // the poster just made, not drawn again
    expect(drawn[0].data).toMatchObject({ headline: 'Claude Opus 5.5 beat GPT 6 Luna', foot: 'orewars.ai · 1:10 match · rated',
      sides: [{ label: 'Claude Opus 5.5', outcome: 'Won', fleet: null }, { label: 'GPT 6 Luna', outcome: 'Lost' }] });
    expect((await call(base, '/poster', { match: 'pic', view: 'side' })).status).toBe(400);
    expect((await call(base, '/poster', { match: 'none' })).status).toBe(409);
    expect((await call(base, '/poster', { match: '../x' })).status).toBe(400);
    expect((await call(base, '/poster', 'nope')).status).toBe(400);
    expect(JSON.parse((await call(base, '/poster', { match: 'gone' })).text)).toEqual({ error: '/api/matches/gone: the site answered 404' });
  });

  it('makes the overview of a match still being prepared: the opening tick made from the header so far', async () => {
    const raw = await signalMatch();
    const header = strFromU8(gunzipSync(raw)).split('\n')[0];
    const url = await listen(http.createServer((req, res) => {
      // A live match: no replay saved, and the runner's so far is only the header.
      if (req.url === '/api/matches/prep') { res.writeHead(200); return res.end(JSON.stringify({ replayUrl: null })); }
      if (req.url === '/api/matches/prep/replay') { res.writeHead(200); return res.end(gzipSync(strToU8(header + '\n'))); }
      if (req.url === '/api/matches/empty/replay') { res.writeHead(200); return res.end(gzipSync(strToU8(''))); }
      res.writeHead(404); res.end();
    }));
    let given: { replay: Uint8Array; file: ShotsFile } | null = null;
    const svc = renderService({ site: url, log: () => {}, still: async (replay, file) => { given = { replay, file }; return new Uint8Array([0xff, 0xd8, 0xff, 0xd9]); } });
    const base = await listen(svc.server);
    expect((await call(base, '/poster', { match: 'prep', view: 'overview' })).status).toBe(200);
    const made = parseReplay(given!.replay), played = parseReplay(raw);
    expect(made.ticks).toHaveLength(1);
    // The bases stand where the match put them.
    expect(made.ticks[0].units.map((u) => u.slice(0, 5))).toEqual(played.ticks[0].units.filter((u) => u[1] === 1).map((u) => u.slice(0, 5)));
    expect(given!.file.shots[0]).toMatchObject({ from: 0, camera: { fit: { x: 0, y: 0, width: made.header.map.width, height: made.header.map.height } } });
    expect(given!.file.replay).toBe(await replayDigest(gunzipSync(given!.replay)));
    // Nothing to draw yet: not a failure of the service's own.
    expect(JSON.parse((await call(base, '/poster', { match: 'empty', view: 'overview' })).text)).toEqual({ error: 'the replay has no header yet' });
    expect((await call(base, '/poster', { match: 'nowhere', view: 'overview' })).status).toBe(409);
  });

  it('starts from its environment', async () => {
    const lines: string[] = [];
    const server = await main({ PORT: '0', HOST: '127.0.0.1' }, (l) => lines.push(l));
    closers.push(() => server.close());
    const port = (server.address() as AddressInfo).port;
    expect(lines).toEqual([`render service on port ${port}`]);
    expect(JSON.parse((await call(`http://127.0.0.1:${port}`, '/health')).text).state).toBe('idle');
  });
});
