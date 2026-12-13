// A stand-in for the M3 Worker: serves the built app pages and the spec's API with canned data, for tests and for working on the pages.
//   npm run build:viewer && npx tsx tests/fake-api.ts [port]     then open http://127.0.0.1:8788/
import { existsSync, readFileSync, statSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { CreateMatchResponse, MatchList, MatchRequest, MatchSummary } from '../viewer/src/app/api';

const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.wasm': 'application/wasm' };
const PAGES: Record<string, string> = { '/': '/gallery.html', '/new': '/new.html' };

/** Seven finished matches, newest first: a win, a draw, a four-way, a failure, one with odd text in its names. */
export function cannedMatches(): MatchSummary[] {
  const day = (n: number) => new Date(Date.UTC(2026, 11, 13 - n, 18, 30)).toISOString();
  return [
    { id: 'm-107', created: day(0), finished: day(0), status: 'done', map: 'faultline', seed: 7, ticks: 4312, tickCap: 6000, factions: [{ name: 'red', model: 'claude-opus-5-5', place: 1 }, { name: 'blue', model: 'claude-sonnet-5-5', place: 2 }], spend: { red: 6.42, blue: 2.18 } },
    { id: 'm-106', created: day(1), finished: day(1), status: 'done', map: 'faultline', seed: 3, ticks: 6000, tickCap: 6000, factions: [{ name: 'red', model: 'claude-sonnet-5-5', place: 1 }, { name: 'blue', model: 'gpt-x', place: 1 }], spend: { red: 3.05, blue: null } },
    { id: 'm-105', created: day(2), finished: day(2), status: 'done', map: 'ridge-four', seed: 11, ticks: 9000, tickCap: 9000, factions: [{ name: 'red', model: 'claude-opus-5-5', place: 2 }, { name: 'blue', model: null, place: 4 }, { name: 'amber', model: 'claude-sonnet-5-5', place: 1 }, { name: 'green', model: null, place: 2 }], spend: [9.1, 0, 4.4, 0] },
    { id: 'm-104', created: day(3), finished: day(3), status: 'failed', map: 'highlands', seed: 1, ticks: 300, tickCap: 3000, factions: [{ name: 'red', model: 'claude-opus-5-5' }, { name: 'blue', model: null }], spend: 0.31 },
    { id: 'm-103', created: day(4), finished: day(4), status: 'done', map: 'faultline', seed: 5, ticks: 2788, tickCap: 3000, factions: [{ name: '<img src=x onerror="window.__xss=1">', model: '<b>bold</b>', place: 2 }, { name: 'blue', model: null, place: 1 }], spend: 1.5 },
    { id: 'm-102', created: day(5), finished: day(5), status: 'done', map: 'highlands', seed: 2, ticks: 6000, tickCap: 6000, factions: [{ name: 'red', model: null, place: 1 }, { name: 'blue', model: null, place: 1 }, { name: 'amber', model: null, place: 3 }] },
    { id: 'm-101', created: day(6), finished: day(6), status: 'done', map: 'ridge-four', seed: 9, ticks: 5120, tickCap: 6000, factions: [{ name: 'red', model: null, place: 2 }, { name: 'blue', model: null, place: 1 }], spend: 0 },
  ];
}
export function cannedRunning(): MatchSummary[] {
  return [{ id: 'm-108', created: new Date(Date.UTC(2026, 11, 13, 19, 0)).toISOString(), status: 'running', map: 'highlands', ticks: 1200, tickCap: 6000, factions: [{ name: 'red', model: 'claude-opus-5-5' }, { name: 'blue', model: 'claude-opus-5-5' }], spend: 2.2 }];
}

export interface FakeApi {
  server: http.Server; url: string;
  /** What the gallery lists; change these between page loads to stage a case. */
  matches: MatchSummary[]; running: MatchSummary[]; pageSize: number;
  /** When set, GET /api/matches answers 500 with this message. */
  listError: string | null;
  /** When set, POST /api/matches answers 400 with this message. */
  createError: string | null;
  /** Every match request received, parsed, in order. */
  posts: MatchRequest[];
  /** Every request line received ("GET /path?query"), to check nothing secret reached an address. */
  requests: string[];
  /** Stop tokens handed out, by match id; a stopped match is removed. */
  tokens: Map<string, string>;
  close(): Promise<void>;
}

export async function startFakeApi(dist: string, port = 0): Promise<FakeApi> {
  const root = resolve(dist);
  let next = 200;
  const api: FakeApi = {
    server: http.createServer((req, res) => { void handle(req, res); }), url: '',
    matches: cannedMatches(), running: cannedRunning(), pageSize: 3, listError: null, createError: null, posts: [], requests: [], tokens: new Map(),
    close: () => new Promise((ok) => { api.server.close(() => ok()); api.server.closeAllConnections(); }),
  };
  const send = (res: http.ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };
  const read = (req: http.IncomingMessage) => new Promise<string>((ok) => { let s = ''; req.on('data', (c) => { s += c; }); req.on('end', () => ok(s)); });

  async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://fake');
    const path = url.pathname, method = req.method ?? 'GET';
    api.requests.push(`${method} ${req.url}`);
    if (path === '/api/matches' && method === 'GET') {
      if (api.listError) return send(res, 500, { error: api.listError });
      const from = Number(url.searchParams.get('cursor') ?? 0) || 0;
      const page: MatchList = { matches: api.matches.slice(from, from + api.pageSize), cursor: from + api.pageSize < api.matches.length ? String(from + api.pageSize) : null };
      if (from === 0) page.running = api.running;
      return send(res, 200, page);
    }
    if (path === '/api/matches' && method === 'POST') {
      let body: MatchRequest;
      try { body = JSON.parse(await read(req)); } catch { return send(res, 400, { error: 'the request is not JSON' }); }
      api.posts.push(body);
      if (api.createError) return send(res, 400, { error: api.createError });
      if (!body || typeof body.map !== 'string' || !Array.isArray(body.factions) || body.factions.length < 2) return send(res, 400, { error: 'a match needs a map and at least two factions' });
      const id = `m-${++next}`, stopToken = `stop-${id}-4f9c2e7a`;
      api.tokens.set(id, stopToken);
      api.running.unshift({ id, created: new Date().toISOString(), status: 'prep', map: body.map, ticks: 0, tickCap: body.rules?.tickCap, factions: body.factions.map((f) => ({ name: f.name, model: f.model ?? null })) });
      const created: CreateMatchResponse = { id, watchUrl: `/index.html?match=${id}`, stopToken };
      return send(res, 200, created);
    }
    const one = /^\/api\/matches\/([^/]+)(\/stop|\/replay|\/live)?$/.exec(path);
    if (one) {
      const id = decodeURIComponent(one[1]), match = [...api.running, ...api.matches].find((m) => m.id === id);
      if (!match) return send(res, 404, { error: 'no such match' });
      if (!one[2] && method === 'GET') return send(res, 200, match);
      if (one[2] === '/stop' && method === 'POST') {
        const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
        await read(req);
        if (!token || api.tokens.get(id) !== token) return send(res, 403, { error: 'that stop token is not for this match' });
        api.tokens.delete(id);
        return send(res, 200, { id, stopping: true });
      }
      return send(res, 501, { error: 'the fake API has no replays or live stream' });
    }
    if (path.startsWith('/api/')) return send(res, 404, { error: 'not found' });
    const file = resolve(root, '.' + (PAGES[path] ?? path));
    if (!file.startsWith(root + sep) || !existsSync(file) || !statSync(file).isFile()) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not found'); return; }
    res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
    res.end(readFileSync(file));
  }

  await new Promise<void>((ok, fail) => { api.server.once('error', fail); api.server.listen(port, '127.0.0.1', () => ok()); });
  api.url = `http://127.0.0.1:${(api.server.address() as AddressInfo).port}`;
  return api;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dist = join(fileURLToPath(new URL('..', import.meta.url)), 'viewer', 'dist');
  if (!existsSync(join(dist, 'gallery.html'))) { console.error('Build the pages first: npm run build:viewer'); process.exit(1); }
  void startFakeApi(dist, Number(process.argv[2] ?? 8788)).then((api) => { console.log(`Ore War pages with a fake API: ${api.url}/   (Ctrl-C to stop)`); });
}
