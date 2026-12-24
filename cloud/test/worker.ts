// The Worker as the tests run it: the real router and room, and a fake runner bound where the Container would be.
// The fake speaks the runner's HTTP API (so the real client, its stream parser and resume are under test) and
// plays whatever events a test pushes into it.
import { DurableObject } from 'cloudflare:workers';
import type { D1Migration } from 'cloudflare:test';
import type { Env } from '../src/env';
import type { MatchRequest, RunnerEvent } from '../../src/server/protocol';
import type { RunnerTarget } from '../src/runner';

export { default, runFixtures } from '../src/worker';
import { MatchRoom as RealRoom } from '../src/room';
import { repoFiles, starterSetup } from '../../src/harness/repo';
import type { ArtifactsNamespace, ArtifactsRepo } from '../src/devbox';

/** The commit every stand-in player repository is at, on main and on any match's branch. */
export const TEST_COMMIT = 'c0ffee'.padEnd(40, '0');
const starter = repoFiles(starterSetup());
const repository: ArtifactsRepo = {
  info: async () => ({ remote: 'https://acct.artifacts.cloudflare.net/git/players/test.git' }),
  createToken: async () => ({ plaintext: 'art_v2_test' }),
  readFile: async ({ path }) => (starter.has(path) ? new Blob([starter.get(path)!]) : null),
  log: async () => [{ hash: TEST_COMMIT }],
};
/** Stand-ins for the player repositories and dev boxes: every model has the starter setup, and its box boots at once. */
const ARTIFACTS: ArtifactsNamespace = { get: async () => repository, create: async () => ({}) };
/** Boxes (by name, `player:<repo>`) a test says are still held by another match, and that match: they refuse to boot
 *  as DevBox.boot does. And the boxes released, as `<box> <match>`. */
export const BUSY_BOXES = new Map<string, string>();
export const RELEASED: string[] = [];
/** What each match's row said when its boxes were released, by match. */
export const RELEASED_WHILE: Map<string, string | undefined> = new Map();
let db: D1Database | undefined;
const DEVBOX = {
  idFromName: (n: string) => n,
  get: (n: string) => ({
    boot: async (cfg: { matchId: string }) => {
      const held = BUSY_BOXES.get(n);
      if (held && held !== cfg.matchId) throw new Error(`busy: it is playing match ${held}`);
      return {};
    },
    release: async (matchId: string) => {
      RELEASED.push(`${n} ${matchId}`);
      RELEASED_WHILE.set(matchId, (await db?.prepare('SELECT status FROM matches WHERE id = ?').bind(matchId).first<{ status: string }>())?.status);
    },
  }),
} as unknown as DurableObjectNamespace;

/** The real room, with the stand-in repositories and boxes in place of Artifacts and the box Containers. */
export { CommentaryJob } from '../src/afterword';
export { Studio } from '../src/studio';

/** What rooms have put on the render queue, for tests to read (nothing consumes the queue in tests). */
export const QUEUED: unknown[] = [];

export class MatchRoom extends RealRoom {
  constructor(ctx: DurableObjectState, env: Env) {
    const RENDERS = { send: async (job: unknown) => { QUEUED.push(job); } } as unknown as Env['RENDERS'];
    super(ctx, { ...env, ARTIFACTS, DEVBOX, RENDERS } as Env);
    db = env.DB;
  }
}

export type TestEnv = Omit<Env, 'RUNNER' | 'RENDERER'> & { TEST_MIGRATIONS: D1Migration[]; TEST_ACCESS_KEY: string; TEST_REPLAY_B64: string; RUNNER: DurableObjectNamespace<FakeRunner>; RENDERER: DurableObjectNamespace<FakeRenderer> };

type Pushed = { type: 'status' | 'lines' | 'error' | 'activity'; [field: string]: unknown };

export interface FakeState {
  request: MatchRequest | null; booted: boolean; up: boolean; stopped: boolean; halted: boolean;
  connects: number[]; replays: number; events: number;
}

/** A map name picks how the fake answers `POST /match`: `no-such-map` is refused, `runner-down` breaks. */
export class FakeRunner extends DurableObject implements RunnerTarget {
  private log: RunnerEvent[] = [];
  private streams = new Set<ReadableStreamDefaultController<Uint8Array>>();
  private state: FakeState = { request: null, booted: false, up: false, stopped: false, halted: false, connects: [], replays: 0, events: 0 };
  private firstSeq = 1; // the runner numbers its events from 1
  private replayBroken = false;
  private stopBroken = false;
  private files: { notes?: string; shots?: string } = {};
  private filesBroken = false;
  private afterword: { replay: string; asked: string } | null = null;
  private health: { phase?: string; commentary?: unknown } = {};

