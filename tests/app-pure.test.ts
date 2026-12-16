// The app pages' pure parts: the request the setup form sends, the map preview, and what the gallery prints.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { cutPath, matchPath, notesPath, replayPath, shotsPath } from '../src/server/api';
import { ROUTES, commentateMatch, remakeVideo, createMatch, gatewayMatchCap, matchIdIn, listMatches, listRatings, stopMatch, type MatchInfo, type MatchRequest } from '../viewer/src/app/api';
import { STATS, boxScore, niceTop, statChart, type Box } from '../viewer/src/app/box';
import { liveScore } from '../viewer/src/frame';
import { TEST_ROTATION, modelGroups, nameFromLabel } from '../viewer/src/app/model-choice';
import { defaultFile } from '../viewer/src/app/code';
import type { CodeTree } from '../src/server/api';
import { tableOrder } from '../viewer/src/app/tourney';
import { ratingChart } from '../viewer/src/app/chart';
import { byDay, fixtureTitle, past, runAtOf } from '../viewer/src/app/fixtures';
import { MAX_SEED, makeRandomMap, newSeed, randomOptions, type RandomPick } from '../viewer/src/app/random-map';
import { parseRandomMapName } from '../src/sim/mapgen';
import { championOf, sideOutcome, standingText } from '../viewer/src/app/versus';
import { buildPlayer, endpointOf, guessPlayer, playable, type Player } from '../viewer/src/app/players';
import { baseUrlOf, buildEndpoint, customModel, slugFrom } from '../viewer/src/app/endpoints';
import type { Fixture } from '../src/server/api';
import { commentaryComing, hasCommentary, wrappingUp, matchClock, whenNext, matchDate, matchOfTheDay, featureWeight, FEATURE_HALF_LIFE_HOURS, FEATURE_UNSCORED, ordinal, placeLabel, placeLabels, resultDetail, standingPlaces, resultWords, spendLabel, spendPerMatch, spendTotal, durationText, interestText, storyParagraphs, lengthLabel, mapLabel, tokensText } from '../viewer/src/app/format';
import { FOREST, GROUND, ROCK, WATER, describeMap, mapFacts, mapPreview, type MapFile } from '../viewer/src/app/mapdata';
import { KNOWN_MODELS, LIMITS, buildRequest, validate, type FactionForm, type MatchForm } from '../viewer/src/app/request';
import { forgetStopToken, saveStopToken, stopTokenFor } from '../viewer/src/app/stop-token';
import { mapsIndex, rootLinks, rulesFile } from '../viewer/vite.config';
import { partTiles } from '../viewer/src/app/parts';
import { highlight, highlightLines, highlightable } from '../viewer/src/app/highlight';
import { ICONS, SAMPLE_BOTS } from '../viewer/src/app/icon-looks';
import { iconFiles, trim } from '../viewer/vite.config';
import { repairLook } from '../src/look/repair';
import { blocks, exampleParts, slug } from '../viewer/src/app/rulebook';
import { gameRules, setupRulebook } from '../src/harness/prompt';
import { PART_NAMES, RULES } from '../src/config';
import { learnModelNames, modelLabel, plainSideName, sideNames, tidyModelId } from '../viewer/src/app/names';

const root = join(__dirname, '..');
const maps: MapFile[] = JSON.parse(mapsIndex(join(root, 'maps'))).maps;
const faction = (over: Partial<FactionForm> = {}): FactionForm => ({ name: 'red', adapter: 'scripted', model: '', vision: false, ...over });
const form = (over: Partial<MatchForm> = {}): MatchForm => ({ map: 'faultline', seed: '', tickCap: '3000', spendCapUsd: '5', factions: [faction(), faction({ name: 'blue' })], ...over });
const fields = (f: MatchForm) => validate(f, maps).map((e) => e.field);

describe('place labels', () => {
  it('writes ordinals', () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 101, 111].map(ordinal)).toEqual(['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '23rd', '101st', '111th']);
  });
  it('counts places from 0, as the API does, and marks a shared place with =', () => {
    expect(placeLabels([0, 1])).toEqual(['1st', '2nd']);
    expect(placeLabels([0, 0])).toEqual(['1st=', '1st=']);
    expect(placeLabels([1, 3, 0, 1])).toEqual(['2nd=', '4th', '1st', '2nd=']);
  });
  it('shows equal ratings in the standings as a shared place, and the next place after them', () => {
    expect(standingPlaces([1200, 1138, 1100])).toEqual(['1', '2', '3']);
    expect(standingPlaces([1138, 1138, 1138, 1020])).toEqual(['=1', '=1', '=1', '4']);
    expect(standingPlaces([1300, 1138, 1138])).toEqual(['1', '=2', '=2']);
    expect(standingPlaces([])).toEqual([]);
  });
  it('is empty for a faction with no place', () => {
    expect(placeLabels([undefined, null, -1, 1.5])).toEqual(['', '', '', '']);
    expect(placeLabel(0, [0, null])).toBe('1st');
  });
});

describe('gallery figures', () => {
  const usage = { calls: 1, input: 1, cacheRead: 0, cacheWrite: 0, output: 1 };
  const spend = (...usd: (number | null)[]) => usd.map((v, i) => ({ name: `f${i}`, model: 'm', usage, usd: v }));
  it('adds up the factions\' spend', () => {
    expect(spendTotal(spend(1, 2.5))).toEqual({ usd: 3.5, partial: false });
    expect(spendTotal(spend(1, null))).toEqual({ usd: 1, partial: true });
    expect(spendTotal(spend(0, 0))).toEqual({ usd: 0, partial: false });
    expect(spendTotal(spend(0.72, -0.09))).toEqual({ usd: 0.72, partial: true }); // a miscount below nothing is not taken off
    expect(spendTotal(undefined).usd).toBeNull();
    expect(spendTotal(null).usd).toBeNull();
    expect(spendTotal(spend(null)).usd).toBeNull();
    expect(spendTotal(spend(NaN)).usd).toBeNull();
  });
  it('prints what a model spends per match', () => {
    expect([tokensText(950), tokensText(12_400), tokensText(1_430_000)]).toEqual(['950', '12k', '1.4M']);
    expect(spendPerMatch({ matches: 4, calls: 190, input: 8_400_000, output: 72_000, usd: 4.92, priced: 4 })).toEqual({ calls: '48', tokens: '2.1M in · 18k out', cost: '$1.23', time: '–' });
    expect(spendPerMatch({ matches: 4, calls: 4, input: 4, output: 4, usd: 0, priced: 0, ms: 3 * 2_520_000, timed: 3 })!.time).toBe('42 min');
    expect([durationText(40_000), durationText(12 * 60_000), durationText(65 * 60_000), durationText(120 * 60_000), durationText(-5)]).toEqual(['40 s', '12 min', '1 h 5 min', '2 h', '0 s']);
    // Only the matches whose cost is known count for the cost.
    expect(spendPerMatch({ matches: 3, calls: 3, input: 3, output: 3, usd: 2, priced: 1 })!.cost).toBe('$2.00');
    expect(spendPerMatch({ matches: 2, calls: 2, input: 2, output: 2, usd: 0, priced: 0 })!.cost).toBe('–');
    expect(spendPerMatch(null)).toBeNull();
    expect(spendPerMatch({ matches: 0, calls: 0, input: 0, output: 0, usd: 0, priced: 0 })).toBeNull();
  });
  it('prints spend, ticks and dates', () => {
    expect(spendLabel(spend(6.42, 2.18))).toBe('$8.60');
    expect(spendLabel(spend(3.05, null))).toBe('$3.05+');
    expect(spendLabel(null)).toBe('–');
    expect(lengthLabel({ ticks: 4312, tickCap: 6000 })).toBe('7:11 of 10:00'); // match time, never ticks
    expect(lengthLabel({ ticks: 600, tickCap: null })).toBe('1:00');
    expect(mapLabel('highlands')).toBe('highlands');
    expect(mapLabel('random-2p-632')).toBe(''); // a generated map's name only says how to make it again
    expect(mapLabel('random-4p-9-frost')).toBe('');
    expect(matchDate({ created: 1765620000000, finished: 1765623600000 })?.getTime()).toBe(1765623600000);
    expect(matchDate({ created: 1765620000000, finished: null })?.getTime()).toBe(1765620000000);
    expect(matchDate({ created: NaN, finished: null })).toBeNull();
  });
});

describe('map picker data', () => {
  it('lists every map in maps/, sorted', () => {
    expect(maps.map((m) => m.name)).toEqual(readdirSync(join(root, 'maps')).map((f) => f.replace('.json', '')).sort());
  });
  it('turns rows into terrain cells', () => {
    const m: MapFile = { name: 't', width: 3, height: 2, rows: ['.#~', '~.^'], deposits: [{ x: 0, y: 0, kind: 'ore', amount: 5 }], sites: [{ x: 0, y: 0 }, { x: 2, y: 1 }] };
    const p = mapPreview(m);
    expect([...p.cells]).toEqual([GROUND, ROCK, WATER, WATER, GROUND, FOREST]);
    expect(p.deposits).toEqual([{ x: 0, y: 0, kind: 'ore' }]);
    expect(p.sites).toEqual(m.sites);
  });
  it('matches the real maps cell for cell', () => {
    for (const m of maps) {
      const p = mapPreview(m);
      const count = (c: string) => m.rows.join('').split(c).length - 1;
      expect(p.cells.length).toBe(m.width * m.height);
      expect(p.cells.filter((c) => c === ROCK).length).toBe(count('#'));
      expect(p.cells.filter((c) => c === WATER).length).toBe(count('~'));
    }
  });
  it('works out the facts', () => {
    const f = mapFacts(maps.find((m) => m.name === 'faultline')!);
    expect(f).toMatchObject({ size: '64 × 44', players: 2, baseDistance: Math.round(Math.hypot(51 - 12, 28 - 15)) });
    const raw = JSON.parse(readFileSync(join(root, 'maps/faultline.json'), 'utf8'));
    expect(f.ore).toBe(raw.deposits.filter((d: any) => d.kind === 'ore').reduce((a: number, d: any) => a + d.amount, 0));
    expect(f.oreDeposits + f.crystalDeposits).toBe(raw.deposits.length);
    expect(mapFacts(maps.find((m) => m.name === 'ridge-four')!)).toMatchObject({ players: 4, baseDistance: 37 });
    expect(mapFacts({ name: 'solo', width: 1, height: 1, rows: ['.'], deposits: [], sites: [{ x: 0, y: 0 }] }).baseDistance).toBeNull();
    expect(describeMap(maps.find((m) => m.name === 'faultline')!)).toMatch(/^faultline: 64 × 44 cells, up to 2 factions, nearest bases 41 cells apart, \d+ ore deposits, \d+ crystal deposits\.$/);
  });
});

