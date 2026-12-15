// The match of the day as a fight card: the two sides face each other, each with a robot its model designed (from its
// repository's main branch, so the look it fields now), its name, its place in the standings and whether it won.
import { fleetPath, type MatchInfo } from '../../../src/server/api';
import type { Fleet } from '../../../src/harness/repo';
import { FACTION_COLOURS } from '../../../src/palette';
import { ROUTES, type ModelRating } from './api';
import { cssColour, h } from './dom';
import { standingPlaces } from './format';
import { modelLabel } from './names';

/** A side's word under its name: the result, as a card shows it. */
export function sideOutcome(place: number | null | undefined, places: readonly (number | null | undefined)[]): 'Won' | 'Lost' | 'Drew' | '' {
  if (typeof place !== 'number' || places.some((p) => typeof p !== 'number')) return '';
  const winners = places.filter((p) => p === 0).length;
  if (winners === places.length) return 'Drew';
  return place === 0 ? 'Won' : 'Lost';
}

type FleetDesign = Fleet['designs'][number];

/** The robot to stand for a side: its first armed bot design (a fighter reads as a fighter), else its first bot. */
export function championOf(designs: readonly FleetDesign[]): FleetDesign | null {
  const bots = designs.filter((d) => d.kind === 'bot');
  return bots.find((d) => (d.parts?.weapon ?? 0) > 0) ?? bots[0] ?? null;
}

/** "#2 · 1534" ("=2 · 1534" for a shared place) for a rated model, "Unranked · 1490" for an unranked one, '' for neither. */
export function standingText(model: string, ranked: readonly ModelRating[], unranked: readonly ModelRating[]): string {
  const i = ranked.findIndex((r) => r.model === model);
  if (i >= 0) {
    const place = standingPlaces(ranked.map((r) => r.rating))[i];
    return `${place.startsWith('=') ? place : `#${place}`} · ${ranked[i].rating}`;
  }
  const j = unranked.findIndex((r) => r.model === model);
  return j >= 0 ? `Unranked · ${unranked[j].rating}` : '';
}

/** The card: a side, "vs", the other side. Robots arrive when their fleets load; a side without one keeps its colour. */
export function versusCard(m: MatchInfo, ratings: Promise<{ models: ModelRating[]; unranked: ModelRating[] } | null>): HTMLElement {
  const factions = Array.isArray(m.factions) ? m.factions : [];
  const places = factions.map((f) => f.place);
  const sides = factions.map((f, i) => {
    const model = f.model && f.model !== 'scripted' ? String(f.model) : null;
    const name = model ? modelLabel(model) : String(f.name);
    const outcome = sideOutcome(f.place, places);
    const colour = FACTION_COLOURS[i % FACTION_COLOURS.length];
    const bot = h('span', { class: 'bot', 'aria-hidden': 'true' });
    const rank = h('span', { class: 'rank' });
    const card = h(model ? 'a' : 'div', { class: `fighter ${outcome.toLowerCase()}`, href: model ? ROUTES.model(model) : null },
      bot, h('b', { class: 'who' }, name), h('span', { class: 'line' }, outcome ? h('span', { class: 'outcome' }, outcome) : '', rank));
    card.style.setProperty('--team', cssColour(colour));
    if (model) {
      void ratings.then((r) => { if (r) rank.textContent = standingText(model, r.models, r.unranked); });
      void champion(model, colour).then((c) => { if (c) bot.replaceChildren(c); });
    }
    return card;
  });
  const out = h('div', { class: 'vs' });
  sides.forEach((s, i) => { if (i) out.append(h('span', { class: 'v', 'aria-hidden': 'true' }, 'vs')); out.append(s); });
  return out;
}

async function champion(model: string, team: number): Promise<HTMLCanvasElement | null> {
  try {
    const res = await fetch(fleetPath(model), { headers: { accept: 'application/json' } });
    if (!res.ok) return null;
    const fleet = (await res.json()) as Fleet;
    const d = championOf(fleet.designs ?? []);
    if (!d) return null;
    const { portrait } = await import('./portrait');
    return portrait(d.look, d.parts, fleet.livery, team, 96, '');
  } catch { return null; }
}