  // ---- What the Container's Durable Object offers ----
  async boot(): Promise<void> { this.state.booted = this.state.up = true; }
  async alive(): Promise<boolean> { return this.state.up; }
  async halt(): Promise<void> { this.state.halted = true; this.down(); }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (!this.state.up) return new Response('not running', { status: 503 });
    if (request.method === 'POST' && url.pathname === '/match') {
      const body = (await request.json()) as MatchRequest;
      if (body.map === 'no-such-map') return Response.json({ error: 'unknown map "no-such-map"' }, { status: 400 });
      if (body.map === 'runner-down') return new Response('boom', { status: 500 });
      this.state.request = body;
      return Response.json({ id: 'runner-match' }, { status: 202 });
    }
    // A team's `orewar` commands, at the runner's door: the fake says what reached it, and whom it took the caller for.
    if (url.pathname.startsWith('/door/')) {
      const who = (request.headers.get('authorization') ?? '').replace(/^Bearer /, ''), sent = request.method === 'POST' ? await request.text() : '';
      const team = this.state.request?.factions.find((f) => f.team?.token === who);
      if (!team) return Response.json({ text: 'unknown faction token', isError: true }, { status: 401 });
      if (url.pathname === '/door/wait') return Response.json({ turn: 1, report: `report for ${team.name}`, keepalive: 5 });
      if (url.pathname === '/door/view') return Response.json({ faction: this.state.request!.factions.indexOf(team), events: [], from: Number(url.searchParams.get('from')), hold: Number(url.searchParams.get('hold')) });
      return Response.json({ text: `${request.method} ${url.pathname} from ${team.name}: ${sent}` });
    }
    if (request.method === 'GET' && url.pathname === '/events') {
      const from = Number(url.searchParams.get('from') ?? '0');
      this.state.connects.push(from);
      let mine: ReadableStreamDefaultController<Uint8Array>;
      const stream = new ReadableStream<Uint8Array>({
        start: (controller) => {
          mine = controller;
          controller.enqueue(new TextEncoder().encode(': hello\n\n'));
          for (const event of this.log) if (event.seq >= from) controller.enqueue(frame(event));
          this.streams.add(controller);
        },
        cancel: () => { this.streams.delete(mine); },
      });
      return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
    }
    if (request.method === 'GET' && url.pathname === '/replay') {
      this.state.replays++;
      if (!this.state.request) return new Response('no match', { status: 404 });
      if (this.replayBroken) return new Response('no replay', { status: 500 });
      // Not a real gzip: the Worker treats the replay as opaque bytes. It names every line pushed so far. A match
      // pushed with a readable header (version 6 or later) gets a real replay, as plain lines, for the interest score.
      const lines = this.log.flatMap((e) => (e.type === 'lines' ? e.lines : []));
      const real = (lines[0] as { k?: string; version?: number } | undefined)?.k === 'header' && ((lines[0] as { version: number }).version >= 6);
      return new Response(real ? lines.map((l) => JSON.stringify(l)).join('\n') : `REPLAY ${JSON.stringify(lines)}`, { headers: { 'content-type': 'application/gzip' } });
    }
    if (request.method === 'GET' && (url.pathname === '/notes' || url.pathname === '/shots')) {
      const text = this.files[url.pathname === '/notes' ? 'notes' : 'shots'];
      if (this.filesBroken) return new Response('no file', { status: 500 });
      return text === undefined ? Response.json({ error: 'there is none' }, { status: 404 }) : new Response(text, { headers: { 'content-type': 'application/json' } });
    }
    if (request.method === 'POST' && url.pathname === '/stop') {
      if (this.stopBroken) return Response.json({ error: 'stuck' }, { status: 500 });
      this.state.stopped = true;
      return Response.json({ ok: true });
    }
    if (request.method === 'POST' && url.pathname === '/commentary') {
      // A commentary on a finished match: what is asked for, then the replay, as the body (x-commentary-bytes long).
      const body = new Uint8Array(await request.arrayBuffer()), n = Number(request.headers.get('x-commentary-bytes') ?? 0);
      const replay = new TextDecoder().decode(body.subarray(n));
      if (replay.startsWith('BROKEN')) return Response.json({ error: 'the replay: it has no end' }, { status: 400 });
      this.afterword = { replay, asked: new TextDecoder().decode(body.subarray(0, n)) };
      this.health = { phase: 'commentary' };
      return Response.json({ id: 'runner-commentary' }, { status: 202 });
    }
    if (url.pathname === '/health') return Response.json({ ok: true, id: null, tick: 0, phase: 'idle', ...this.health });
    return new Response('not found', { status: 404 });
  }

  // ---- For the tests ----
  /** Appends events (numbered in order) and sends them to whoever is listening. */
  async push(events: Pushed[]): Promise<void> {
    for (const event of events) {
      const numbered = { ...event, seq: this.firstSeq + this.log.length } as RunnerEvent;
      this.log.push(numbered);
      for (const stream of this.streams) stream.enqueue(frame(numbered));
    }
    this.state.events = this.log.length;
  }
  /** Closes every open event stream, as a dropped connection would. The runner itself stays up. */
  async dropStreams(): Promise<void> {
    for (const stream of this.streams) stream.close();
    this.streams.clear();
  }
  /** The Container dies. */
  async crash(): Promise<void> { this.down(); }
  async breakReplay(broken: boolean): Promise<void> { this.replayBroken = broken; }
  /** A runner that refuses every stop, as a stuck one does. */
  async breakStop(broken: boolean): Promise<void> { this.stopBroken = broken; }
  /** What `GET /notes` and `GET /shots` answer, as text: the commentary's files. */
  async setFiles(files: { notes?: string; shots?: string }): Promise<void> { this.files = files; }
  async breakFiles(broken: boolean): Promise<void> { this.filesBroken = broken; }
  async look(): Promise<FakeState> { return structuredClone(this.state); }
  /** What `GET /health` says beyond `ok`: its phase and the commentary's status. */
  async setHealth(h: { phase?: string; commentary?: Record<string, string | number | boolean> }): Promise<void> { this.health = h; }
  /** The replay and the commentary a `POST /commentary` was sent. */
  async afterwordSent(): Promise<{ replay: string; asked: string } | null> { return this.afterword; }

  private down(): void {
    this.state.up = false;
    for (const stream of this.streams) { try { stream.close(); } catch { /* already closed */ } }
    this.streams.clear();
  }
}

