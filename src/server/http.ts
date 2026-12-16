// The runner service over HTTP: one match per process. See protocol.ts for what goes over the wire.
import http from 'node:http';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gatewayFromEnv } from '../harness/adapters/gateway';
import { LIMITS, type ErrorReply, type HealthReply, type MatchAccepted, type RunnerEvent } from './protocol';
import { Runner, type RunnerOptions } from './runner';
import { RequestError, validateCommentary, validateMatchRequest } from './validate';

export interface ServiceOptions extends RunnerOptions {
  /** Where the maps are. Default: maps/ in this repository. */
  mapsDir?: string;
  /** Seconds between the comment lines that keep an idle event stream open. */
  keepAliveSeconds?: number;
}

const MAPS = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'maps');

function send(res: http.ServerResponse, status: number, body: object, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
}
const refuse = (res: http.ServerResponse, status: number, error: string, headers?: Record<string, string>) => send(res, status, { error } satisfies ErrorReply, headers);

function readJson(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((ok, fail) => {
    const chunks: Buffer[] = [];
    let size = 0, over = false;
    req.on('data', (c: Buffer) => { size += c.length; if (size > LIMITS.bodyBytes) over = true; else chunks.push(c); });
    req.on('error', () => fail(new RequestError(400, 'the request could not be read')));
    req.on('end', () => {
      if (over) return fail(new RequestError(413, `the request body is limited to ${LIMITS.bodyBytes} bytes`));
      try { ok(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { fail(new RequestError(400, 'the request body is not valid JSON')); }
    });
  });
}

function readBytes(req: http.IncomingMessage, limit: number): Promise<Uint8Array> {
  return new Promise((ok, fail) => {
    const chunks: Buffer[] = [];
    let size = 0, over = false;
    req.on('data', (c: Buffer) => { size += c.length; if (size > limit) over = true; else chunks.push(c); });
    req.on('error', () => fail(new RequestError(400, 'the request could not be read')));
    req.on('end', () => (over ? fail(new RequestError(413, `the replay is limited to ${limit} bytes`)) : ok(new Uint8Array(Buffer.concat(chunks)))));
  });
}

/** One event as Server-Sent Events text: its sequence number as the id, its type as the event name. */
export const frame = (e: RunnerEvent): string => `id: ${e.seq}\nevent: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`;

export function createService(o: ServiceOptions = {}): { server: http.Server; runner: Runner } {
  const runner = new Runner(o);
  const log = o.log ?? (() => {});
  let claimed = false; // set while a request is being checked, so two cannot both be accepted

  async function createMatch(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (claimed || runner.busy) { req.resume(); return refuse(res, 409, 'this runner already has a match; it runs one match in its lifetime'); }
    claimed = true;
    try {
      const match = validateMatchRequest(await readJson(req), { mapsDir: o.mapsDir ?? MAPS, models: !!o.gateway || !!o.commentatorFor });
      send(res, 202, { id: runner.start(match) } satisfies MatchAccepted);
    } catch (e) {
      if (!(e instanceof RequestError)) throw e;
      refuse(res, e.status, e.message);
    } finally { claimed = false; }
  }

  /** A commentary on a finished match: the body is its replay (gzip), and the commentary asked for, as a match
   *  request's `commentary`, is either the `x-commentary` header or, when `x-commentary-bytes` gives its length in
   *  bytes, the start of the body (JSON, before the replay). */
  async function createCommentary(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (claimed || runner.busy) { req.resume(); return refuse(res, 409, 'this runner already has a match; it runs one match in its lifetime'); }
    claimed = true;
    try {
      let asked: unknown, replay: Uint8Array;
      const inBody = req.headers['x-commentary-bytes'];
      if (inBody !== undefined) {
        const n = /^\d{1,9}$/.test(String(inBody)) ? Number(inBody) : -1;
        if (n < 0 || n > LIMITS.bodyBytes) { req.resume(); throw new RequestError(400, `x-commentary-bytes: must be the length of the commentary asked for, at most ${LIMITS.bodyBytes} bytes`); }
        const body = await readBytes(req, LIMITS.replayBytes + n);
        if (body.length < n) throw new RequestError(400, 'x-commentary-bytes: the body is shorter than that');
        try { asked = JSON.parse(new TextDecoder().decode(body.subarray(0, n))); } catch { throw new RequestError(400, 'the start of the body must be the commentary asked for, as JSON'); }
        replay = body.subarray(n);
      } else {
        try { asked = JSON.parse(String(req.headers['x-commentary'] ?? '')); } catch { req.resume(); throw new RequestError(400, 'x-commentary: must be the commentary asked for, as JSON'); }
        replay = await readBytes(req, LIMITS.replayBytes);
      }
      const c = validateCommentary(asked, { models: !!o.gateway || !!o.commentatorFor });
      let id: string;
      try { id = runner.startCommentary(c, replay); } catch (e) { throw new RequestError(400, `the replay: ${(e as Error).message}`); }
      send(res, 202, { id } satisfies MatchAccepted);
    } catch (e) {
      if (!(e instanceof RequestError)) throw e;
      refuse(res, e.status, e.message);
    } finally { claimed = false; }
  }

  function events(req: http.IncomingMessage, res: http.ServerResponse, url: URL): void {
    // `from` is the first sequence number wanted. A browser's EventSource reconnects with the last one it got instead.
    const last = req.headers['last-event-id'];
    const text = url.searchParams.get('from') ?? (typeof last === 'string' && /^\d+$/.test(last) ? String(Number(last) + 1) : '1');
    if (!/^\d{1,12}$/.test(text)) return refuse(res, 400, 'from: must be a sequence number (a whole number, 0 or more)');
    let next = Math.max(0, Number(text) - 1);
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
    res.write(': ore war runner\n\n');
    let waiting = false, closed = false;
    // Send what this watcher is owed, no faster than its connection takes it, so a slow one holds nothing but its place.
    const pump = (): void => {
      if (waiting || closed) return;
      while (next < runner.events.length) {
        if (!res.write(frame(runner.events[next++]))) { waiting = true; res.once('drain', () => { waiting = false; pump(); }); return; }
      }
      if (runner.finished) finish();
    };
    const unwatch = runner.watch(pump);
    const alive = setInterval(() => { if (!waiting) res.write(': still here\n\n'); }, (o.keepAliveSeconds ?? 15) * 1000);
    const finish = (): void => { if (closed) return; closed = true; clearInterval(alive); unwatch(); res.end(); };
    res.on('close', finish);
    pump();
  }

  const door = runner.door.handler();
  const server = http.createServer({ maxHeaderSize: 64 * 1024 }, (req, res) => { // room for x-commentary, which carries the form guide
    const url = new URL(req.url ?? '/', 'http://runner');
    const route = `${req.method} ${url.pathname}`;
    const known: Record<string, string> = { '/match': 'POST', '/commentary': 'POST', '/stop': 'POST', '/events': 'GET', '/replay': 'GET', '/notes': 'GET', '/shots': 'GET', '/health': 'GET' };
    // A dev-box faction's `orewar` commands, during its turns.
    if (url.pathname.startsWith('/door/')) { req.url = url.pathname.slice('/door'.length) + url.search; return door(req, res); }
    if (route === 'GET /health') return send(res, 200, { ok: true, phase: runner.phase, id: runner.id, tick: runner.tick, ...(runner.commentary ? { commentary: runner.commentary } : {}) } satisfies HealthReply);
    if (route === 'POST /match') {
      createMatch(req, res).catch((e) => { log(`internal error: ${String((e as Error)?.stack ?? e)}`); if (!res.headersSent) refuse(res, 500, 'internal error'); else res.end(); });
      return;
    }
    if (route === 'POST /commentary') {
      createCommentary(req, res).catch((e) => { log(`internal error: ${String((e as Error)?.stack ?? e)}`); if (!res.headersSent) refuse(res, 500, 'internal error'); else res.end(); });
      return;
    }
    if (route === 'GET /events') return events(req, res, url);
    if (route === 'GET /replay') {
      const bytes = runner.replay();
      if (!bytes) return refuse(res, 404, runner.busy ? 'the match has not begun, so there is no replay yet' : 'there is no match');
      res.writeHead(200, { 'content-type': 'application/gzip', 'cache-control': 'no-store', 'content-length': String(bytes.length), 'x-match-phase': runner.phase });
      res.end(bytes);
      return;
    }
    if (route === 'GET /notes' || route === 'GET /shots') {
      // The commentary's files, once it is over. Neither exists before that, without a commentary, or when it failed.
      const what = route === 'GET /notes' ? 'notes' : 'shots', file = runner.finished ? runner[what]() : null;
      if (file) return send(res, 200, file);
      const c = runner.commentary;
      return refuse(res, 404, !runner.busy ? 'there is no match' : c?.state === 'failed' ? `the commentary failed: ${c.message}` : runner.finished ? `this match has no ${what}` : `there are no ${what} yet`);
    }
    if (route === 'POST /stop') {
      req.resume();
      if (!runner.busy) return refuse(res, 404, 'there is no match');
      const stopping = runner.stop();
      return send(res, stopping ? 202 : 200, { ok: true, phase: runner.phase });
    }
    if (known[url.pathname]) return refuse(res, 405, `use ${known[url.pathname]} for ${url.pathname}`, { allow: known[url.pathname] });
    refuse(res, 404, 'not found');
  });
  return { server, runner };
}

/** Start the service. Port 0 picks a free one. */
export function serve(port: number, o: ServiceOptions = {}, host = '0.0.0.0'): Promise<{ server: http.Server; runner: Runner; port: number }> {
  const { server, runner } = createService(o);
  return new Promise((ok, fail) => {
    server.once('error', fail);
    server.listen(port, host, () => ok({ server, runner, port: (server.address() as { port: number }).port }));
  });
}

/** What `npm run serve` does: settings from the environment, log lines to standard output. */
export async function main(env: NodeJS.ProcessEnv = process.env, log: (line: string) => void = console.log): Promise<http.Server> {
  const port = env.PORT === undefined || env.PORT === '' ? 8080 : Number(env.PORT);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('PORT must be a port number');
  const gateway = gatewayFromEnv(env); // throws on a half-made setting, before the port is taken
  const s = await serve(port, { log, gateway }, env.HOST || '0.0.0.0');
  log(`ore war runner listening on port ${s.port}`);
  log(gateway ? `model calls go through AI Gateway "${gateway.gateway}"${gateway.url ? ` at ${gateway.url}` : ''}` : 'no AI Gateway is set: only scripted factions can play');
  return s.server;
}
