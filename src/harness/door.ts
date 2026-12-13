// The door to the game for agents that run outside this process (in a dev box, under a harness of their own).
// They call the same tools the built-in loop calls, over HTTP, through the `orewar` command line. A call is taken
// only while its faction's turn is open, so nothing an agent runs between turns (a script, a loop) can act in the
// game: bots act only through their programs, inside the simulator.
import { randomBytes } from 'node:crypto';
import type http from 'node:http';
import type { ToolDef } from './adapters/types';
import type { Toolbox } from './agent';

export interface DoorReply { status: number; text: string; isError?: boolean }

/** One faction's way in. `token` is what its box sends to be let in. */
export class DoorSlot {
  /** The rules the faction plays by (its system prompt), for `orewar rules`. */
  rulebook = '';
  constructor(readonly token: string = randomBytes(18).toString('base64url')) {}
  private tools: Toolbox | null = null;
  private lastDefs: ToolDef[] = [];
  private limit = 0;
  /** Game commands taken this turn. */
  calls = 0;
  /** Told when the turn is over from the game's side: the agent ended it, or its budget is spent. */
  private onOver: (() => void) | null = null;

  open(tools: Toolbox, limit: number, onOver?: () => void): void {
    this.tools = tools; this.limit = limit; this.calls = 0; this.onOver = onOver ?? null;
    this.lastDefs = tools.defs();
  }
  close(): void { this.tools = null; this.onOver = null; }
  get isOpen(): boolean { return this.tools !== null; }
  /** The tools of the latest turn (none before the first): what `orewar help` lists. */
  defs(): ToolDef[] { return this.lastDefs; }

  async call(name: unknown, input: unknown): Promise<DoorReply> {
    const tools = this.tools;
    if (!tools) return { status: 409, isError: true, text: 'not your turn: game commands are taken only while you are woken. Your turn is over; keep working on your repository if you like, and you will be woken again.' };
    if (tools.ended) return { status: 409, isError: true, text: 'your turn is over (you ended it): stop and wait to be woken' };
    if (typeof name !== 'string' || !name) return { status: 400, isError: true, text: 'name the command' };
    if (this.calls >= this.limit) { this.onOver?.(); return { status: 429, isError: true, text: 'not run: the game-command budget for this wake-up is spent. The turn is over.' }; }
    this.calls++;
    const r = await tools.call(name, input ?? {});
    if (tools.ended || this.calls >= this.limit) this.onOver?.();
    return { status: 200, text: r.text + (this.calls >= this.limit && !tools.ended ? '\n\nThat was the last game command of this wake-up: the turn is over.' : ''), ...(r.isError ? { isError: true } : {}) };
  }
}

/** Every faction's slot, and the HTTP handler that serves them. */
export class TurnDoor {
  private slots = new Map<string, DoorSlot>();

  /** A new faction's way in, with the token it will be given (or a fresh one). */
  slot(token?: string): DoorSlot { const s = new DoorSlot(token); this.slots.set(s.token, s); return s; }

  /**
   * POST /call {name, input} -> the tool's text. GET /tools -> the definitions of the latest turn. GET /rules -> the
   * rulebook. All need
   * `Authorization: Bearer <slot token>`. Answers JSON: { text, isError? } or { tools }.
   */
  handler(): (req: http.IncomingMessage, res: http.ServerResponse) => void {
    return (req, res) => {
      const send = (status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
      const slot = this.slots.get(String(req.headers.authorization ?? '').replace(/^Bearer /, ''));
      if (!slot) { req.resume(); send(401, { text: 'unknown faction token', isError: true }); return; }
      const path = (req.url ?? '').split('?')[0];
      if (req.method === 'GET' && path === '/tools') { req.resume(); send(200, { tools: slot.defs() }); return; }
      if (req.method === 'GET' && path === '/rules') { req.resume(); send(200, { text: slot.rulebook || 'The rules arrive with your first wake-up.' }); return; }
      if (req.method !== 'POST' || path !== '/call') { req.resume(); send(404, { text: 'POST /call or GET /tools', isError: true }); return; }
      const chunks: Buffer[] = [];
      let size = 0;
      req.on('data', (c: Buffer) => { size += c.length; if (size <= 1 << 20) chunks.push(c); });
      req.on('end', () => {
        if (size > 1 << 20) { send(413, { text: 'request too large', isError: true }); return; }
        let body: { name?: unknown; input?: unknown };
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { send(400, { text: 'the request was not JSON', isError: true }); return; }
        slot.call(body.name, body.input).then(
          (r) => send(r.status, { text: r.text, ...(r.isError ? { isError: true } : {}) }),
          (e) => send(500, { text: `game error: ${(e as Error).message}`, isError: true }),
        );
      });
    };
  }
}
