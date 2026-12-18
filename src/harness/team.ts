// A team's seat in a match: the game's side of `orewar wait`. A team is a person and whatever agent they bring,
// playing from their own machine with the `orewar` kit (the centaur arena: docs/decisions-centaur.md). The game sees
// only the team. Its agent is no harness of ours to send a prompt to, so the turn is turned round: each wake-up's
// report waits here until the team's `orewar wait` collects it, the team acts with `orewar` commands through the
// door while its turn is open, and its next `orewar wait` ends the turn and holds until the wake-up after.
//
// The team's clock is the match's (HARNESS.matchMs, kept by src/harness/outside.ts): it runs from the wake-up until
// the turn ends, whether or not anyone has collected the report. A turn in which nothing is heard from the team for
// its keepalive is ended for it, and its bots play on by their programs.
import { HARNESS } from '../config';
import type { DoorSlot } from './door';
import { duration } from './observe';
import type { HarnessTurn, OutsideHarness } from './outside';

/** `POST /wait`, as `orewar wait` sends it. */
export interface WaitRequest {
  /** The newest turn whose report this team has read (0: none). A turn it has read is ended by asking for the next. */
  seen?: number;
  /** Ticks until the wake-up after the one being ended, as end_turn takes it. Left out: as it was last set. */
  next_wake?: number;
  /** Minutes of silence that end a turn, from now on (HARNESS.team: 1 to 30, 5 unless set). */
  keepalive?: number;
  /** Seconds to hold the request before answering "nothing yet" (at most HARNESS.team.holdMs). */
  hold?: number;
  /** For spectators, once the match is over: why the team did what it did this turn (`orewar wait --note`). Kept with
   *  the turn being ended, as its agent's words; at most HARNESS.team.noteChars. */
  note?: string;
}
/** What `POST /wait` answers: exactly one of a turn's report, `over`, `waiting` or `error`. */
export interface WaitReply {
  /** The team is awake: the turn's number (counted from 1) and its report. Its clock has run since the wake-up. */
  turn?: number; report?: string;
  /** The match is over: what to tell the team. */
  over?: string;
  /** Nothing yet: ask again. */
  waiting?: true;
  /** The turn in hand could not be ended as asked (a next_wake out of range): it is still open. */
  error?: string;
  /** With a report: this turn is the team's debrief, after the match. */
  debrief?: true;
  /** With `waiting`: what is being waited for. With a report: what became of the turn before, when the game ended it
   *  for the team (silence, its time spent). */
  text?: string;
  /** Minutes of silence that end the turn in hand. */
  keepalive?: number;
  /** With `waiting`, from a server that did not hold the request (before the match, there is no game to hold it):
   *  seconds to leave before asking again. */
  retry?: number;
}
/** One game command as the replay keeps it for a team's wake-up (the shape of the scripted agent's tool log, which
 *  the viewer's agent feed reads); or the team's note to spectators, as its agent's words. */
type Logged = { name: string; input: unknown; result: string; isError?: true } | { role: 'assistant'; content: { type: 'text'; text: string }[] };

/** A note for spectators as it is kept: control characters out, cut to HARNESS.team.noteChars. */
export function spectatorNote(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, HARNESS.team.noteChars);
}

