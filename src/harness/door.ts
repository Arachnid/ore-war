// The door to the game for agents that run outside this process (in a dev box, under a harness of their own).
// They call the same tools the built-in loop calls, over HTTP, through the `orewar` command line. A call is taken
// only while its faction's turn is open, so nothing an agent runs between turns (a script, a loop) can act in the
// game: bots act only through their programs, inside the simulator.
import { randomBytes } from 'node:crypto';
import type http from 'node:http';
import type { ToolDef } from './adapters/types';
import type { Toolbox } from './agent';
import { argProblem, unknownTool, type ToolResult } from './tools';
import { Library } from './library';
import type { RepoFile } from './captured';
import { COMMIT, RepoError, designFromRepo, liveryFromRepo, prepFromRepo, type RepoSnapshot } from './repo';
import { STOP_NOW, STOP_NOW_BOX } from './wakes';

/** A faction's repository, read at one commit. `call` answers a RepoError's message to the agent. */
export type RepoReader = (commit: string) => RepoSnapshot;

/** Tools that change a design other than from the repository: not offered to a faction that plays from one. */
const OFF_THE_RECORD = new Set(['edit_design', 'set_parts', 'set_look']);

/** save_design for a faction whose designs come from its repository. */
const SAVE_FROM_REPO: ToolDef = {
  name: 'save_design',
  description: 'Compile and save a design from your repository into your library for this match, replacing any design of that name: its entry in orewar.json (kind, parts, look, slots for a base, source file) and its source file, as they are at commit `commit` on your match branch. `orewar save_design --name <design>` fills in commit with your branch head, after checking that orewar.json and the source file have no uncommitted changes, and pushes the branch first: only committed, pushed work can play. The design records the commit, the file and its blob hash. Returns compile errors, or the ore cost.',
  schema: { type: 'object', properties: { name: { type: 'string', description: 'the design\'s name in orewar.json' }, commit: { type: 'string', description: 'the full commit id to read it at (filled in by orewar)' } }, required: ['name', 'commit'] },
};

/** set_livery for a faction whose livery comes from its repository. */
const LIVERY_FROM_REPO: ToolDef = {
  name: 'set_livery',
  description: 'Apply your faction\'s colours and base look from your repository: "livery" ({ "primary": "#rrggbb", "accent": "#rrggbb" }) and "baseLook" (a look, 24 rows of 12, see Looks) in orewar.json at commit `commit` on your match branch. With no "livery" your colours stay as they are; with no "baseLook" your base gets the default look. `orewar set_livery` fills in commit with your branch head, after checking orewar.json is committed, and pushes the branch first. Returns what was set, any repairs, and a picture of the base.',
  schema: { type: 'object', properties: { commit: { type: 'string', description: 'the full commit id to read orewar.json at (filled in by orewar)' } }, required: ['commit'] },
};

/** simulate_match for a faction that plays from its repository: the setup it plays as yours is orewar.json at a commit. */
const simulateFromRepo = (d: ToolDef): ToolDef => {
  const schema = d.schema as { properties: Record<string, unknown>; required?: string[] };
  return {
    ...d,
    description: `${d.description} Here "your setup" is your repository's: orewar.json and its source files at commit \`commit\` on your match branch (\`orewar simulate_match\` fills in your branch head, after checking they are all committed, and pushes it), so commit a change before you try it. base, blueprints and opponent_base name designs in that orewar.json.`,
    schema: { ...schema, properties: { ...schema.properties, commit: { type: 'string', description: 'the full commit id to play your setup at (filled in by orewar)' } } },
  };
};