describe('setup form validation', () => {
  it('passes a scripted match and a model match', () => {
    expect(validate(form(), maps)).toEqual([]);
    expect(validate(form({ seed: '42', factions: [faction({ adapter: 'devbox', model: 'anthropic/claude-opus-5.5' }), faction({ name: 'blue', adapter: 'devbox', model: 'custom-my-lab/gpt-x' })] }), maps)).toEqual([]);
  });
  it('wants a known map', () => {
    expect(fields(form({ map: '' }))).toEqual(['map']);
    expect(fields(form({ map: 'atlantis' }))).toEqual(['map']);
  });
  it('holds the faction count to the map', () => {
    expect(fields(form({ factions: [faction()] }))).toEqual(['factions']);
    const three = [faction(), faction({ name: 'blue' }), faction({ name: 'amber' })];
    expect(validate(form({ factions: three }), maps)[0]).toEqual({ field: 'factions', message: 'faultline has room for 2 factions; remove 1.' });
    expect(validate(form({ map: 'ridge-four', factions: three }), maps)).toEqual([]);
  });
  it('checks names', () => {
    expect(fields(form({ factions: [faction({ name: ' ' }), faction({ name: 'blue' })] }))).toEqual(['factions.0.name']);
    expect(fields(form({ factions: [faction({ name: 'Red' }), faction({ name: 'red ' })] }))).toEqual(['factions.1.name']);
    expect(fields(form({ factions: [faction({ name: '<b>' }), faction({ name: 'x'.repeat(25) })] }))).toEqual(['factions.0.name', 'factions.1.name']);
    // the runner's own rule: unaccented letters, digits, spaces, _ and -
    expect(fields(form({ factions: [faction({ name: 'Équipe 1' }), faction({ name: 'team.2' })] }))).toEqual(['factions.0.name', 'factions.1.name']);
    expect(fields(form({ factions: [faction({ name: 'Team 1' }), faction({ name: 'team_2-b' })] }))).toEqual([]);
  });
  it('wants a model, by its catalogue name, for a model faction', () => {
    expect(fields(form({ factions: [faction({ adapter: 'devbox' }), faction({ name: 'blue', adapter: 'devbox', model: ' ' })] }))).toEqual(['factions.0.model', 'factions.1.model']);
    expect(fields(form({ factions: [faction({ adapter: 'devbox', model: 'two words/x' }), faction({ name: 'blue', adapter: 'devbox', model: 'claude-opus-5-5' })] }))).toEqual(['factions.0.model', 'factions.1.model']);
    expect(validate(form({ factions: [faction({ adapter: 'devbox', model: 'gpt-x' }), faction({ name: 'blue' })] }), maps)[0].message).toContain(KNOWN_MODELS[0]);
    expect(KNOWN_MODELS).toContain('anthropic/claude-opus-5.5');
    expect(KNOWN_MODELS.every((m) => m.includes('/'))).toBe(true); // the names kept for old replays are not offered
  });
  it('checks the limits', () => {
    for (const bad of ['', 'many', '99', '9001', '3000.5', '-5', '1e3']) expect(fields(form({ tickCap: bad })), bad).toEqual(['tickCap']);
    for (const ok of ['100', '9000', ' 6000 ']) expect(fields(form({ tickCap: ok })), ok).toEqual([]);
    const model = [faction({ adapter: 'devbox', model: 'lab/m' }), faction({ name: 'blue' })];
    for (const bad of ['', '0', '-1', '50.01', '5.555', 'five', '1e2']) expect(fields(form({ factions: model, spendCapUsd: bad })), bad).toEqual(['spendCapUsd']);
    for (const ok of ['0.5', '5', '50', '12.25']) expect(fields(form({ factions: model, spendCapUsd: ok })), ok).toEqual([]);
    expect(fields(form({ spendCapUsd: 'nonsense' }))).toEqual([]); // no model plays, so nothing is spent
    // Held to the gateway's own cap per match, where that is lower.
    const capped = validate(form({ factions: model, spendCapUsd: '12.25' }), maps, { maxSpendUsd: 12 });
    expect(capped.map((e) => e.field)).toEqual(['spendCapUsd']);
    expect(capped[0].message).toMatch(/no more than 12, the AI Gateway's own cap per match, for example 5\./);
    expect(validate(form({ factions: model, spendCapUsd: '12' }), maps, { maxSpendUsd: 12 })).toEqual([]);
    expect(validate(form({ factions: model, spendCapUsd: '50' }), maps, { maxSpendUsd: 80 })).toEqual([]);
    for (const bad of ['-1', '1.5', 'x', '4294967296']) expect(fields(form({ seed: bad })), bad).toEqual(['seed']);
    expect(fields(form({ seed: '4294967295' }))).toEqual([]);
    expect(LIMITS.maxTicks).toBe(9000);
  });
});

describe('the addresses of a commentary', () => {
  it('the cut is the watch page with the shots, and the notes when there are some', () => {
    expect([notesPath('abc'), shotsPath('abc')]).toEqual(['/api/matches/abc/notes', '/api/matches/abc/shots']);
    expect(ROUTES.cut('abc', true)).toBe('/m/abc?shots=%2Fapi%2Fmatches%2Fabc%2Fshots&notes=%2Fapi%2Fmatches%2Fabc%2Fnotes&play=1');
    expect(cutPath('abc', false)).toBe('/m/abc?shots=%2Fapi%2Fmatches%2Fabc%2Fshots&play=1');
  });
});

describe('a commentary on the setup form', () => {
  const commentary = (over: object = {}) => ({ on: true, model: 'anthropic/claude-opus-5.5', maxUsd: '5', ...over });
  it('is not looked at while it is off, and passes when it is filled in', () => {
    expect(validate(form({ commentary: commentary({ on: false, model: '', maxUsd: 'lots' }) }), maps)).toEqual([]);
    expect(validate(form({ commentary: commentary() }), maps)).toEqual([]);
    expect(validate(form({ commentary: commentary({ model: 'openai/gpt-x', maxUsd: '15' }) }), maps)).toEqual([]);
  });
  it('wants a model by its catalogue name and a spending limit within the server\'s', () => {
    expect(fields(form({ commentary: commentary({ model: ' ', maxUsd: '' }) }))).toEqual(['commentary.model', 'commentary.maxUsd']);
    expect(fields(form({ commentary: commentary({ model: 'two words', maxUsd: '15.01' }) }))).toEqual(['commentary.model', 'commentary.maxUsd']);
    expect(fields(form({ commentary: commentary({ model: 'claude-opus-5-5' }) }))).toEqual(['commentary.model']);
    expect(fields(form({ commentary: commentary({ maxUsd: '0' }) }))).toEqual(['commentary.maxUsd']);
    expect(validate(form({ commentary: commentary({ maxUsd: '99' }) }), maps)[0].message).toMatch(/Commentary: the spending limit .* no more than 15, for example 5\./);
  });
  it('is sent only when it is on, with its model and its limit and nothing else', () => {
    expect('commentary' in buildRequest(form({ commentary: commentary({ on: false }) }))).toBe(false);
    const req = buildRequest(form({ commentary: commentary({ model: ' anthropic/claude-opus-5.5 ', maxUsd: ' 2.50 ' }) }));
    expect(req.commentary).toEqual({ model: 'anthropic/claude-opus-5.5', budgets: { maxUsd: 2.5 } });
    // The interest threshold: sent only above 0 (0 is "always").
    expect(buildRequest(form({ commentary: commentary({ minInterest: '0' }) })).commentary!.minInterest).toBeUndefined();
    expect(buildRequest(form({ commentary: commentary({ minInterest: '60' }) })).commentary!.minInterest).toBe(60);
  });
  it('shows a match\'s interest with its tagline, when it has one', () => {
    expect(interestText({ score: 72, tagline: 'A jammer exiles the army' })).toBe('Interest 72 · A jammer exiles the army');
    expect(interestText({ score: 15, tagline: null })).toBe('Interest 15');
  });
});

describe('dev-box players in the form', () => {
  it('refuse the same model on two sides: it has one box and one repository', () => {
    const errs = validate(form({ factions: [faction({ adapter: 'devbox', model: 'lab/m' }), faction({ name: 'blue', adapter: 'devbox', model: ' lab/m ' })] }), maps);
    expect(errs).toEqual([{ field: 'factions.1.model', message: 'Faction 2: lab/m already plays in this match; a model has one dev box and one repository, so it plays one side.' }]);
  });
});

describe('building the request', () => {
  it('sends only what applies', () => {
    expect(buildRequest(form())).toEqual({ map: 'faultline', rules: { tickCap: 3000 }, factions: [{ name: 'red', adapter: 'scripted' }, { name: 'blue', adapter: 'scripted' }] });
    const req = buildRequest(form({
      map: 'ridge-four', seed: ' 42 ', tickCap: ' 6000 ', spendCapUsd: '7.5',
      factions: [
        faction({ name: ' red ', adapter: 'devbox', model: ' anthropic/claude-opus-5.5 ', vision: true }),
        faction({ name: 'blue', adapter: 'devbox', model: 'openai/gpt-x' }),
        faction({ name: 'green', adapter: 'scripted', model: 'left over', vision: true }),
      ],
    }));
    expect(req).toEqual({
      map: 'ridge-four', seed: 42, rules: { tickCap: 6000 }, spendCapUsd: 7.5,
      factions: [
        { name: 'red', adapter: 'devbox', model: 'anthropic/claude-opus-5.5' },
        { name: 'blue', adapter: 'devbox', model: 'openai/gpt-x' },
        { name: 'green', adapter: 'scripted' },
      ],
    });
    expect(JSON.stringify(req)).not.toContain('left over');
  });
});

describe('the API client', () => {
  const answer = (status: number, body: unknown) => async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  it("reads the gateway's cap per match, and null when there is none", async () => {
    expect(await gatewayMatchCap(answer(200, { matchUsd: 12 }))).toBe(12);
    expect(await gatewayMatchCap(answer(200, { matchUsd: null, error: 'no token' }))).toBeNull();
    expect(await gatewayMatchCap(answer(200, { matchUsd: 0 }))).toBeNull();
  });
  it('keeps the watch address on this site', () => {
    expect(ROUTES.watch('abcdefgh12345678')).toBe('/m/abcdefgh12345678');
    expect([matchPath('abc'), replayPath('abc')]).toEqual(['/api/matches/abc', '/api/matches/abc/replay']);
  });
  it('lists with the cursor in the query', async () => {
    const seen: string[] = [];
    const f = async (url: string) => { seen.push(url); return new Response(JSON.stringify({ matches: [], cursor: null })); };
    await listMatches(null, f); await listMatches('a/b', f); await listMatches(null, f, true); await listMatches(null, f, false, { commentary: true, limit: 5 });
    expect(seen).toEqual(['/api/matches?scripted=no&void=no', '/api/matches?cursor=a%2Fb&scripted=no&void=no', '/api/matches?', '/api/matches?scripted=no&void=no&commentary=yes&limit=5']);
    await expect(listMatches(null, answer(200, { nope: 1 }))).rejects.toThrow(/could not read/);
    await expect(listMatches(null, answer(200, 'not json'))).rejects.toThrow(/could not read/);
  });
  it('posts the request as the body and nowhere else', async () => {
    const req: MatchRequest = { map: 'faultline', factions: [{ name: 'red', adapter: 'devbox', model: 'lab/m' }, { name: 'blue', adapter: 'scripted' }] };
    let url = '', init: RequestInit = {};
    const res = await createMatch(req, async (u, i) => { url = u; init = i!; return new Response(JSON.stringify({ id: 'm9', watchUrl: '/m/m9', stopToken: 't' })); });
    expect(res).toEqual({ id: 'm9', watchUrl: '/m/m9', stopToken: 't' });
    expect(url).toBe('/api/matches');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual(req);
    expect(new Headers(init.headers).get('authorization')).toBeNull();
    await expect(createMatch(req, answer(200, {}))).rejects.toThrow(/could not read/);
    // A match that spends goes to the admin address, which Access guards; a redirect means the admin is not signed in.
    await createMatch(req, async (u, i) => { url = u; init = i!; return new Response(JSON.stringify({ id: 'm9', watchUrl: '/m/m9', stopToken: 't' })); }, true);
    expect([url, init.redirect, init.credentials]).toEqual(['/api/admin/matches', 'manual', 'same-origin']);
    await expect(createMatch(req, async () => Response.redirect('https://team.cloudflareaccess.com/login', 302), true)).rejects.toThrow('Only the admin can do this. Sign in at /admin first, then try again.');
  });
  it('turns failures into messages that can be shown', async () => {
    const req: MatchRequest = { map: 'x', factions: [] };
    await expect(createMatch(req, answer(400, { error: 'unknown map "x"' }))).rejects.toThrow('unknown map "x"');
    await expect(createMatch(req, answer(429, 'slow down'))).rejects.toThrow(/Too many matches/);
    await expect(createMatch(req, answer(503, { error: 7 }))).rejects.toThrow(/answered 503/);
    await expect(createMatch(req, async () => { throw new TypeError('fetch failed'); })).rejects.toThrow(/Could not reach the server/);
  });
  it('stops with the token in the header', async () => {
    let url = '', init: RequestInit = {};
    await stopMatch('m 9', 'tok', async (u, i) => { url = u; init = i!; return new Response('{}'); });
    expect(url).toBe('/api/matches/m%209/stop');
    expect(init.headers).toMatchObject({ authorization: 'Bearer tok' });
    expect(init.body).toBeUndefined();
  });
});

describe('the stop token store', () => {
  it('keeps, finds and forgets a token by match id', () => {
    const data = new Map<string, string>();
    const s = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); }, removeItem: (k: string) => { data.delete(k); } };
    saveStopToken('m1', 'tok', s);
    expect([...data]).toEqual([['orewar.stop.m1', 'tok']]);
    expect(stopTokenFor('m1', s)).toBe('tok');
    expect(stopTokenFor('m2', s)).toBeNull();
    forgetStopToken('m1', s);
    expect(stopTokenFor('m1', s)).toBeNull();
  });
  it('does nothing without storage, or when storage refuses', () => {
    expect(stopTokenFor('m1', null)).toBeNull();
    const broken = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('full'); }, removeItem: () => { throw new Error('blocked'); } };
    expect(() => { saveStopToken('m1', 't', broken); forgetStopToken('m1', broken); }).not.toThrow();
    expect(stopTokenFor('m1', broken)).toBeNull();
  });
});

