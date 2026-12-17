// A match from before replays kept budgets has them rebuilt, by a one-off script, in a record beside its replay.
import { describe, expect, it } from 'vitest';
import { E, get, post } from './helpers';

describe('GET /api/matches/:id/budget', () => {
  it('serves the record beside the replay, nothing (204) when there is none, and refuses other methods', async () => {
    const id = 'budgetmatch00001';
    expect((await get(`/api/matches/${id}/budget`)).status).toBe(204);
    const record = { budget: { tokens: 1_000_000, ms: 3_600_000 }, wakes: [{ faction: 0, tick: 0, ms: 6542 }] };
    await E.REPLAYS.put(`replays/${id}.budget.json`, JSON.stringify(record));
    const r = await get(`/api/matches/${id}/budget`);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('application/json');
    expect(await r.json()).toEqual(record);
    expect((await post(`/api/matches/${id}/budget`, {})).status).toBe(405);
    expect((await get(`/api/matches/bad!id/budget`)).status).toBe(404);
  });
});
