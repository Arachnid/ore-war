// What the tournament pages share: the crown, times and dates in the reader's own time zone, a tournament's status tag,
// and a game's card. The format itself is src/server/tournament.ts.
import { ROUTES, type Slot, type StandingRow, type TournamentGame, type TournamentPlace, type TournamentSummary } from './api';
import { h } from './dom';
import { ordinal } from './format';

const SVG = 'http://www.w3.org/2000/svg';

/** The winner's crown: amber, outlined, beside a name. */
export function crown(): SVGSVGElement {
  const icon = document.createElementNS(SVG, 'svg');
  icon.setAttribute('viewBox', '0 0 18 14'); icon.setAttribute('width', '18'); icon.setAttribute('height', '14');
  icon.setAttribute('aria-hidden', 'true'); icon.setAttribute('class', 'crown');
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', 'M1 13h16L15.5 4l-3.5 4L9 1 6 8 2.5 4z');
  icon.append(path);
  return icon;
}

const DAY = 86_400_000;
const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const dayMonth = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
const shortDay = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const startOfDay = (ms: number): number => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };

/** "today 7:00 PM", "tomorrow 9:00 AM", "Mon 4 Jan, 9:00 AM". */
export function whenText(ms: number, now = Date.now()): string {
  const days = Math.round((startOfDay(ms) - startOfDay(now)) / DAY);
  const at = time.format(ms);
  return days === 0 ? `today ${at}` : days === 1 ? `tomorrow ${at}` : `${dayMonth.format(ms)}, ${at}`;
}
export const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** "Dec 14 – 15", "Nov 30 – Dec 2", "Jan 18 –" (not finished). */
export function datesText(t: Pick<TournamentSummary, 'startAt' | 'finished'>): string {
  const from = shortDay.format(t.startAt);
  if (t.finished === null) return `${from} –`;
  const to = shortDay.format(t.finished);
  if (to === from) return from;
  const [fm, tm] = [new Date(t.startAt).getMonth(), new Date(t.finished).getMonth()];
  return `${from} – ${fm === tm ? new Date(t.finished).getDate() : to}`;
}

/** A tournament's name without its series' name: "Dec 2026", "Dec 2026 II". */
export const instanceName = (t: Pick<TournamentSummary, 'name' | 'series'>): string =>
  t.name.startsWith(`${t.series.name} `) ? t.name.slice(t.series.name.length + 1) : t.name;

/** The tag by a tournament's name: what it is doing now. `live` when it is under way. */
export function statusTag(t: Pick<TournamentSummary, 'status' | 'next'>): { text: string; live: boolean } {
  if (t.status === 'running') return { text: t.next?.stage === 'playoff' ? '● Playoffs' : t.next ? `● ${t.next.label}` : '● Under way', live: true };
  return { text: t.status === 'scheduled' ? 'Scheduled' : t.status === 'paused' ? 'Paused' : t.status === 'done' ? 'Finished' : 'Cancelled', live: false };
}

/** The words for a model's place: "Winner", "Runner-up", "3rd", "Shared 3rd". */
export function placeText(place: number | null, shared = false): string {
  if (place === null) return '';
  if (place === 1) return 'Winner';
  if (place === 2 && !shared) return 'Runner-up';
  return `${shared ? 'Shared ' : ''}${ordinal(place)}`;
}

export type Name = (model: string) => string;

/** One game as a card: its two sides, the winner ticked, and a line on what happened. Links to its match when it has one.
 *  `at` is when a game still to come is expected to start (its slot in `upcoming`). Every card has the same shape, two
 *  sides and one line, so the cards of a round line up whatever they hold. */
