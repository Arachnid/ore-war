// The form guide from the site's records (form.ts): each contestant's earlier matches, its record against each
// opponent, and the notes of their last meeting; nothing from after the match, and nothing for a scripted faction.
import { afterEach, describe, expect, it } from 'vitest';
import { buildForm, resultOf } from '../src/form';
import { E } from './helpers';

const OPUS = 'anthropic/claude-opus-5.5', SONNET = 'anthropic/claude-sonnet-5.5', GPT = 'openai/gpt-6.2-sol';
const ids: string[] = [];
afterEach(async () => {
  for (const id of ids.splice(0)) await E.DB.prepare('DELETE FROM matches WHERE id = ?').bind(id).run();
  for (const k of ['form/n1.json', 'form/s1.json']) await E.REPLAYS.delete(k);
});

/** A finished match between models (place 0 best), finished at `t`. */
async function past(id: string, t: number, sides: [string, number | null][], over: { status?: string; notes?: string; shots?: string } = {}) {
  ids.push(id);
  const factions = sides.map(([model, place], i) => ({ name: `F${i}`, adapter: model === 'scripted' ? 'scripted' : 'devbox', model, place }));
  await E.DB.prepare(`INSERT INTO matches (id, created, finished, status, map, seed, factions, stop_token_hash, notes_key, shots_key)
    VALUES (?, ?, ?, ?, 'faultline', 1, ?, 'x', ?, ?)`).bind(id, t - 1000, t, over.status ?? 'done', JSON.stringify(factions), over.notes ?? null, over.shots ?? null).run();
}

describe('the form guide', () => {
  it('tells a win from a draw and a shared first place', () => {
    const f = (...places: (number | null)[]) => places.map((place, i) => ({ name: `F${i}`, adapter: 'devbox' as const, model: `m${i}`, place }));
    expect([resultOf(f(0, 1), 0), resultOf(f(0, 1), 1), resultOf(f(0, 0), 0), resultOf(f(0, 0, 2), 1), resultOf(f(null, 0), 0)]).toEqual(['won', 'lost', 'drew', 'shared', null]);
  });

  it('is built from earlier matches, with the notes of the last meeting', async () => {
    await E.REPLAYS.put('form/n1.json', JSON.stringify({ summary: 'Opus walled up; Sonnet starved.', notes: [
      { kind: 'economy', title: 'Slow start', text: 'Both dug for 200 ticks.' }, { kind: 'turning-point', title: 'The wall', text: 'Opus built six guards.' }] }));
    await E.REPLAYS.put('form/s1.json', JSON.stringify({ title: 'The Wall' }));
    await past('form-a', 1000, [[OPUS, 0], [SONNET, 1]]);
    await past('form-b', 2000, [[SONNET, 0], [GPT, 1]]);
    await past('form-c', 3000, [[OPUS, 0], [SONNET, 0]], { notes: 'form/n1.json', shots: 'form/s1.json' });
    await past('form-d', 4000, [[OPUS, 1], [GPT, 0]], { status: 'failed' }); // not finished: does not count
    await past('form-e', 9000, [[OPUS, 1], [SONNET, 0]]); // after this match: does not count
    await past('form-f', 3500, [[OPUS, 0], ['scripted', 1]]);

    const form = await buildForm(E, [{ name: 'Red', model: OPUS, adapter: 'devbox' }, { name: 'Blue', model: SONNET, adapter: 'devbox' }, { name: 'Bot', model: null, adapter: 'scripted' }], 5000, 'form-now');
    expect(form.map((f) => [f.faction, f.played, f.won])).toEqual([['Red', 3, 2], ['Blue', 3, 1]]);
    expect(form[0].recent.map((p) => [p.id, p.result, p.opponents])).toEqual([['form-f', 'won', ['F1']], ['form-c', 'drew', [SONNET]], ['form-a', 'won', [SONNET]]]);
    expect(form[0].meetings).toEqual([{ opponent: 'Blue', played: 2, won: 1, lost: 0, drew: 1, last: {
      id: 'form-c', when: 3000, map: 'faultline', result: 'drew', opponents: [SONNET], title: 'The Wall', summary: 'Opus walled up; Sonnet starved.',
      notes: [{ title: 'The wall', text: 'Opus built six guards.' }, { title: 'Slow start', text: 'Both dug for 200 ticks.' }] } }]);
    // The other side has the record, and the meeting without its notes again.
    expect(form[1].meetings).toEqual([{ opponent: 'Red', played: 2, won: 0, lost: 1, drew: 1, last: { id: 'form-c', when: 3000, map: 'faultline', result: 'drew', opponents: [OPUS], notes: [] } }]);
    // A mirror match has no head-to-head, and a newcomer has an empty record.
    const mirror = await buildForm(E, [{ name: 'A', model: OPUS }, { name: 'B', model: OPUS }], 5000);
    expect(mirror.map((f) => f.meetings)).toEqual([[], []]);
    expect(await buildForm(E, [{ name: 'New', model: 'x/new' }, { name: 'Red', model: OPUS }], 5000)).toMatchObject([{ played: 0, recent: [], meetings: [{ opponent: 'Red', played: 0 }] }, { meetings: [{ opponent: 'New', played: 0 }] }]);
  });
});