describe('a result in words', () => {
  const f = (name: string, model: string | null, place: number | null) => ({ name, adapter: model ? 'devbox' : 'scripted', model, place }) as MatchInfo['factions'][number];
  it('names models, or factions when the models are the same', () => {
    expect(resultWords([f('red', 'a', 1), f('blue', 'b', 0)])).toEqual({ text: 'B beat A', winners: ['B'] });
    expect(resultWords([f('red', 'a', 0), f('blue', 'a', 1)])).toEqual({ text: 'red beat blue', winners: ['red'] });
    expect(resultWords([f('red', 'a', 0), f('blue', null, 0)])).toEqual({ text: 'A and Scripted drew', winners: [] });
    expect(resultWords([f('r', 'a', 0), f('b', 'b', 1), f('g', 'c', 1), f('y', null, 3)])).toEqual({ text: 'A beat B, C and Scripted', winners: ['A'] });
  });
  it('is empty without a result', () => {
    expect(resultWords([f('red', 'a', null), f('blue', 'b', 0)])).toEqual({ text: '', winners: [] });
    expect(resultWords([])).toEqual({ text: '', winners: [] });
    expect(resultWords(undefined as unknown as MatchInfo['factions'])).toEqual({ text: '', winners: [] });
  });
  it('adds the map, the length and a shared model', () => {
    expect(resultDetail({ map: 'faultline', ticks: 4941, factions: [f('red', 'a', 0), f('blue', 'a', 1)] })).toBe('faultline · 8:14 · all A');
    expect(resultDetail({ map: 'faultline', ticks: 10, factions: [f('red', 'a', 0), f('blue', null, 1)] })).toBe('faultline · 0:01');
    expect(resultDetail({ map: 'random-2p-632', ticks: 1558, factions: [f('red', 'a', 0), f('blue', null, 1)] })).toBe('2:35');
    expect(resultDetail({ map: 'x', ticks: undefined as unknown as number, factions: undefined as unknown as MatchInfo['factions'] })).toBe('x');
  });
});

describe('the standings request', () => {
  it('reads the table and refuses an answer that is not one', async () => {
    const answer = (body: unknown) => async () => new Response(JSON.stringify(body), { status: 200 });
    expect(await listRatings(answer({ models: [], matches: 0 }))).toEqual({ models: [], matches: 0, unranked: [] });
    await expect(listRatings(answer({ nope: true }))).rejects.toThrow('could not read');
  });
});

