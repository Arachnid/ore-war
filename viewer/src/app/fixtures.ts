// The admin's fixtures: how they are grouped and named, and the request the "Add a match" form makes.
import type { CreateFixtureBody, Fixture } from '../../../src/server/api';
import { MODEL_ID } from '../../../src/harness/adapters/gateway';
import { FACTION_COLOUR_NAMES } from '../../../src/palette';
import { KNOWN_MODELS, LIMITS } from './request';

/** Who plays, briefly: "a v b" for two sides, a count for more. Model names lose their provider. */
export function fixtureTitle(f: Pick<Fixture, 'factions'>): string {
  const who = f.factions.map((s) => (s.model ? String(s.model).split('/').pop()! : 'scripted'));
  return who.length === 2 ? `${who[0]} v ${who[1]}` : `${who.length}-way: ${who.join(', ')}`;
}

export interface Day { key: string; fixtures: Fixture[] }
const dayKey = (ms: number): string => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

/** The fixtures still to come, by local day, soonest first. */
export function byDay(fixtures: readonly Fixture[]): Day[] {
  const days: Day[] = [];
  for (const f of [...fixtures].filter((x) => x.status === 'scheduled' || x.status === 'starting').sort((a, b) => a.runAt - b.runAt || (a.id < b.id ? -1 : 1))) {
    const key = dayKey(f.runAt), last = days[days.length - 1];
    if (last?.key === key) last.fixtures.push(f); else days.push({ key, fixtures: [f] });
  }
  return days;
}
/** Those that are over, one way or another, latest first. */
export const past = (fixtures: readonly Fixture[]): Fixture[] =>
  fixtures.filter((f) => f.status !== 'scheduled' && f.status !== 'starting').sort((a, b) => b.runAt - a.runAt);

export interface FixtureForm { when: string; map: string; ticks: string; commentary: string; sides: string[] }
export type FixtureField = 'when' | 'map' | 'ticks' | 'commentary' | 'sides';
export const MAX_AHEAD_DAYS = 90;

/** The request for the form as filled in, or what is wrong with each field. `when` is a datetime-local value, read as local time. */
export function buildFixture(form: FixtureForm, now: number, mapSites?: number): { body: CreateFixtureBody } | { errors: Partial<Record<FixtureField, string>> } {
  const errors: Partial<Record<FixtureField, string>> = {};
  const runAt = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(form.when) ? new Date(form.when).getTime() : NaN;
  if (Number.isNaN(runAt)) errors.when = 'Say when it starts.';
  else if (runAt < now - 60_000) errors.when = 'That time has passed.';
  else if (runAt > now + MAX_AHEAD_DAYS * 86_400_000) errors.when = `At most ${MAX_AHEAD_DAYS} days ahead.`;
  if (!form.map) errors.map = 'Choose a map.';

  const ticksText = form.ticks.trim(), ticks = /^\d{1,6}$/.test(ticksText) ? Number(ticksText) : null;
  if (ticksText && (ticks === null || ticks < LIMITS.minTicks || ticks > LIMITS.maxTicks)) errors.ticks = `A whole number from ${LIMITS.minTicks} to ${LIMITS.maxTicks}, or blank.`;

  const example = KNOWN_MODELS[0];
  const badModel = (m: string): boolean => m.length > LIMITS.modelChars || !MODEL_ID.test(m);
  const sides = form.sides.map((s) => s.trim());
  if (sides.length < LIMITS.minFactions) errors.sides = `A match needs at least ${LIMITS.minFactions} sides.`;
  else if (mapSites !== undefined && sides.length > mapSites) errors.sides = `This map has room for ${mapSites} sides.`;
  else if (sides.some((m) => m && badModel(m))) errors.sides = `Use each model's name in Cloudflare's catalogue, which has the provider first, for example ${example}.`;
  else if (sides.some((m, i) => m && sides.indexOf(m) !== i)) errors.sides = 'A model plays one side: it has one dev box and one repository.';
  const commentary = form.commentary.trim();
  if (commentary && badModel(commentary)) errors.commentary = `Use the model's name in Cloudflare's catalogue, for example ${example}.`;

  if (Object.keys(errors).length) return { errors };
  const body: CreateFixtureBody = {
    runAt,
    match: {
      map: form.map,
      factions: sides.map((model, i) => {
        const name = FACTION_COLOUR_NAMES[i] ?? `faction-${i + 1}`;
        return model ? { name, adapter: 'devbox' as const, model } : { name, adapter: 'scripted' as const };
      }),
    },
  };
  if (ticks !== null && ticksText) body.match.rules = { tickCap: ticks };
  if (commentary) body.match.commentary = { model: commentary };
  return { body };
}