/** `png`: a picture that goes with the text (a look's preview), base64. */
/** `files`: for the agent's repository, which `orewar` writes there. */
export interface DoorReply { status: number; text: string; isError?: boolean; png?: string; files?: RepoFile[] }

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
  /** Where its designs come from, for a faction that plays from its repository. */
  repo: RepoReader | null = null;
  /** A line added to every answer while it is set (unless it gives ''): what a turn outside the match has left, or a
   *  match wake-up's warning that its token budget is low. */
  footer: (() => string) | null = null;

  open(tools: Toolbox, limit: number, onOver?: () => void): void {
    this.tools = tools; this.limit = limit; this.calls = 0; this.onOver = onOver ?? null;
    this.lastDefs = tools.defs();
  }
  close(): void { this.tools = null; this.onOver = null; }
  get isOpen(): boolean { return this.tools !== null; }
  /** The tools of the latest turn (none before the first): what `orewar help` lists. */
  defs(): ToolDef[] {
    if (!this.repo) return this.lastDefs;
    return this.lastDefs.filter((d) => !OFF_THE_RECORD.has(d.name)).map((d) => (d.name === 'save_design' ? SAVE_FROM_REPO : d.name === 'set_livery' ? LIVERY_FROM_REPO : d.name === 'simulate_match' ? simulateFromRepo(d) : d));
  }

  async call(name: unknown, input: unknown): Promise<DoorReply> {
    const tools = this.tools;
    // It once said "keep working on your repository if you like": GLM 5.3 took that to run git after end_turn, and its
    // harness was stopped mid-push (2026-12-15).
    if (!tools) return { status: 409, isError: true, text: 'not your turn: game commands are taken only while you are woken. Your turn is over: stop now, with no more commands of any kind. Your next wake-up comes to you as a new message.' };
    if (tools.ended) return { status: 409, isError: true, text: 'your turn is over (you ended it): stop now, with no more commands. Your next wake-up comes to you as a new message.' };
    if (typeof name !== 'string' || !name) return { status: 400, isError: true, text: 'name the command' };
    if (this.calls >= this.limit) { this.onOver?.(); return { status: 429, isError: true, text: 'not run: the game-command budget for this wake-up is spent. The turn is over.' }; }
    // Arguments that do not fit the command are refused before it is counted, saying what it takes: a wrong guess at
    // an argument's name must not cost a command (Muse spent all 12 of its first wake-up's on them, 2026-12-15).
    const def = this.defs().find((d) => d.name === name);
    const bad = def && argProblem(def, input ?? {}, '--');
    if (bad) return { status: 200, isError: true, text: `not run (not counted): ${bad}` + footerText(this.footer) };
    this.calls++;
    const r = this.repo ? await this.fromRepo(tools, this.repo, name, input ?? {}) : await tools.call(name, input ?? {});
    if (tools.ended || this.calls >= this.limit) this.onOver?.();
    const text = name === 'end_turn' ? r.text.replace(STOP_NOW, STOP_NOW_BOX) : r.text;
    return { status: 200, text: text + (this.calls >= this.limit && !tools.ended ? '\n\nThat was the last game command of this wake-up: the turn is over.' : '') + footerText(this.footer), ...(r.isError ? { isError: true } : {}), ...(r.png ? { png: Buffer.from(r.png).toString('base64') } : {}), ...(r.files?.length ? { files: r.files } : {}) };
  }

  /** A call from a faction that plays from its repository: designs are read from a commit, never sent as text. */
  private async fromRepo(tools: Toolbox, repo: RepoReader, name: string, input: unknown): Promise<ToolResult> {
    if (OFF_THE_RECORD.has(name)) return { isError: true, text: `"${name}" is not used here: your designs come from your repository. Change orewar.json or the source file, commit, and run save_design.` };
    if (name === 'simulate_match') return this.simulate(tools, repo, input);
    if (name === 'set_livery') return this.livery(tools, repo, input);
    if (name !== 'save_design') {
      const r = await tools.call(name, input);
      // A command there is not is answered with the commands there are here: the game's own list has those above.
      return r.isError && r.text.startsWith('unknown tool "') ? { isError: true, text: unknownTool(name, this.defs().map((d) => d.name)) } : r;
    }
    const a = (input ?? {}) as Record<string, unknown>;
    if (typeof a.name !== 'string' || !a.name) return { isError: true, text: 'not saved: name the design' };
    if (typeof a.commit !== 'string' || !COMMIT.test(a.commit)) return { isError: true, text: 'not saved: commit must be a full commit id (40 hex digits); `orewar save_design --name <design>` fills it in' };
    let d;
    try { d = await designFromRepo(repo(a.commit), a.name); } catch (e) {
      return { isError: true, text: `not saved: ${e instanceof RepoError ? e.message : `the repository could not be read: ${(e as Error).message}`}` };
    }
    // A design saved with no look in orewar.json gets the default look, whatever it had before: the file is the record.
    const r = await tools.call('save_design', { name: d.name, kind: d.kind, source: d.source, ...(d.kind === 'bot' ? { parts: d.parts, look: d.look ?? null } : { slots: d.slots ?? [] }) }, { origin: d.origin });
    return r.isError ? r : { text: `${d.origin.path} at ${d.origin.commit.slice(0, 12)}: ${r.text}`, ...(r.png ? { png: r.png } : {}) };
  }

  /** set_livery with the livery and base look in orewar.json at a commit. */
  private async livery(tools: Toolbox, repo: RepoReader, input: unknown): Promise<{ text: string; isError?: boolean; png?: Uint8Array }> {
    const a = (input ?? {}) as Record<string, unknown>;
    if (typeof a.commit !== 'string' || !COMMIT.test(a.commit)) return { isError: true, text: 'not set: commit must be a full commit id (40 hex digits); `orewar set_livery` fills it in' };
    let l;
    try { l = await liveryFromRepo(repo(a.commit)); } catch (e) {
      return { isError: true, text: `not set: ${e instanceof RepoError ? e.message : `the repository could not be read: ${(e as Error).message}`}` };
    }
    // The file is the record: with no "baseLook" the base goes back to the default look.
    const r = await tools.call('set_livery', { ...(l.livery ? { primary: l.livery.primary, accent: l.livery.accent } : {}), base: l.baseLook ?? null });
    return r.isError ? r : { text: `orewar.json at ${a.commit.slice(0, 12)}: ${r.text}`, ...(r.png ? { png: r.png } : {}) };
  }

  /** simulate_match with the repository's setup at a commit as yours. */
  private async simulate(tools: Toolbox, repo: RepoReader, input: unknown): Promise<{ text: string; isError?: boolean }> {
    const { commit, ...rest } = (input ?? {}) as Record<string, unknown>;
    if (typeof commit !== 'string' || !COMMIT.test(commit)) return { isError: true, text: 'not played: commit must be a full commit id (40 hex digits); `orewar simulate_match` fills it in' };
    let library: Library;
    try { library = await Library.fromFile(await prepFromRepo(repo(commit), 'practice')); } catch (e) {
      return { isError: true, text: `not played: your setup at ${commit.slice(0, 12)} cannot be used: ${e instanceof RepoError ? e.message : (e as Error).message}` };
    }
    const r = await tools.call('simulate_match', rest, { library });
    return r.isError ? r : { text: `Your setup at ${commit.slice(0, 12)}. ${r.text}` };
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
          (r) => send(r.status, { text: r.text, ...(r.isError ? { isError: true } : {}), ...(r.png ? { png: r.png } : {}), ...(r.files ? { files: r.files } : {}) }),
          (e) => send(500, { text: `game error: ${(e as Error).message}`, isError: true }),
        );
      });
    };
  }
}

/** A footer's text as it ends an answer: nothing when there is none, or it has nothing to say this time. */
const footerText = (footer: (() => string) | null): string => { const t = footer?.() ?? ''; return t ? `\n\n${t}` : ''; };