describe('the match of the day', () => {
  const m = (id: string, status: string, shotsUrl: string | null) => ({ id, status, commentary: shotsUrl === null ? null : { shotsUrl } }) as unknown as MatchInfo;
  it('is a finished match with a cut, and none when no match has one', () => {
    expect(matchOfTheDay([m('a', 'failed', null), m('b', 'done', null), m('c', 'done', '/s'), m('d', 'done', '/s')])?.id).toBe('c');
    expect(matchOfTheDay([m('a', 'failed', null), m('b', 'done', null), m('c', 'done', null)])).toBeNull();
    expect(matchOfTheDay([m('a', 'failed', '/s')])).toBeNull();
    expect(matchOfTheDay([])).toBeNull();
  });
  it('weighs interest against age instead of always taking the newest', () => {
    const now = Date.UTC(2026, 11, 15, 12);
    const hoursAgo = (h: number) => now - h * 3_600_000;
    const s = (id: string, score: number | null, finished: number) => ({ ...m(id, 'done', '/s'), finished, created: finished - 600_000, interest: score === null ? null : { score, tagline: null, story: null, author: null } }) as MatchInfo;
    // A dull fresh match gives way to a much richer one from earlier today.
    expect(matchOfTheDay([s('new', 30, hoursAgo(1)), s('rich', 74, hoursAgo(10))], now)?.id).toBe('rich');
    // But a rich match from days ago gives way to a fair fresh one.
    expect(matchOfTheDay([s('new', 50, hoursAgo(1)), s('old', 90, hoursAgo(96))], now)?.id).toBe('new');
    // Equal interest: the newer wins, ties included.
    expect(matchOfTheDay([s('a', 60, hoursAgo(2)), s('b', 60, hoursAgo(5))], now)?.id).toBe('a');
    expect(matchOfTheDay([s('a', 60, hoursAgo(2)), s('b', 60, hoursAgo(2))], now)?.id).toBe('a');
    // Not scored yet counts as middling, not as nothing.
    expect(matchOfTheDay([s('unscored', null, hoursAgo(1)), s('dull', 20, hoursAgo(3))], now)?.id).toBe('unscored');
    // No dates at all: the list's own order (newest first) decides.
    expect(matchOfTheDay([m('x', 'done', '/s'), m('y', 'done', '/s')], now)?.id).toBe('x');
  });
  it('fades interest by half every half-life, and never below a sliver', () => {
    const now = 1_000_000_000_000, hl = FEATURE_HALF_LIFE_HOURS * 3_600_000;
    const at = (score: number | null, ago: number) => ({ created: now - ago, finished: now - ago, interest: score === null ? null : { score, tagline: null, story: null, author: null } });
    expect(featureWeight(at(80, 0), now)).toBe(80);
    expect(featureWeight(at(80, hl), now)).toBeCloseTo(40);
    expect(featureWeight(at(null, 0), now)).toBe(FEATURE_UNSCORED);
    expect(featureWeight(at(0, 0), now)).toBeGreaterThan(0);
    expect(featureWeight(at(80, -hl), now)).toBe(80); // a clock ahead of ours is not a bonus
  });
  it('is never a void match', () => {
    const v = { ...m('v', 'done', '/s'), void: 'Void: x.' } as MatchInfo;
    expect(matchOfTheDay([v, m('b', 'done', '/s')])?.id).toBe('b');
    expect(matchOfTheDay([v, m('c', 'done', null)])).toBeNull();
  });
  it('tells a match with a commentary from one without, and a live one that will have one', () => {
    expect([hasCommentary(m('a', 'done', '/s')), hasCommentary(m('b', 'done', null)), hasCommentary(m('c', 'running', '/s'))]).toEqual([true, false, false]);
    const live = (state: string | null) => ({ commentary: state === null ? null : { state } }) as unknown as MatchInfo;
    expect([commentaryComing(live('running')), commentaryComing(live('done')), commentaryComing(live('failed')), commentaryComing(live(null))]).toEqual([true, true, false, false]);
  });
  it('tells a match whose game is over (debriefs or commentary to come) from one still being played', () => {
    const at = (status: string, places: (number | null)[], replayUrl: string | null = '/r', extra = {}) =>
      ({ status, replayUrl, void: null, factions: places.map((place) => ({ place })), ...extra }) as unknown as MatchInfo;
    expect([
      wrappingUp(at('running', [0, 1])), wrappingUp(at('commentary', [1, 0])), wrappingUp(at('commentary', [0, 0])),
      wrappingUp(at('running', [null, null])), wrappingUp(at('running', [0, null])), wrappingUp(at('commentary', [0, 1], null)),
      wrappingUp(at('done', [0, 1])), wrappingUp(at('prep', [0, 1])), wrappingUp(at('running', [null, null], '/r', { void: 'Void: x.' })),
    ]).toEqual([true, true, true, false, false, false, false, false, true]);
  });
});

describe('the rating graph', () => {
  it('draws a line inside a band, with rules on round numbers', () => {
    const c = ratingChart([{ rating: 1000, spread: 300 }, { rating: 1040, spread: 250 }, { rating: 1100, spread: 200 }]);
    expect(c.points).toHaveLength(3);
    expect(c.points[0].x).toBeLessThan(c.points[2].x);
    expect(c.points[0].y).toBeGreaterThan(c.points[2].y); // a higher rating is drawn higher
    expect(c.line.split(' ')).toHaveLength(3);
    expect(c.band.split(' ')).toHaveLength(6);
    expect(c.rules.map((r) => r.rating)).toEqual([600, 800, 1000, 1200, 1400]);
    const ys = c.band.split(' ').map((p) => Number(p.split(',')[1]));
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...ys)).toBeLessThanOrEqual(c.height);
  });
  it('puts a single point in the middle and draws nothing for none', () => {
    const one = ratingChart([{ rating: 1000, spread: 0 }], 760, 230, 48, 12);
    expect(one.points).toEqual([{ x: 398, y: expect.any(Number) }]);
    expect(one.rules.length).toBeGreaterThanOrEqual(2);
    expect(ratingChart([])).toMatchObject({ line: '', band: '', rules: [], points: [] });
    expect(ratingChart([{ rating: 0, spread: 9000 }]).rules.length).toBeLessThanOrEqual(12);
  });
  it('keeps the line in view when the uncertainty is wide: the axis reaches 250 past it, the band is cut there', () => {
    const c = ratingChart([{ rating: 1189, spread: 932 }, { rating: 1281, spread: 932 }]);
    expect(c.rules[0].rating).toBeGreaterThanOrEqual(800);
    expect(c.rules[c.rules.length - 1].rating).toBeLessThanOrEqual(1600);
    expect(c.clipped).toBe(true);
    const ys = c.band.split(' ').map((p) => Number(p.split(',')[1]));
    expect(Math.min(...ys)).toBe(12);
    expect(Math.max(...ys)).toBe(230 - 12);
    expect(ratingChart([{ rating: 1000, spread: 100 }]).clipped).toBe(false);
  });
});

describe("a live match's score, as the small viewer tells its page", () => {
  it('reads the newest frame, counts wake-ups so far and takes the spend from the status', () => {
    const standing = [{ alive: true, baseHp: 840, bots: 7, kills: 3 }, { alive: false, baseHp: 0, bots: 1, kills: 1 }];
    const model = { length: 5, standing: (i: number) => (i === 4 ? standing : []), replay: { wakes: [{ faction: 0 }, { faction: 1 }, { faction: 0 }] } } as unknown as Parameters<typeof liveScore>[0];
    expect(liveScore(model, { phase: 'running', tick: 2577, tickCap: 4000, spend: [0.15] })).toEqual({ phase: 'running', tick: 2577, tickCap: 4000, sides: [
      { alive: true, baseHp: 840, bots: 7, kills: 3, wakes: 2, usd: 0.15 },
      { alive: false, baseHp: 0, bots: 1, kills: 1, wakes: 1, usd: null },
    ] });
    expect(liveScore({ ...model, length: 0 } as typeof model, { phase: 'prep', tick: 0, tickCap: 4000, spend: [] }).sides).toEqual([]);
  });
});

