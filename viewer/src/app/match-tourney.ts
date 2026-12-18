// A tournament game on its match's page: a label before the line above the headline, and a card under the sides
// saying what the game meant for each (its record going in and out, its seed, where it goes next) and, while it is
// undecided, what it decides. A void game says it does not count and links to the game that played it again.
import type { MatchTournament, MatchTournamentPage, MatchTournamentSide, Record4 } from './api';
import { h } from './dom';
import { ordinal } from './format';
import { ROUTES } from './api';

const SVG = 'http://www.w3.org/2000/svg';

/** "2-1", with "+bye" or "+2 byes", and draws as "2-1-1" (wins, losses, draws). */
export function recordText(r: Record4): string {
  const base = r.draws ? `${r.wins}-${r.losses}-${r.draws}` : `${r.wins}-${r.losses}`;
  return r.byes ? `${base} +${r.byes === 1 ? 'bye' : `${r.byes} byes`}` : base;
}

/** The label's words: "Round 3", "Semi-final", "Round 2 · void". */
export const stageText = (e: MatchTournament): string => (e.status === 'void' ? `${e.label} · void` : e.label);

/** What one side's row says: the figure on the right, and the line under it, which ends with its next opponent's
 *  name (`opponent`, a link) when it has one. */
export function sideLines(e: MatchTournament, s: MatchTournamentSide): { figure: string; then: string; opponent: string | null } {
  const next = s.next ? `${s.next.label} v ` : '', opponent = s.next?.opponent ?? null;
  const nextText = s.next ? (opponent ? next : `${s.next.label}: a bye`) : '';
  if (e.stage === 'playoff') {
    const swiss = `${recordText(s.before)} in the Swiss`;
    const outcome = s.champion ? `Won the ${e.tournament.name}` : s.out ? `Out in the ${e.label.toLowerCase()}` : '';
    return { figure: s.seed ? `${ordinal(s.seed)} seed` : recordText(s.before), then: [swiss, outcome].filter(Boolean).join('. ') + (s.next && !s.out ? `. ${nextText}` : ''), opponent: s.out ? null : opponent };
  }
  const figure = s.after ? `${recordText(s.before)} → ${recordText(s.after)}` : recordText(s.before);
  let then = '';
  if (s.seed !== null) {
    const size = e.tournament.playoff;
    then = !size ? `${ordinal(s.seed)} after the Swiss` : s.seed <= size ? `${ordinal(s.seed)} seed` : `${ordinal(s.seed)} in the Swiss, out of the playoffs`;
    if (s.next && (!size || s.seed <= size)) then += `. ${nextText}`;
  } else if (s.next) then = `Next: ${nextText}`;
  else if (!s.after && e.status !== 'done') then = 'Record going in';
  return { figure, then, opponent: s.seed !== null && e.tournament.playoff && s.seed > e.tournament.playoff ? null : opponent };
}

/** The bracket icon the label carries. */
function bracketIcon(): SVGSVGElement {
  const icon = document.createElementNS(SVG, 'svg');
  icon.setAttribute('viewBox', '0 0 14 12'); icon.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', 'M1 1.5h4v3H1zM1 7.5h4v3H1zM5 3h2.5v6H5M7.5 6H13');
  icon.append(path);
  return icon;
}

/** The label before the line above the headline, linking to the tournament. */
export function tourneyChip(e: MatchTournament): HTMLElement {
  return h('a', { class: `tchip${e.status === 'void' ? ' void' : ''}`, href: e.tournament.path, title: `A game of the ${e.tournament.name}` },
    bracketIcon(), e.tournament.name, ' ', h('b', {}, `· ${stageText(e)}`));
}

/** The card under the sides. `colours`: each side's colour by model, as the rows above draw it. */
export function tourneyCard(page: MatchTournamentPage, colours: ReadonlyMap<string, string>): HTMLElement {
  const e = page.entry!, name = (m: string) => page.labels[m] ?? m.split('/').pop() ?? m;
  const head = e.stage === 'swiss' ? `${e.label} of ${e.tournament.rounds}` : e.label;
  const modelLink = (m: string) => h('a', { href: ROUTES.model(m) }, name(m));
  const rows = e.sides.map((s) => {
    const { figure, then, opponent } = sideLines(e, s);
    return h('li', { style: colours.has(s.model) ? `--c:${colours.get(s.model)}` : '' },
      h('span', { class: 'n' }, name(s.model)), h('span', { class: 'rec' }, figure),
      then || opponent ? h('span', { class: 'then' }, then, opponent ? modelLink(opponent) : null) : null);
  });
  let stake: HTMLElement | null = e.stakes ? h('p', { class: 'stake' }, e.stakes) : null;
  if (e.replay) {
    const r = e.replay, again = r.decided && r.matchId
      ? h('a', { href: ROUTES.report(r.matchId) }, r.winner ? `${name(r.winner)} beat ${name(r.winner === r.a ? r.b ?? '' : r.a)}` : `${name(r.a)} drew with ${name(r.b ?? '')}`)
      : r.matchId ? h('a', { href: ROUTES.report(r.matchId) }, 'the replay') : null;
    stake = h('p', { class: 'stake' }, 'This game was void and does not count. ', again ? h('span', {}, r.decided ? 'It was played again: ' : 'It is being played again: ', again, '.') : 'It will be played again.');
  }
  return h('section', { class: 'tcard', 'aria-label': `${e.tournament.name}, ${head}` },
    h('header', {}, h('a', { href: e.tournament.path }, e.tournament.name), h('span', {}, e.status === 'void' ? `${head} · void` : head)),
    rows.length ? h('ul', {}, ...rows) : null, stake,
    h('a', { class: 'foot', href: e.tournament.path }, 'Standings and bracket'));
}