const LOG_INPUT_CHARS = 4_000, LOG_RESULT_CHARS = 20_000;
const cut = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}\n… (${text.length - max} more characters, cut from the record)` : text);
/** A command's arguments for the record: long texts (a design's source, which the replay holds in full anyway) cut. */
function brief(input: unknown): unknown {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return input;
  return Object.fromEntries(Object.entries(input).map(([k, v]) => [k, typeof v === 'string' ? cut(v, LOG_INPUT_CHARS) : v]));
}

/** The keepalive a team asked for, in ms, within the bounds; the default for anything that is not a number of minutes. */
export function keepaliveMs(minutes: unknown): number {
  const T = HARNESS.team;
  if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes <= 0) return T.keepaliveMs;
  return Math.min(T.keepaliveMaxMs, Math.max(T.keepaliveMinMs, Math.round(minutes * 60_000)));
}

export interface TeamSeatOptions {
  /** How long a `wait` request is held at most. Default: HARNESS.team.holdMs. */
  holdMs?: number;
  /** The keepalive until the team sets one. Default: HARNESS.team.keepaliveMs. */
  keepaliveMs?: number;
  /** Called whenever the turn opens or ends, the team is heard from, or its keepalive is set: for its viewer's clock. */
  onClock?: () => void;
}
/** Where the team's turn stands, for its viewer (src/server/team-feed.ts). */
export interface SeatClock { turn: number; awake: boolean; openedAt: number | null; keepaliveMs: number; heardAt: number | null }

export class TeamSeat implements OutsideHarness {
  /** Turns begun so far: the number of the newest. */
  turns = 0;
  private open: { no: number; report: string; log: Logged[]; end: (note?: string) => void } | null = null;
  /** Why the game ended a turn for the team, said with its next report (or while it waits, when there is none to come). */
  private ended: { no: number; text: string } | null = null;
  private result: string | null = null;
  private waiters = new Set<() => void>();
  private watchdog: ReturnType<typeof setTimeout> | undefined;
  private keepalive: number;
  private holdMs: number;
  private openedAt: number | null = null;
  private heardAt: number | null = null;
  private onClock: () => void;

  constructor(private slot: DoorSlot, o: TeamSeatOptions = {}) {
    this.keepalive = o.keepaliveMs ?? HARNESS.team.keepaliveMs;
    this.holdMs = o.holdMs ?? HARNESS.team.holdMs;
    this.onClock = o.onClock ?? (() => {});
    slot.seat = this;
  }

  clock(): SeatClock { return { turn: this.turns, awake: this.open !== null, openedAt: this.openedAt, keepaliveMs: this.keepalive, heardAt: this.heardAt }; }

  /** The match is over and its turns are its debrief: one ends without end_turn (there is no game to tell). */
  debriefing = false;

  /** Whether the team is awake: a turn of its is open. */
  get awake(): boolean { return this.open !== null; }

  /** One wake-up: its report is there to be collected until the turn ends. Resolves when the team ends the turn
   *  (`orewar wait`), when the game does (`signal`: its commands or its time are spent), or when the team has been
   *  silent for its keepalive. Never rejects: a silent team has lost a turn, not failed. */
  turn(prompt: string, signal: AbortSignal): Promise<HarnessTurn> {
    return new Promise((resolve) => {
      const no = ++this.turns, log: Logged[] = [];
      const onAbort = (): void => {
        if (signal.reason === 'time') this.ended = { no, text: 'Your time for this match is spent: you are woken no more, and your bots play on by their programs.' };
        end();
      };
      const end = (note?: string): void => {
        if (this.open?.no !== no) return;
        this.open = null;
        this.openedAt = null;
        clearTimeout(this.watchdog);
        signal.removeEventListener('abort', onAbort);
        resolve({ transcript: [...log, ...(note ? [{ role: 'system', content: [{ type: 'text', text: note }] }] : [])] });
        this.notify();
        this.onClock();
      };
      this.open = { no, report: prompt, log, end };
      this.openedAt = Date.now();
      if (signal.aborted) { onAbort(); return; }
      signal.addEventListener('abort', onAbort, { once: true });
      this.heard();
      this.notify();
    });
  }

  /** The team was heard from (a game command, `orewar ping`, a wait): its keepalive starts again. */
  heard(): void {
    clearTimeout(this.watchdog);
    const turn = this.open;
    if (!turn) return;
    this.heardAt = Date.now();
    this.onClock();
    this.watchdog = setTimeout(() => {
      if (this.open !== turn) return;
      const silent = duration(this.keepalive);
      this.ended = { no: turn.no, text: `Your last turn was ended for you: nothing was heard from you for ${silent}. While you think, \`orewar ping\` keeps a turn open; \`orewar wait --keepalive <minutes>\` sets how long silence may last.` };
      turn.end(`turn ended: nothing heard from the team for ${silent}`);
    }, this.keepalive);
    this.watchdog.unref?.();
  }

  /** A game command the team ran this turn, for the replay's record of the wake-up. */
  record(name: string, input: unknown, result: string, isError: boolean): void {
    this.open?.log.push({ name, input: brief(input), result: cut(result, LOG_RESULT_CHARS), ...(isError ? { isError: true } : {}) });
  }

  /** `orewar ping`: what it is told. */
  ping(): string {
    return this.open
      ? `heard: your turn stays open through ${duration(this.keepalive)} of silence from now. Your match clock is running.`
      : this.result !== null ? 'heard: the match is over.' : 'heard: no turn of yours is open. `orewar wait` holds until your next wake-up.';
  }

  /** The match is over: every wait from now on is told so, and a turn still open (a match that failed under it) ends. */
  finish(text: string): void {
    this.result = text;
    this.open?.end();
    this.notify();
  }

  /**
   * `orewar wait`. A team that has read the turn in hand (`seen`) ends it by asking for the next; one that has not
   * (its first wait of the turn, or a wait whose answer never arrived) is given it again and nothing is ended. Then
   * the request is held until there is a newer turn, the match is over, or `hold` seconds have passed. `gone`: the
   * request was dropped.
   */
  async wait(req: WaitRequest, gone?: AbortSignal): Promise<WaitReply> {
    const seen = typeof req.seen === 'number' && Number.isInteger(req.seen) && req.seen >= 0 ? req.seen : 0;
    if (req.keepalive !== undefined) { this.keepalive = keepaliveMs(req.keepalive); this.onClock(); }
    this.heard();
    if (this.open && this.open.no <= seen) {
      const turn = this.open;
      const note = typeof req.note === 'string' ? spectatorNote(req.note) : '';
      // The note goes in before the end_turn it came with (which ends the turn, and with it the turn's record), as a
      // model's words come before its last call; it is taken out again if the turn is not ended after all.
      const said = note ? { role: 'assistant' as const, content: [{ type: 'text' as const, text: note }] } : null;
      if (said) turn.log.push(said);
      if (!this.debriefing) {
        const r = await this.slot.call('end_turn', req.next_wake === undefined ? {} : { next_wake: req.next_wake });
        // Refused as it stands (a next_wake out of range): the turn is still open, and the team is told why.
        if (r.status === 200 && r.isError) { if (said) turn.log.splice(turn.log.indexOf(said), 1); return { error: r.text }; }
      }
      turn.end();
    }
    const until = Date.now() + Math.min(this.holdMs, typeof req.hold === 'number' && req.hold >= 0 ? req.hold * 1000 : this.holdMs);
    for (;;) {
      const before = this.ended && this.ended.no >= seen ? this.ended.text : undefined;
      if (this.open && this.open.no > seen) return { turn: this.open.no, report: this.open.report, keepalive: this.keepalive / 60_000, ...(before ? { text: before } : {}), ...(this.debriefing ? { debrief: true as const } : {}) };
      if (this.result !== null) return { over: this.result };
      const left = until - Date.now();
      if (left <= 0 || gone?.aborted) return { waiting: true, text: before ?? 'The game is running: no wake-up for you yet.' };
      await new Promise<void>((ok) => {
        const done = (): void => { clearTimeout(timer); this.waiters.delete(done); gone?.removeEventListener('abort', done); ok(); };
        const timer = setTimeout(done, left);
        this.waiters.add(done);
        gone?.addEventListener('abort', done, { once: true });
      });
    }
  }

  private notify(): void { for (const w of [...this.waiters]) w(); }
}