describe('the box score', () => {
  const frame = (t: number, hp: [number, number], bots: number[]) => ({
    t, deposits: [], wrecks: [], shots: [] as number[][], ev: [] as { type: string; faction?: number; id?: number }[],
    units: [[1, 1, 0, 1, 1, hp[0], 5, 30], [2, 1, 1, 8, 8, hp[1], 5, 12], ...bots.map((f, i) => [10 + i, 0, f, 3 + i, 3, 10, 1, 0, 0, 0, 0, 0, 3, 3 + f])].filter((u) => u[1] === 0 || u[5] > 0),
  });
  function model(frames: ReturnType<typeof frame>[]): Parameters<typeof boxScore>[0] {
    const standing = (i: number) => [0, 1].map((f) => {
      const base = frames[i].units.find((u) => u[1] === 1 && u[2] === f);
      return { name: f ? 'blue' : 'red', model: 'm', colour: f ? 0x0000ff : 0xff0000, alive: !!base, baseHp: base ? base[5] : 0, bots: frames[i].units.filter((u) => u[1] === 0 && u[2] === f).length, ore: base ? base[7] : 0, crystal: base ? base[6] : 0 };
    });
    return {
      length: frames.length, standing, tickOf: (i: number) => frames[i].t, frame: (i: number) => frames[i], replay: { header: { rules: { base: { hp: 400 } } } },
      events: frames.flatMap((fr, i) => fr.ev.map((e) => ({ frame: i, ...e }))),
      known: (id: number) => id === 77 ? undefined : ({ kind: id < 10 ? 'base' : 'bot', faction: id < 10 ? id - 1 : id === 12 || id === 13 ? 1 : 0, partsDesign: id === 12 ? 4 : 3 }),
      costOf: (d: number) => d * 10, // red's design 3 costs 30, blue's design 4 costs 40
      tally: (i: number) => ({ kills: i >= 5 ? [1, 0] : [0, 0], destroyed: i >= 5 ? [40, 0] : [0, 0] }), // red shot down blue's 12 (model tests credit it)

    } as unknown as Parameters<typeof boxScore>[0];
  }
  const frames = Array.from({ length: 10 }, (_, i) => frame(i * 10, [400, Math.max(0, 400 - i * 50)], i < 5 ? [0, 0, 1] : [0, 0]));
  frames[1].ev.push({ type: 'built', faction: 0, id: 10 }, { type: 'built', faction: 0, id: 11 }, { type: 'built', faction: 1, id: 12 }, { type: 'sighted', faction: 0, id: 12 });
  frames[5].ev.push({ type: 'died', faction: 1, id: 12 });
  frames[5].shots.push([10, 12, 5], [11, 12, 5], [13, 12, 5], [77, 12, 5], [10, 2, 5]); // two red bots, a blue one and an unknown one hit it (as the model's tally above credits it)
  frames[3].ev.push({ type: 'died', id: 13, faction: 1 }, { type: 'died', faction: 1 }); // nobody shot 13: nobody is credited
  frames[8].ev.push({ type: 'died', faction: 1, id: 2 }, { type: 'eliminated', faction: 1 }, { type: 'built', faction: 7, id: 99 });
  let box: Box;
  it('reads the last frame and counts bots built and lost, not bases', () => {
    box = boxScore(model(frames));
    expect(box.rows.map(({ name, baseHp, bots, built, lost, ore, fell }) => ({ name, baseHp, bots, built, lost, ore, fell }))).toEqual([
      { name: 'red', baseHp: 400, bots: 2, built: 2, lost: 0, ore: 30, fell: false },
      { name: 'blue', baseHp: 0, bots: 0, built: 1, lost: 2, ore: 12, fell: true }, // its store when its base fell, not the 0 left after
    ]);
    expect(box.baseMax).toBe(400);
    expect(box.ticks).toEqual([0, 10, 20, 30, 40, 50, 60, 70, 80, 90]);
    expect(box.stats.hp[1]).toEqual([400, 350, 300, 250, 200, 150, 100, 50, 0, 0]);
  });
  it('follows stores, bots, the value of bots on the map and of enemy bots shot down', () => {
    expect(box.stats.ore[0]).toEqual(Array(10).fill(30));
    expect(box.stats.crystal[1].slice(0, 8)).toEqual(Array(8).fill(5));
    expect(box.stats.bots[0]).toEqual(Array(10).fill(2));
    expect(box.stats.bots[1]).toEqual([1, 1, 1, 1, 1, 0, 0, 0, 0, 0]);
    expect(box.stats.value[0]).toEqual(Array(10).fill(60));
    expect(box.stats.value[1]).toEqual([40, 40, 40, 40, 40, 0, 0, 0, 0, 0]);
    expect(box.stats.destroyed[0]).toEqual([0, 0, 0, 0, 0, 40, 40, 40, 40, 40]); // once, though two red bots hit it
    expect(box.stats.destroyed[1]).toEqual(Array(10).fill(0));
    expect(Object.keys(box.stats)).toEqual(STATS.map((s) => s.key));
  });
  it('samples a long match and always keeps its last frame', () => {
    const few = boxScore(model(frames), 4);
    expect(few.ticks).toEqual([0, 40, 80, 90]);
    expect(few.stats.hp[1]).toEqual([400, 200, 0, 0]);
    expect(few.stats.destroyed[0]).toEqual([0, 0, 40, 40]);
    expect(boxScore(model([]))).toMatchObject({ rows: [], baseMax: 400, ticks: [], stats: { hp: [], destroyed: [] } });
  });
  it('lays the lines out inside the box, full hit points at the top and none at the bottom', () => {
    const chart = statChart(box);
    expect(chart.lines).toHaveLength(2);
    expect(chart.lines[0].split(' ')[0]).toBe('60,12');
    expect(chart.lines[1].split(' ').pop()).toBe('748,184');
    expect(chart.rules).toEqual([{ y: 184, value: 0 }, { y: 98, value: 200 }, { y: 12, value: 400 }]);
    expect(chart.marks).toEqual([{ x: 60, tick: 0 }, { x: 404, tick: 45 }, { x: 748, tick: 90 }]);
    expect(chart.ends).toEqual([{ x: 748, y: 12 }, { x: 748, y: 184 }]);
    const none = { hp: [], ore: [], crystal: [], bots: [], value: [], destroyed: [] };
    expect(statChart({ rows: [], baseMax: 400, ticks: [], stats: none })).toMatchObject({ lines: [], marks: [], ends: [] });
    expect(statChart({ ...box, ticks: [5], stats: { ...none, hp: [[400], [300]] } }).marks).toEqual([{ x: 60, tick: 5 }]);
  });
  it('scales other figures from zero to a round number with a whole half', () => {
    expect(statChart(box, 'value').rules.map((r) => r.value)).toEqual([0, 30, 60]);
    expect(statChart(box, 'bots').rules.map((r) => r.value)).toEqual([0, 1, 2]);
    expect(statChart(box, 'destroyed').lines[1].split(' ')[0]).toBe('60,184');
    expect([0, 1, 2, 3, 9, 10, 11, 45, 61, 100, 999, 1001].map(niceTop)).toEqual([2, 2, 2, 4, 10, 10, 20, 60, 80, 100, 1000, 2000]);
  });
});

describe('admin fixtures', () => {
  const fx = (id: string, runAt: number, status: Fixture['status'] = 'scheduled', models: (string | null)[] = ['anthropic/claude-opus-5.5', null]): Fixture => ({
    id, created: 0, runAt, status, map: 'faultline', tickCap: null, commentary: null, public: true, matchId: null, error: null,
    factions: models.map((model, i) => ({ name: `f${i}`, adapter: model ? 'devbox' : 'scripted', model })),
  });
  const local = (d: number, h: number): number => new Date(2026, 11, d, h).getTime();
  it('names a fixture by who plays', () => {
    expect(fixtureTitle(fx('a', 0))).toBe('claude-opus-5.5 v scripted');
    expect(fixtureTitle(fx('a', 0, 'scheduled', [null, 'openai/gpt-5.5', 'custom-lab/x']))).toBe('3-way: scripted, gpt-5.5, x');
  });
  it('groups what is to come by local day, soonest first, and lists the rest latest first', () => {
    const all = [fx('c', local(15, 9)), fx('a', local(14, 20)), fx('b', local(14, 8), 'starting'), fx('z', local(14, 8)), fx('d', local(13, 9), 'started'), fx('e', local(13, 12), 'failed'), fx('f', local(16, 1), 'cancelled')];
    expect(byDay(all).map((d) => [d.key, d.fixtures.map((f) => f.id)])).toEqual([['2026-12-14', ['b', 'z', 'a']], ['2026-12-15', ['c']]]);
    expect(past(all).map((f) => f.id)).toEqual(['f', 'e', 'd']);
    expect(byDay([])).toEqual([]);
  });
  it('reads when a scheduled match starts, and says what is wrong with it', () => {
    const now = local(13, 12);
    expect(runAtOf('2026-12-14T18:30', now)).toEqual({ runAt: local(14, 18) + 1_800_000 });
    expect(runAtOf('', now)).toEqual({ error: 'Say when it starts.' });
    expect(runAtOf('tomorrow', now)).toEqual({ error: 'Say when it starts.' });
    expect(runAtOf('2026-12-13T11:00', now)).toEqual({ error: 'That time has passed.' });
    expect(runAtOf('2027-06-01T11:00', now)).toEqual({ error: 'At most 90 days ahead.' });
  });
});

describe('the endpoint editor', () => {
  const form = (over: Partial<import('../viewer/src/app/endpoints').EndpointForm> = {}) => ({ name: 'Local Llama', slug: 'local-llama', baseUrl: 'https://llm.example.com/v1/', key: '', enabled: true, removeKey: false, ...over });
  const made = { slug: 'local-llama', name: 'Local Llama', baseUrl: 'https://llm.example.com/v1', enabled: true, hasKey: true, created: 1 };

  it('makes a slug from a name', () => {
    expect(slugFrom('Local Llama 3!')).toBe('local-llama-3');
    expect(slugFrom('  --Ünïcode  ')).toBe('unicode');
    expect(slugFrom('x'.repeat(50))).toHaveLength(40);
    expect(customModel('local-llama', 'llama-4')).toBe('custom-local-llama/llama-4');
  });

  it('cleans a base address and refuses what the server would', () => {
    expect(baseUrlOf('https://api.example.com/v1/chat/completions')).toEqual({ url: 'https://api.example.com/v1' });
    expect(baseUrlOf('http://api.example.com')).toMatch(/https/);
    expect(baseUrlOf('https://me:pw@api.example.com')).toMatch(/password/);
    expect(baseUrlOf('https://api.example.com/v1?x=1')).toMatch(/\?/);
    expect(baseUrlOf('nope')).toMatch(/web address/);
  });

  it('builds a new endpoint whole, the key only when given', () => {
    expect(buildEndpoint(form(), null)).toEqual({ create: { slug: 'local-llama', name: 'Local Llama', baseUrl: 'https://llm.example.com/v1', enabled: true } });
    expect(buildEndpoint(form({ key: ' sk-1 ' }), null)).toMatchObject({ create: { key: 'sk-1' } });
    expect(buildEndpoint(form({ name: ' ', slug: '-bad', baseUrl: '', key: 'has space' }), null)).toEqual({ errors: { name: expect.any(String), slug: expect.any(String), baseUrl: expect.any(String), key: expect.any(String) } });
  });

  it('sends only what changed, keeping or removing the key', () => {
    expect(buildEndpoint(form(), made)).toEqual({ update: {} });
    expect(buildEndpoint(form({ name: 'Llama', enabled: false }), made)).toEqual({ update: { name: 'Llama', enabled: false } });
    expect(buildEndpoint(form({ key: 'sk-2' }), made)).toEqual({ update: { key: 'sk-2' } });
    expect(buildEndpoint(form({ removeKey: true }), made)).toEqual({ update: { key: null } });
    expect(buildEndpoint(form({ removeKey: true }), { ...made, hasKey: false })).toEqual({ update: {} });
    expect(buildEndpoint(form({ slug: '' }), made)).toEqual({ update: {} });
  });
});

describe('a commentary on a finished match, from the admin page', () => {
  it('finds the match id in an id or a link', () => {
    expect(matchIdIn(' 86yu24nhpfchwrhc ')).toBe('86yu24nhpfchwrhc');
    expect(matchIdIn('https://ore-war.example/m/86yu24nhpfchwrhc')).toBe('86yu24nhpfchwrhc');
    expect(matchIdIn('https://ore-war.example/match?id=86yu24nhpfchwrhc')).toBe('86yu24nhpfchwrhc');
    expect(matchIdIn('86yu24nhpfchwrh')).toBeNull();
    expect(matchIdIn('')).toBeNull();
  });
  it('posts the model to the match\'s commentary address', async () => {
    const seen: [string, RequestInit | undefined][] = [];
    const answer = await commentateMatch('86yu24nhpfchwrhc', 'anthropic/claude-opus-5.5', async (url, init) => { seen.push([url, init]); return new Response('{"ok":true,"model":"anthropic/claude-opus-5.5"}', { status: 202 }); });
    expect(answer).toEqual({ ok: true, model: 'anthropic/claude-opus-5.5' });
    expect(seen[0][0]).toBe('/api/admin/matches/86yu24nhpfchwrhc/commentary');
    expect(JSON.parse(String(seen[0][1]!.body))).toEqual({ model: 'anthropic/claude-opus-5.5' });
  });
  it('asks for a match\'s video again at its video address', async () => {
    const seen: string[] = [];
    expect(await remakeVideo('86yu24nhpfchwrhc', async (url, init) => { seen.push(`${init?.method} ${url}`); return new Response('{"ok":true}', { status: 202 }); })).toEqual({ ok: true });
    expect(seen).toEqual(['POST /api/admin/matches/86yu24nhpfchwrhc/video']);
  });
});

