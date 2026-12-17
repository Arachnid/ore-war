// A team's own viewer of its match while it is played, as its side knows it: the page at /c/<code>/team#<key>, the
// key from `orewar view`. Nothing of the other side that the side has not seen ever reaches the page: the server cuts
// the match down (src/replay/team-view.ts) and sends what is left, with the side's sight after each tick. The viewer
// draws it as it draws any match as one faction knew it, except that the sight comes from the server, since the page
// has too little of the match to work it out (there is no re-simulation here).
import { b64decode, type HeaderLine, type ReplayLine } from '../../src/replay/format';
import type { ResimPart } from '../../src/replay/resim';
import { SightBook, type SightLine, type TeamLine } from '../../src/replay/team-view';
import { challengeApiPath, teamViewApiPath, type ChallengeInfo } from '../../src/server/api';
import type { TeamClock, TeamEvent, TeamViewReply } from '../../src/server/team-feed';
import type { FactionSight, Inspection, ResimSource, ResimStatus } from './resim-client';
import { Source } from './live';

/** How long a read is held at the server while there is nothing new, in seconds. */
const HOLD_S = 25;
/** A view key: what follows the `#`. */
export const KEY = /^[0-9a-f]{64}$/;

/** The address of a team's viewer: its challenge's code and its key, or null for any other page. */
export function teamPage(path: string, hash: string): { code: string; key: string } | null {
  const m = /^\/c\/([a-hjkmnp-z2-9]{12})\/team\/?$/.exec(path), key = hash.replace(/^#/, '');
  return m && KEY.test(key) ? { code: m[1], key } : null;
}

/** The side's sight, frame by frame, from the lines the server sent: what the viewer would otherwise re-simulate. */
export class TeamSight implements ResimSource {
  constructor(private book: SightBook) {}
  inspect(): Promise<Inspection | null> { return Promise.resolve(null); }
  factionView(frame: number): Promise<FactionSight> { return Promise.resolve(this.at(frame)); }
  factionViews(frame: number, _faction: number, count: number): Promise<FactionSight[]> {
    return Promise.resolve(Array.from({ length: Math.max(1, Math.min(count, this.book.last - frame + 1)) }, (_, i) => this.at(frame + i)));
  }
  status(): ResimStatus | null { return null; }
  onStatus(): () => void { return () => {}; }
  append(_part: ResimPart): void {}
  /** Before the first sight there is nothing on the side's map: all fog. */
  private at(frame: number): FactionSight {
    return this.book.at(frame) ?? { faction: this.book.faction, frame, tick: frame + 1, width: this.width, height: this.height, known: new Uint8Array(this.width * this.height), visible: new Uint8Array(this.width * this.height), units: [], wrecks: [], ghosts: [], deposits: [] };
  }
  private get width(): number { return (this.book as unknown as { width: number }).width; }
  private get height(): number { return (this.book as unknown as { height: number }).height; }
}

export interface TeamSourceOptions {
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  /** Stands in for the wait between reads after a failure or while waiting. For tests. */
  pause?: (ms: number) => Promise<void>;
}

/** Reads a team's feed: lines (with each tick's sight taken out for `sight`), how the match stands, and its clock. */
export class TeamSource extends Source {
  /** The side the feed is for, once the server has said. */
  faction: number | null = null;
  /** The side's sight so far; made when the header arrives. */
  sight: TeamSight | null = null;
  private book: SightBook | null = null;
  private seq = 0;
  private closed = false;
  private up = false;
  private clocks: ((c: TeamClock) => void)[] = [];
  private waits: ((text: string) => void)[] = [];
  private ends: ((info: { matchUrl?: string; text?: string }) => void)[] = [];

  constructor(private code: string, private key: string, private o: TeamSourceOptions = {}) {
    super();
    setTimeout(() => void this.run(), 0); // not at once: whoever made this has not had the chance to listen yet
  }
  /** The clock now (the last one sent, if any, straight away) and whenever it changes. */
  onClock(cb: (c: TeamClock) => void): void { this.clocks.push(cb); if (this.clock) cb(this.clock); }
  private clock: TeamClock | null = null;
  /** Before the match: what is being waited for. */
  onWaiting(cb: (text: string) => void): void { this.waits.push(cb); }
  /** Nothing more will come: where the finished match is, or why there is none. */
  onEnd(cb: (info: { matchUrl?: string; text?: string }) => void): void { this.ends.push(cb); if (this.ended) cb(this.ended); }
  private ended: { matchUrl?: string; text?: string } | null = null;
  close(): void { this.closed = true; }

  private async run(): Promise<void> {
    const get = this.o.fetch ?? ((u, i) => fetch(u, i)), pause = this.o.pause ?? ((ms) => new Promise<void>((ok) => setTimeout(ok, ms)));
    let failures = 0;
    while (!this.closed) {
      let r: TeamViewReply & { waiting?: string; retry?: number; matchUrl?: string; text?: string; isError?: boolean };
      try {
        const res = await get(`${teamViewApiPath(this.code)}?from=${this.seq}&hold=${HOLD_S}`, { headers: { authorization: `Bearer ${this.key}` }, cache: 'no-store' });
        r = await res.json();
        if (res.status === 401 || res.status === 404) { this.error(r.text ?? 'this link is not a team\'s viewer', true); return; }
        if (!res.ok) throw new Error(r.text ?? String(res.status));
        if (failures || !this.up) { this.up = true; this.connection(true); }
        failures = 0;
      } catch (e) {
        if (++failures === 1) { this.up = false; this.connection(false); this.error(`the server could not be reached: ${(e as Error).message}`); }
        await pause(Math.min(15_000, 1000 * failures));
        continue;
      }
      this.faction = r.faction;
      for (const e of r.events) if (e.seq > this.seq) { this.seq = e.seq; this.take(e); }
      if (r.waiting) { for (const cb of this.waits) cb(r.waiting); await pause((r.retry ?? 3) * 1000); continue; }
      if (r.over && !r.events.length) {
        this.closed = true;
        // The runner, which may have said so first, does not know the match's address: the challenge does.
        let matchUrl = r.matchUrl;
        if (!matchUrl) try { matchUrl = ((await (await get(challengeApiPath(this.code), { cache: 'no-store' })).json()) as ChallengeInfo).matchUrl ?? undefined; } catch { /* the page says it is over, without the link */ }
        this.ended = { ...(matchUrl ? { matchUrl } : {}), ...(r.text ? { text: r.text } : {}) };
        for (const cb of this.ends) cb(this.ended);
        return;
      }
    }
  }

  private take(e: TeamEvent): void {
    if (e.type === 'clock') {
      // The server's times, moved onto this machine's clock: as if the event had been sent just now.
      const skew = Date.now() - e.at, c: TeamClock = { turn: e.turn, awake: e.awake, usedMs: e.usedMs, clockMs: e.clockMs, keepaliveMs: e.keepaliveMs, at: e.at + skew, heardAt: e.heardAt === null ? null : e.heardAt + skew };
      this.clock = c;
      for (const cb of this.clocks) cb(c);
      return;
    }
    if (e.type === 'status') { const { result: _r, ...rest } = e; this.emit({ ...rest, spend: [], spendUsd: 0 }); return; }
    if (e.type === 'error') { this.emit({ seq: e.seq, type: 'error', message: e.message, fatal: false }); return; }
    // The sight of each tick goes to the book before the tick reaches the model, so that it is there when it is drawn.
    const lines: ReplayLine[] = [];
    for (const l of e.lines as TeamLine[]) {
      if (l.k === 'sight') { this.book?.add(l as SightLine); continue; }
      if (l.k === 'header') {
        const h = l as HeaderLine;
        this.book = new SightBook(this.faction ?? 0, h.map.width, h.map.height, b64decode);
        this.sight = new TeamSight(this.book);
      }
      lines.push(l as ReplayLine);
    }
    if (lines.length) this.emit({ seq: e.seq, type: 'lines', lines });
  }
}

/** The team's clock in words, at `now` (this machine's time; the clock's times are on it too, TeamSource): its turn, how long it has been awake, its keepalive and its match time left. */
export function clockText(c: TeamClock, now: number): string {
  const since = Math.max(0, now - c.at), used = c.usedMs + (c.awake ? since : 0), left = Math.max(0, c.clockMs - used);
  const mmss = (ms: number) => { const s = Math.round(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
  if (!c.turn) return `Your clock: ${mmss(left)} of ${mmss(c.clockMs)} left`;
  if (!c.awake) return `Turn ${c.turn} over · the game plays on · your clock: ${mmss(left)} left`;
  const quiet = c.heardAt === null ? 0 : Math.max(0, now - c.heardAt);
  return `Turn ${c.turn} · your agent is awake · keepalive ${mmss(Math.max(0, c.keepaliveMs - quiet))} · your clock: ${mmss(left)} left`;
}