export function gameCard(g: TournamentGame, name: Name, seeds?: Map<string, number>, at?: number): HTMLElement {
  const seed = (m: string | null) => (seeds && m && seeds.has(m) ? h('span', { class: 'seed' }, ` (${seeds.get(m)})`) : null);
  const side = (m: string | null) => {
    if (m === null) return h('div', { class: 'l' }, 'Bye');
    const done = g.status === 'done' || g.status === 'dropped';
    const won = done && g.winner === m && g.b !== null, lost = done && g.winner !== null && g.winner !== m;
    return h('div', { class: won ? 'w' : lost ? 'l' : '' }, h('span', {}, won ? `✓ ${name(m)}` : name(m)), seed(m));
  };
  const why = g.note ?? (g.match?.void ? `Void · ${g.match.void}` : null);
  const expected = at ? `Expected ${whenText(at)}` : null;
  const line = g.b === null ? 'Sits out: counts as a win'
    : g.status === 'live' ? 'Playing now'
    : g.status === 'scheduled' ? g.note ?? 'Starting'
    : g.status === 'waiting' ? [g.note, expected].filter(Boolean).join(' · ') || 'To come'
    : why ?? (g.match?.commentary ? 'Commentary' : g.match?.tagline ?? null);
  const cls = `m ${g.status === 'void' ? 'void' : g.status === 'live' ? 'live' : g.status === 'waiting' || g.status === 'scheduled' ? 'soon' : ''}${g.b === null ? ' bye' : ''}`.trim();
  const body = [side(g.a), side(g.b), h('small', { title: line ?? null }, line ?? '')];
  return g.matchId ? h('a', { class: cls, href: ROUTES.report(g.matchId) }, ...body) : h('div', { class: cls }, ...body);
}

/** A game still to be paired: its round, what decides its sides, and when it should start. */
export function placeholderCard(s: Slot, name: Name): HTMLElement {
  const vs = s.pending?.split(' v ');
  const sides = s.a !== null ? [h('div', {}, name(s.a)), h('div', {}, s.b === null ? 'Bye' : name(s.b))]
    : vs && vs.length === 2 ? vs.map((x) => h('div', { class: 'l' }, `${x} seed`))
    : [h('div', { class: 'l' }, capital(s.pending ?? 'to be paired')), h('div', { class: 'l' })];
  return h('div', { class: 'm soon' }, ...sides, h('small', {}, `Expected ${whenText(s.at)}`));
}

/** The bye in a Swiss round not yet paired, when an odd number of models is left: who sits out is decided with the pairings. */
export function byeCard(round: number): HTMLElement {
  return h('div', { class: 'm soon bye' }, h('div', { class: 'l' }, 'Bye'), h('div', { class: 'l' }, round === 1 ? 'Decided when it starts' : `Decided when round ${round - 1} ends`),
    h('small', {}, 'Sits out: counts as a win'));
}

/** A crown chip for one tournament won, linking to it: "Open Weights Cup Dec 2026". */
export function winChip(t: Pick<TournamentSummary, 'name' | 'path'>): HTMLElement {
  return h('a', { class: 'chip', href: t.path, title: `Won the ${t.name}` }, crown(), t.name);
}
/** The chips for the tournaments a model won, newest first: two, then "×N more" linking to `more` (its page). */
export function winChips(won: readonly Pick<TournamentSummary, 'name' | 'path'>[], more: string): HTMLElement[] {
  const out = won.slice(0, 2).map(winChip);
  if (won.length > 2) out.push(h('a', { class: 'chip more', href: more, title: `${won.length} tournaments won` }, crown(), `×${won.length - 2} more`));
  return out;
}
/** Tournaments won, by model, newest first. */
export function winsByModel(ts: readonly TournamentSummary[]): Map<string, TournamentSummary[]> {
  const out = new Map<string, TournamentSummary[]>();
  for (const t of [...ts].filter((x) => x.status === 'done' && x.winner).sort((a, b) => (b.finished ?? 0) - (a.finished ?? 0))) {
    out.set(t.winner!, [...(out.get(t.winner!) ?? []), t]);
  }
  return out;
}

/** The table's order: by Swiss standing while it runs; once places are known (the playoffs decide the top), by place,
 *  so the winner is never listed below a model it beat in the playoffs. */
export function tableOrder(t: { standings: StandingRow[]; places: TournamentPlace[] }): { row: StandingRow; place: number | null }[] {
  const placeOf = new Map(t.places.map((p) => [p.model, p.place]));
  const rows = t.standings.map((row) => ({ row, place: row.withdrawn ? null : placeOf.get(row.model) ?? null }));
  if (!rows.some((r) => r.place !== null)) return rows;
  const swiss = new Map(t.standings.map((r, i) => [r.model, i]));
  return rows.sort((x, y) => (x.place ?? Infinity) - (y.place ?? Infinity) || swiss.get(x.row.model)! - swiss.get(y.row.model)!);
}