describe('the models page', () => {
  const opus: Player = { model: 'anthropic/claude-opus-5.5', repo: 'anthropic-claude-opus-5-5', label: 'Claude Opus 5.5', vendor: 'Anthropic', tier: 'frontier', enabled: true, note: null, description: null, narrate: false, effort: null, created: 0 };
  const form = { model: 'openai/gpt-5.5', label: 'GPT-5.5', vendor: 'OpenAI', tier: 'frontier', note: '', enabled: true };
  it('names the endpoint a model plays through', () => {
    expect(endpointOf('custom-lab/llama-4')).toBe('lab');
    expect(endpointOf('anthropic/claude-opus-5.5')).toBeNull();
  });
  it('guesses a name and maker from an id', () => {
    expect(guessPlayer('openai/gpt-5.5-mini')).toEqual({ label: 'Gpt 5.5 Mini', vendor: 'OpenAI' });
    expect(guessPlayer('acme/rocket_1')).toEqual({ label: 'Rocket 1', vendor: 'Acme' });
    expect(guessPlayer('custom-lab/llama-4', 'Lab box')).toEqual({ label: 'Llama 4', vendor: 'Lab box' });
    expect(guessPlayer('custom-lab/llama-4')).toEqual({ label: 'Llama 4', vendor: 'lab' });
    expect(guessPlayer('')).toEqual({ label: '', vendor: '' });
  });
  it('builds a new player, or only what changed', () => {
    expect(buildPlayer(form, null, [opus])).toEqual({ create: { model: 'openai/gpt-5.5', label: 'GPT-5.5', vendor: 'OpenAI', tier: 'frontier', enabled: true, note: null } });
    expect(buildPlayer({ ...form, model: 'custom-lab/x', note: ' n ' }, null)).toMatchObject({ create: { model: 'custom-lab/x', note: 'n' } });
    const same = { model: opus.model, label: opus.label, vendor: opus.vendor, tier: opus.tier, note: '', enabled: true };
    expect(buildPlayer(same, opus)).toEqual({ update: {} });
    expect(buildPlayer({ ...same, label: 'Opus', vendor: 'A', tier: 'mid', note: 'x', enabled: false }, opus)).toEqual({ update: { label: 'Opus', vendor: 'A', tier: 'mid', note: 'x', enabled: false } });
    expect(buildPlayer(same, { ...opus, note: 'old' })).toEqual({ update: { note: null } });
    // Thinking out loud: asked for on a new player, sent on a changed one only when it changes.
    expect(buildPlayer({ ...form, narrate: true }, null)).toMatchObject({ create: { narrate: true } });
    expect(buildPlayer({ ...same, narrate: false }, opus)).toEqual({ update: {} });
    expect(buildPlayer({ ...same, narrate: true }, opus)).toEqual({ update: { narrate: true } });
    expect(buildPlayer({ ...form, effort: 'high' }, null)).toMatchObject({ create: { effort: 'high' } });
    expect(buildPlayer({ ...same, effort: null }, opus)).toEqual({ update: {} });
    expect(buildPlayer({ ...same, effort: 'low' }, opus)).toEqual({ update: { effort: 'low' } });
    expect(buildPlayer({ ...same, effort: null }, { ...opus, effort: 'high' })).toEqual({ update: { effort: null } });
  });
  it('says what is wrong', () => {
    const errors = (over: Partial<typeof form>, known: Player[] = []) => { const r = buildPlayer({ ...form, ...over }, null, known); return 'errors' in r ? r.errors : {}; };
    expect(Object.keys(errors({ model: 'opus' }))).toEqual(['model']);
    expect(errors({ model: opus.model }, [opus]).model).toBe('That model is already listed.');
    expect(errors({ label: ' ' }).label).toBe('Give it a name.');
    expect(errors({ vendor: 'x'.repeat(41) }).vendor).toBe('At most 40 characters.');
    expect(errors({ tier: 'legendary' }).tier).toBe('Choose a tier.');
    expect(Object.keys(errors({ note: 'x'.repeat(301) }))).toEqual(['note']);
  });
  it('says whether a model can play now', () => {
    const lab = { ...opus, model: 'custom-lab/x' };
    expect(playable(opus, null)).toEqual({ ok: true, why: 'On' });
    expect(playable({ ...opus, enabled: false }, [])).toEqual({ ok: false, why: 'Off' });
    expect(playable(lab, null)).toEqual({ ok: true, why: 'On' });
    expect(playable(lab, [])).toEqual({ ok: false, why: 'No endpoint lab' });
    expect(playable(lab, [{ slug: 'lab', enabled: false }])).toEqual({ ok: false, why: 'Endpoint lab off' });
    expect(playable(lab, [{ slug: 'lab', enabled: true }])).toEqual({ ok: true, why: 'On' });
  });
});

describe('the not-found page', () => {
  it('links its own files from the root, since it answers addresses at any depth', () => {
    expect(rootLinks('<link href="./favicon.svg"><script src="./assets/a.js"></script><a href="/matches">x</a><a href="#main">')).toBe('<link href="/favicon.svg"><script src="/assets/a.js"></script><a href="/matches">x</a><a href="#main">');
  });
});

describe('a random map on the New match page', () => {
  const pick = (over: Partial<RandomPick> = {}): RandomPick => ({ sides: 2, style: '', biome: '', seed: '17', ...over });
  it('names the map as the server reads it, and makes the same map', () => {
    expect(randomOptions(pick())).toEqual({ seed: 17, factions: 2 });
    expect(randomOptions(pick({ sides: 4, style: 'mirror', biome: 'frost', seed: ' 9 ' }))).toEqual({ seed: 9, factions: 4, biome: 'frost', style: 'mirror' });
    const map = makeRandomMap(pick({ sides: 3, style: 'caves' }));
    if (typeof map === 'string') throw new Error(map);
    expect(map.name).toBe('random-3p-17-caves');
    expect(parseRandomMapName(map.name)).toEqual({ factions: 3, seed: 17, style: 'caves' });
    expect(map.sites).toHaveLength(3);
    expect(map).toEqual(makeRandomMap(pick({ sides: 3, style: 'caves' })));
  });
  it('says what will not do', () => {
    expect(randomOptions(pick({ sides: 5 }))).toMatch(/2, 3 or 4/);
    expect(randomOptions(pick({ seed: 'x' }))).toMatch(/whole number/);
    expect(randomOptions(pick({ seed: '' }))).toMatch(/whole number/);
    expect(randomOptions(pick({ style: 'spiral' }))).toBe('Choose a style.');
    expect(randomOptions(pick({ biome: 'lava' }))).toBe('Choose a biome.');
    expect(randomOptions(pick({ sides: 3, style: 'mirror' }))).toBe('A mirror map has 2 or 4 sites.');
    expect(makeRandomMap(pick({ sides: 3, style: 'mirror' }))).toBe('A mirror map has 2 or 4 sites.');
  });
  it('makes new seeds in range', () => {
    expect(newSeed(() => 0)).toBe('1');
    expect(newSeed(() => 0.999999999999)).toBe(String(MAX_SEED));
  });
});

describe('model names', () => {
  it('tidies a catalogue id when the model is not a known player', () => {
    expect(tidyModelId('z-ai/glm-5.3')).toBe('GLM 5.3');
    expect(tidyModelId('google/gemini-3.5-flash')).toBe('Gemini 3.5 Flash');
    expect(tidyModelId('moonshotai/kimi-k3.1-pro')).toBe('Kimi K3.1 Pro');
    expect(tidyModelId('/')).toBe('/');
  });
  it('uses a player\'s label, and calls no model scripted', () => {
    learnModelNames([{ model: 'anthropic/claude-opus-5.5', label: 'Claude Opus 5.5' }, { model: 'x/blank', label: ' ' }]);
    expect(modelLabel('anthropic/claude-opus-5.5')).toBe('Claude Opus 5.5');
    expect(modelLabel('x/blank')).toBe('Blank');
    expect(modelLabel(null)).toBe('Scripted');
    expect(modelLabel('scripted')).toBe('Scripted');
  });
});

describe('when the next match starts', () => {
  const now = Date.UTC(2026, 11, 14, 9, 0);
  it('says today, tomorrow, or the day', () => {
    expect(whenNext(Date.UTC(2026, 11, 14, 14, 0), now, 'UTC')).toBe('today 14:00');
    expect(whenNext(Date.UTC(2026, 11, 15, 9, 30), now, 'UTC')).toBe('tomorrow 09:30');
    expect(whenNext(Date.UTC(2026, 11, 17, 18, 5), now, 'UTC')).toBe('Thu 17 Dec 18:05');
  });
});

describe('the match clock', () => {
  it('says a moment in minutes and seconds of play, never ticks', () => {
    expect([0, 9, 10, 600, 7250, -5].map(matchClock)).toEqual(['0:00', '0:00', '0:01', '1:00', '12:05', '0:00']);
  });
});