function frame(event: RunnerEvent): Uint8Array {
  const { seq, type, ...data } = event;
  return new TextEncoder().encode(`id: ${seq}\nevent: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
}

/** A stand-in for the render service's Container: it answers /render, /health and /video as the service does, and
 *  a test says how its render goes (`finish`, `breakIt`) and reads what it was asked (`asked`). */
export class FakeRenderer extends DurableObject {
  private state: { booted: number; halted: number; asked: string[]; health: Record<string, unknown>; video: number[] | null; poster: number[] | null } =
    { booted: 0, halted: 0, asked: [], health: { state: 'idle' }, video: null, poster: [0xff, 0xd8, 0xff, 0xd9] };
  private refusal: string | null = null;
  async boot(): Promise<void> { if (this.refusal) throw new Error(this.refusal); this.state.booted++; }
  async halt(): Promise<void> { this.state.halted++; }
  /** As new: for tests that share a render slot's renderer. */
  async reset(): Promise<void> { this.refusal = null; this.state = { booted: 0, halted: 0, asked: [], health: { state: 'idle' }, video: null, poster: [0xff, 0xd8, 0xff, 0xd9] }; }
  /** Boot fails with this, as the platform does when no Container is to be had; null boots again. */
  async refuse(why: string | null): Promise<void> { this.refusal = why; }
  async finish(bytes: number[]): Promise<void> { this.state.health = { state: 'done', bytes: bytes.length }; this.state.video = bytes; }
  async breakIt(error: string): Promise<void> { this.state.health = { state: 'failed', error }; }
  /** Started afresh in the middle of a render, as when its Container is destroyed: it knows of no job. */
  async restart(): Promise<void> { this.state.health = { state: 'idle' }; }
  /** The poster it hands over; null makes it refuse. */
  async posterIs(bytes: number[] | null): Promise<void> { this.state.poster = bytes; }
  async look(): Promise<{ booted: number; halted: number; asked: string[] }> { return { booted: this.state.booted, halted: this.state.halted, asked: this.state.asked }; }
  async fetch(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    this.state.asked.push(`${request.method} ${path}${request.method === 'POST' ? ` ${await request.text()}` : ''}`);
    if (path === '/render') { this.state.health = { state: 'rendering', ms: 0, total: 0 }; return Response.json({ ok: true }, { status: 202 }); }
    if (path === '/health') return Response.json(this.state.health);
    if (path === '/poster') return this.state.poster ? new Response(new Uint8Array(this.state.poster), { headers: { 'content-type': 'image/jpeg' } }) : Response.json({ error: 'no replay' }, { status: 409 });
    if (path === '/video' && this.state.video) return new Response(new Uint8Array(this.state.video), { headers: { 'content-type': 'video/mp4', 'content-length': String(this.state.video.length) } });
    return Response.json({ error: 'not found' }, { status: 404 });
  }
}