describe('what a side is called', () => {
  it('uses the model\'s label when the side\'s name is a colour, a letter or a shortening of it', () => {
    learnModelNames([{ model: 'moonshotai/kimi-k3.1-pro', label: 'Kimi K3.1 Pro' }, { model: 'google/gemini-3.5-flash', label: 'Gemini 3.5 Flash' }]);
    expect(plainSideName('Kimi', 'Kimi K3.1 Pro')).toBe(true);
    expect(plainSideName('Gemini Flash', 'Gemini 3.5 Flash')).toBe(true);
    expect(plainSideName('Red', 'Claude Haiku 5.5')).toBe(true);
    expect(plainSideName('B', 'Scripted')).toBe(true);
    expect(plainSideName('Haiku 4-5', 'Claude Haiku 4.5')).toBe(true);
    expect(plainSideName('The Swarm', 'Kimi K3.1 Pro')).toBe(false);
    expect(sideNames([{ name: 'red', model: 'moonshotai/kimi-k3.1-pro' }, { name: 'blue', model: 'scripted' }])).toEqual(['Kimi K3.1 Pro', 'Scripted']);
    expect(sideNames([{ name: 'The Swarm', model: 'moonshotai/kimi-k3.1-pro' }, { name: 'Gemini', model: 'google/gemini-3.5-flash' }])).toEqual(['The Swarm', 'Gemini 3.5 Flash']);
    // Two sides that would share a name keep their own.
    expect(sideNames([{ name: 'A', model: null }, { name: 'B', model: null }])).toEqual(['A', 'B']);
    // A model with no label learnt (a recording away from the site): a side named for it keeps its own spelling.
    expect(sideNames([{ name: 'MiMo V2.6 Pro', model: 'xiaomi/mimo-v2.6-pro' }, { name: 'red', model: 'openai/gpt-6-luna' }])).toEqual(['MiMo V2.6 Pro', 'GPT 6 Luna']);
  });
});

describe('how it works and the rulebook', () => {
  it('publishes the rules every player reads, word for word, and the example miner', () => {
    const file = JSON.parse(rulesFile()) as { rules: string; example: { name: string; source: string; parts: Record<string, number> } };
    // The whole of it, as a player's setup turn is sent it: the game, then tests, examples, looks, the turn, practice.
    expect(file.rules).toBe(setupRulebook());
    expect(file.rules).toContain(gameRules(RULES));
    expect(file.rules.startsWith('You are playing Ore Wars')).toBe(true);
    for (const head of ['# Tests', '# Example designs', '# Looks', '# Your turn', '# Practice matches']) expect(file.rules).toContain(`\n${head}\n`);
    expect(file.example.name).toBe('miner');
    expect(file.example.source).toContain('export function tick(): void');
  });

  it('tiles every part with the levels a new design can have, what each gives, and its ore and crystal', () => {
    const tiles = partTiles();
    expect(tiles.map((t) => t.name)).toEqual(PART_NAMES);
    const by = Object.fromEntries(tiles.map((t) => [t.name, t]));
    expect(by.weapon.levels).toEqual([
      { level: 1, stat: 'range 2, 5 dmg', ore: 35, crystal: 0 }, { level: 2, stat: 'range 3, 5 dmg', ore: 60, crystal: 0 }, { level: 3, stat: 'range 3, 7 dmg', ore: 70, crystal: 50 },
    ]);
    expect(by.antenna.levels).toEqual([{ level: 1, stat: 'the whole map', ore: 10, crystal: 0 }]);
    expect(by.hitch.levels.map((l) => l.stat)).toEqual(['tows one wreck']);
    expect(by.drive.levels.map((l) => l.stat)).toEqual(['a step per 3 ticks', 'a step per 2 ticks', 'a step a tick']);
    expect(by.battery.levels.map((l) => l.stat)).toEqual(['600 Wt', '1500 Wt', '3000 Wt']);
    expect(by.cpu.levels.map((l) => l.stat)).toEqual(['2,000 steps', '6,000 steps']);
    expect(tiles.every((t) => t.role && t.levels.length > 0)).toBe(true);
  });

  it('draws a voxel icon for every part and the How it works entries, in the game\'s own look format', () => {
    for (const name of [...PART_NAMES, 'prepare', 'play', 'wake', 'debrief', 'devbox', 'repo', 'parts', 'code', 'rules', 'practice', 'wakeups', 'radio', 'map', 'budget']) expect(ICONS[name], name).toBeDefined();
    for (const [name, icon] of Object.entries({ ...ICONS, ...SAMPLE_BOTS })) {
      const { colour, height } = icon.look;
      expect(colour.length, name).toBe(height.length);
      for (let r = 0; r < colour.length; r++) {
        expect(colour[r], `${name} row ${r}`).toMatch(/^[.PSATDLWGOB]{8}$/);
        expect(height[r], `${name} row ${r}`).toMatch(/^\d{8}$/);
        for (let c = 0; c < 8; c++) expect(colour[r][c] === '.', `${name} ${r},${c}`).toBe(height[r][c] === '0');
      }
    }
    // The sample robots are looks a player could save as they are.
    for (const [name, icon] of Object.entries(SAMPLE_BOTS)) expect(repairLook(icon.look, 'bot', Boolean(icon.look.turret)).warnings, name).toEqual([]);
    const files = iconFiles(24);
    expect(Object.keys(files).sort()).toEqual([...Object.keys(ICONS), ...Object.keys(SAMPLE_BOTS)].map((n) => `${n}.png`).sort());
    for (const png of Object.values(files)) expect([...png.subarray(1, 4)]).toEqual([0x50, 0x4e, 0x47]); // "PNG"
    // Cut to what is drawn: one lit pixel in a 5 by 4 picture comes back as that pixel with its padding.
    const dot = { width: 5, height: 4, rgba: new Uint8Array(80) }; dot.rgba.set([9, 8, 7, 255], (2 * 5 + 3) * 4);
    expect(trim(dot, 1)).toEqual({ width: 3, height: 3, rgba: Uint8Array.from([...Array(16).fill(0), 9, 8, 7, 255, ...Array(16).fill(0)]) });
    const empty = { width: 2, height: 2, rgba: new Uint8Array(16) };
    expect(trim(empty)).toBe(empty);
  });

  it('colours code in pieces that join back to the source', () => {
    const src = 'export function tick(): void {\n  // go home\n  const x: i32 = 0x1F + 2;\n  move("north", x);\n}';
    const pieces = highlight(src);
    expect(pieces.map((p) => p.text).join('')).toBe(src);
    const kinds = (kind: string) => pieces.filter((p) => p.kind === kind).map((p) => p.text);
    expect(kinds('keyword')).toEqual(['export', 'function', 'void', 'const']);
    expect(kinds('comment')).toEqual(['// go home']);
    expect(kinds('number')).toEqual(['0x1F', '2']);
    expect(kinds('string')).toEqual(['"north"']);
    expect(kinds('type')).toEqual(['i32']);
    expect(kinds('call')).toEqual(['tick', 'move']);
    expect(highlight('')).toEqual([]);
  });

  it('colours code line by line, carrying a comment over its lines, and leaves other files plain', () => {
    const lines = highlightLines('/* one\ntwo */ let x = 1;\n\nend', 'bots/miner.ts');
    expect(lines).toEqual([
      [{ text: '/* one', kind: 'comment' }],
      [{ text: 'two */', kind: 'comment' }, { text: ' ', kind: 'plain' }, { text: 'let', kind: 'keyword' }, { text: ' x = ', kind: 'plain' }, { text: '1', kind: 'number' }, { text: ';', kind: 'plain' }],
      [],
      [{ text: 'end', kind: 'plain' }],
    ]);
    expect(highlightLines('let x\n', 'NOTES.md')).toEqual([[{ text: 'let x', kind: 'plain' }], []]);
    expect(highlightLines('', 'a.ts')).toEqual([[]]);
    expect(['a.ts', 'b.JSON', 'c.as', 'd.mjs'].every(highlightable)).toBe(true);
    expect(['NOTES.md', 'Makefile', 'ts'].some(highlightable)).toBe(false);
  });

  it('reads the rulebook into headings, lists, code and runs of API lines', () => {
    const md = 'Intro `x`.\n\n# The world\n\n- one\n- two\nBot API:\nselfId(): i32  // id\nhp(): i32  // hp\n```ts\nlet a = 1;\n```';
    expect(blocks(md)).toEqual([
      { kind: 'p', text: 'Intro `x`.' }, { kind: 'h2', text: 'The world' }, { kind: 'ul', items: ['one', 'two'] },
      { kind: 'p', text: 'Bot API:' }, { kind: 'pre', text: 'selfId(): i32  // id\nhp(): i32  // hp' }, { kind: 'pre', text: 'let a = 1;' },
    ]);
    // An unfenced program runs to the brace that closes it at the margin; indented lines are code without their indent.
    expect(blocks('Example test:\nexport function run(): void {\n  step(1);\n}\nAfter.\n\nLetters:\n  .  empty\n  P  primary\nDone.')).toEqual([
      { kind: 'p', text: 'Example test:' }, { kind: 'pre', text: 'export function run(): void {\n  step(1);\n}' }, { kind: 'p', text: 'After.' },
      { kind: 'p', text: 'Letters:' }, { kind: 'pre', text: '.  empty\nP  primary' }, { kind: 'p', text: 'Done.' },
    ]);
    const real = blocks(setupRulebook());
    expect(real.filter((b) => b.kind === 'h2').map((b) => (b as { text: string }).text)).toEqual(expect.arrayContaining(['Radio', 'Tests', 'Looks', 'Your turn']));
    // Every code line of the real text is in a code block, never a paragraph of its own.
    expect(real.filter((b) => b.kind === 'p' && /^(?:export |\s|}|[a-z]\w*\(.*\):)/.test(b.text))).toEqual([]);
    expect(real.some((b) => b.kind === 'pre' && b.text.startsWith('export function run(): void {') && b.text.endsWith('}'))).toBe(true);
  });
});

describe('the match story in paragraphs', () => {
  it("keeps the writer's own paragraphs, tidied", () => {
    expect(storyParagraphs('Red raids early.\n\n  Blue   holds.\n \nThen it ends.')).toEqual(['Red raids early.', 'Blue holds.', 'Then it ends.']);
    expect(storyParagraphs('Short and whole.')).toEqual(['Short and whole.']);
    expect(storyParagraphs('  ')).toEqual([]);
  });
  it('cuts one long block between sentences into parts of about the size asked', () => {
    const sentence = (i: number) => `Sentence ${i} says something about the match that a reader should know.`; // 70 characters
    const block = Array.from({ length: 18 }, (_, i) => sentence(i)).join(' ');
    const parts = storyParagraphs(block);
    expect(parts).toHaveLength(3);
    expect(parts.join(' ')).toBe(block);
    for (const p of parts) expect(p).toMatch(/^Sentence \d+ .*\.$/);
    expect(storyParagraphs('No full stop at all ' + 'x'.repeat(600))).toHaveLength(1);
    expect(storyParagraphs('He said "go!" Then "stop." And so on, ' + 'y'.repeat(560) + '.', 300).join(' ')).toContain('He said "go!" Then "stop."');
  });
});

describe('the model pulldowns', () => {
  const known = ['anthropic/claude-opus-5.5', 'anthropic/claude-haiku-5.5', 'openai/gpt-6-luna', 'deepseek-ai/deepseek-v4.1-flash-1017', 'minimax/m4', 'lab/x'];
  const prices = { 'anthropic/claude-opus-5.5': { input: 4, output: 20 }, 'anthropic/claude-haiku-5.5': { input: 0.1, output: 0.5 }, 'deepseek-ai/deepseek-v4.1-flash-1017': { input: 0.3, output: 1.2 }, 'minimax/m4': { input: 0.8, output: 3.1 }, 'openai/gpt-6-luna': { input: 0.05, output: 0.4 } };
  const players = [{ model: 'anthropic/claude-opus-5.5', label: 'Claude Opus 5.5', tier: 'frontier' }, { model: 'anthropic/claude-haiku-5.5', label: 'Claude Haiku 5.5', tier: 'cheap' }].map((p) => ({ ...p, repo: p.model, vendor: 'v', enabled: true, note: null, description: null, created: 1 })) as Player[];
  it("puts the test rotation first for a commentator, each model with its list price", () => {
    const g = modelGroups(players, known, null, { commentator: true, prices });
    expect(g.map((x) => x.label)).toEqual(['Cheap (test rotation)', 'Frontier', 'Other catalogue models']);
    expect(g[0].options.map((o) => o.value)).toEqual([...TEST_ROTATION]);
    expect(g[0].options[0].label).toBe('Claude Haiku 5.5 (anthropic/claude-haiku-5.5) · $0.10 in, $0.50 out per million tokens');
    expect(g[0].options[1].label).toBe('openai/gpt-6-luna · $0.05 in, $0.40 out per million tokens');
    expect(g[2].options.map((o) => o.label)).toEqual(['lab/x']); // no price, no hint; no model twice
    // Before the players come, and for a faction: as before, no rotation group and no prices.
    expect(modelGroups(null, known, null, { commentator: true, prices }).map((x) => x.label)).toEqual(['Cheap (test rotation)', 'Catalogue']);
    expect(modelGroups(players, known, null, { prices }).map((x) => x.label)).toEqual(['Frontier', 'Cheap']);
    expect(modelGroups(players, known, null, { prices })[0].options[0].label).toBe('Claude Opus 5.5 (anthropic/claude-opus-5.5)');
  });
  it('makes a faction name of a model label', () => {
    expect(nameFromLabel('Claude Opus 5.5', 24)).toBe('Claude Opus 5 5');
    expect(nameFromLabel('Llama 4 (lab)', 24)).toBe('Llama 4 lab');
    expect(nameFromLabel('A very long model label indeed, really', 24)).toBe('A very long model label');
    expect(nameFromLabel(undefined, 24)).toBeNull();
    expect(nameFromLabel('...', 24)).toBeNull();
  });
});

describe('the rulebook\'s anchors and the example\'s parts', () => {
  it('makes an anchor of a heading', () => {
    expect(slug('Reaching a bot in the field, and losing one')).toBe('reaching-a-bot-in-the-field-and-losing-one');
    expect(slug('Sight and contact')).toBe('sight-and-contact');
    expect(slug('!!')).toBe('section');
  });
  it('puts the program first and the radio and other helpers aside, losing no line', () => {
    const src = [
      '// Miner: mines.', '', '// Signing.', 'const KEY: u32 = 1;', 'function sign(p: u32): i32 {', '  return p as i32;', '}',
      'let lastX = 0;', '// A step.', 'function go(x: i32): void {', '  move(x);', '}', 'const CALL = 12;', '', 'export function tick(): void {', '  go(sign(CALL));', '}', '',
    ].join('\n');
    const p = exampleParts(src);
    expect(p.head).toBe('// Miner: mines.');
    expect(p.radio).toBe('// Signing.\nconst KEY: u32 = 1;\nfunction sign(p: u32): i32 {\n  return p as i32;\n}');
    expect(p.helpers).toBe('let lastX = 0;\n// A step.\nfunction go(x: i32): void {\n  move(x);\n}');
    expect(p.main).toBe('const CALL = 12;\n\nexport function tick(): void {\n  go(sign(CALL));\n}');
    // No exported program to put first: all of it is shown as it is.
    expect(exampleParts('function a() {}\n')).toEqual({ head: '', main: 'function a() {}', radio: '', helpers: '' });
  });
});

describe('the file the top of a repository opens', () => {
  const tree = (...files: string[]): CodeTree => ({ commit: 'c', path: '', entries: [{ name: 'bots', path: 'bots', type: 'folder' }, ...files.map((f) => ({ name: f, path: f, type: 'file' as const }))] });
  const manifest = JSON.stringify({ version: 1, base: 'Hub', designs: [{ name: 'Miner', kind: 'bot', source: 'bots/miner.ts' }, { name: 'Hub', kind: 'base', source: './base/hub.ts' }] });
  const read = (text: string | null) => async (p: string) => (p === 'orewar.json' ? text : null);
  it('prefers the notes, then a readme, then the base program, then orewar.json', async () => {
    expect(await defaultFile(tree('orewar.json', 'README.md', 'NOTES.md'), read(manifest))).toBe('NOTES.md');
    expect(await defaultFile(tree('orewar.json', 'README.md'), read(manifest))).toBe('README.md');
    expect(await defaultFile(tree('orewar.json'), read(manifest))).toBe('base/hub.ts');
    expect(await defaultFile(tree('orewar.json'), read(JSON.stringify({ base: null, designs: [] })))).toBe('orewar.json');
    expect(await defaultFile(tree('orewar.json'), read('{not json'))).toBe('orewar.json');
    expect(await defaultFile(tree('other.ts'), read(manifest))).toBeNull();
  });
});

describe('the match of the day card', () => {
  it('says each side won, lost or drew, and nothing for an unfinished match', () => {
    expect([0, 1].map((p) => sideOutcome(p, [0, 1]))).toEqual(['Won', 'Lost']);
    expect(sideOutcome(0, [0, 0])).toBe('Drew');
    expect(sideOutcome(null, [null, 1])).toBe('');
    expect(sideOutcome(1, [0, null])).toBe('');
  });
  it('stands an armed bot for a side, else its first bot, never its base', () => {
    const d = (name: string, kind: 'bot' | 'base', weapon = 0) => ({ name, kind, parts: kind === 'bot' ? { weapon } as never : null });
    expect(championOf([d('foreman', 'base'), d('miner', 'bot'), d('raider', 'bot', 2)])?.name).toBe('raider');
    expect(championOf([d('foreman', 'base'), d('miner', 'bot')])?.name).toBe('miner');
    expect(championOf([d('foreman', 'base')])).toBeNull();
  });
  it('gives a rated place and rating, an unranked rating, or nothing', () => {
    const r = (model: string, rating: number) => ({ model, rating }) as never;
    expect(standingText('b', [r('a', 1200), r('b', 1100)], [])).toBe('#2 · 1100');
    expect(standingText('b', [r('a', 1100), r('b', 1100)], [])).toBe('=1 · 1100');
    expect(standingText('c', [r('a', 1100)], [r('c', 990)])).toBe('Unranked · 990');
    expect(standingText('d', [], [])).toBe('');
  });
});

describe('unrankedWords', () => {
  it('shows a void reason as unranked', async () => {
    const { unrankedWords } = await import('../viewer/src/app/format');
    expect(unrankedWords("Void: 10 of MiMo's 18 wake-ups failed.")).toBe("Unranked: 10 of MiMo's 18 wake-ups failed.");
    expect(unrankedWords('Superseded by a rematch.')).toBe('Unranked: Superseded by a rematch.');
  });
});

describe('the tournament table order', () => {
  const row = (model: string, rank: number, withdrawn = false) => ({ model, rank, wins: 0, draws: 0, losses: 0, byes: 0, played: 0, points: 0, value: null, decidedBy: null, withdrawn });
  const standings = [row('muse', 1), row('glm', 2), row('mimo', 3), row('deepseek', 4), row('m4', 5), row('qwen', 6, true)];
  it('follows the Swiss standing until places are known', () => {
    expect(tableOrder({ standings, places: standings.map((r) => ({ model: r.model, place: null, shared: false })) }).map((o) => o.row.model)).toEqual(['muse', 'glm', 'mimo', 'deepseek', 'm4', 'qwen']);
  });
  it('then goes by place, so the playoff winner tops it even below a Swiss leader, and the withdrawn go last', () => {
    const places = [['glm', 1], ['muse', 2], ['mimo', 3], ['deepseek', 3], ['m4', 5], ['qwen', null]].map(([model, place]) => ({ model: model as string, place: place as number | null, shared: place === 3 }));
    expect(tableOrder({ standings, places }).map((o) => [o.row.model, o.place])).toEqual([['glm', 1], ['muse', 2], ['mimo', 3], ['deepseek', 3], ['m4', 5], ['qwen', null]]);
  });
});
