// The arena context from the site's records (scouting.ts): the latest commented matches, each contestant's own films,
// its last debrief and designs read from its last replay; nothing private, void or later, and never the interest
// score's tagline or story.
import { afterEach, describe, expect, it } from 'vitest';
import { buildArena, designAndDebriefLines } from '../src/scouting';
import { E } from './helpers';

const GLM = 'z-ai/glm-5.3', OPUS = 'anthropic/claude-opus-5.5', MUSE = 'meta/muse-wonder-1.0';
const ids: string[] = [], keys: string[] = [];
afterEach(async () => {
  for (const id of ids.splice(0)) await E.DB.prepare('DELETE FROM matches WHERE id = ?').bind(id).run();
  for (const k of keys.splice(0)) await E.REPLAYS.delete(k);
});

const gzip = async (text: string): Promise<ArrayBuffer> => new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
async function put(key: string, body: string | ArrayBuffer) { keys.push(key); await E.REPLAYS.put(key, body); }

/** A finished match between models (place 0 best) at time `t`, with what is given of its commentary and replay. */
async function past(id: string, t: number, sides: [string, number][], o: { notes?: object; replay?: object[]; public?: 0 | 1; void?: string; interest?: boolean } = {}) {
  ids.push(id);
  const factions = sides.map(([model, place], i) => ({ name: `${model.split('/')[1]} side ${i}`, adapter: 'devbox', model, place }));
  if (o.notes) await put(`scout/${id}.notes.json`, JSON.stringify(o.notes));
  if (o.replay) await put(`scout/${id}.replay.gz`, await gzip(o.replay.map((l) => JSON.stringify(l)).join('\n') + '\n'));
  await E.DB.prepare(`INSERT INTO matches (id, created, finished, status, map, seed, factions, public, void_reason, stop_token_hash, notes_key, replay_key, auto_tagline, auto_story)
    VALUES (?, ?, ?, 'done', 'faultline', 1, ?, ?, ?, 'x', ?, ?, ?, ?)`).bind(id, t - 100, t, JSON.stringify(factions), o.public ?? 1, o.void ?? null,
    o.notes ? `scout/${id}.notes.json` : null, o.replay ? `scout/${id}.replay.gz` : null,
    o.interest ? 'INTEREST TAGLINE' : null, o.interest ? 'INTEREST STORY' : null).run();
}

describe('the arena context', () => {
  it('reads only design and debrief lines from a replay', async () => {
    const lines = await designAndDebriefLines(new Blob([await gzip('{"k":"header"}\n{"k":"design","name":"a"}\n{"k":"tick","t":0}\n{"k":"design" broken\n{"k":"debrief","faction":0}')]).stream());
    expect(lines).toEqual([{ k: 'design', name: 'a' }, { k: 'debrief', faction: 0 }]);
  });

  it('is built from earlier public matches', async () => {
    const notes = (who: string) => ({ summary: `${who} boarded everything.\n\nThen it won.`, tagline: `${who} boards an army`,
      notes: [{ kind: 'economy', title: 'Opus banks', text: 'Ore piled up.', factions: [0] }, { kind: 'turning-point', title: 'Boarding', text: 'GLM flashed six.', factions: [1] }, { kind: 'combat', title: 'Both', text: 'A brawl.' }] });
    await past('scout-a', 1000, [[OPUS, 1], [GLM, 0]], { notes: notes('GLM'), interest: true, replay: [
      { k: 'header' }, { k: 'design', faction: 1, name: 'soldier', kind: 'bot', source: 'v1', origin: { blob: 'aaaa' } },
      { k: 'design', faction: 0, name: 'guard', kind: 'bot', source: 'opus' },
      { k: 'design', faction: 1, name: 'soldier', kind: 'bot', source: 'v2', origin: { blob: 'bbbb' } },
      { k: 'debrief', faction: 1, transcript: [{ role: 'assistant', content: [{ type: 'reasoning', text: 'hidden' }, { type: 'text', text: 'Next time: hold charge.' }] }] },
    ] });
    await past('scout-b', 2000, [[MUSE, 0], [OPUS, 1]], { notes: notes('Muse') });
    await past('scout-c', 3000, [[GLM, 0], [MUSE, 1]], { notes: notes('Secret'), public: 0 });     // private
    await past('scout-d', 3100, [[GLM, 0], [MUSE, 1]], { notes: notes('Void'), void: 'failed' }); // void
    await past('scout-e', 9000, [[GLM, 0], [OPUS, 1]], { notes: notes('Later') });                 // after this match

    const arena = await buildArena(E, [{ name: 'Glm', model: GLM, adapter: 'devbox' }, { name: 'Newbie', model: 'x/new' }, { name: 'Bot', model: 'scripted', adapter: 'scripted' }], 5000, 'scout-now');
    expect(arena.digest).toEqual([
      { id: 'scout-b', when: 2000, sides: ['muse-wonder-1.0 side 0', 'claude-opus-5.5 side 1'], winner: 'muse-wonder-1.0 side 0', tagline: 'Muse boards an army', lede: 'Muse boarded everything.' },
      { id: 'scout-a', when: 1000, sides: ['claude-opus-5.5 side 0', 'glm-5.3 side 1'], winner: 'glm-5.3 side 1', tagline: 'GLM boards an army', lede: 'GLM boarded everything.' },
    ]);
    expect(arena.scouts).toEqual([
      { faction: 'Glm', model: GLM, films: [{ id: 'scout-a', when: 1000, map: 'faultline', result: 'won', opponents: ['claude-opus-5.5 side 0'], tagline: 'GLM boards an army',
        summary: 'GLM boarded everything. Then it won.', notes: [{ title: 'Boarding', text: 'GLM flashed six.' }, { title: 'Both', text: 'A brawl.' }] }],
        last: { id: 'scout-a', when: 1000, debrief: 'Next time: hold charge.', designs: [{ name: 'soldier', kind: 'bot', blob: 'bbbb', source: 'v2' }] } },
      { faction: 'Newbie', model: 'x/new', films: [] },
    ]);
    expect(JSON.stringify(arena)).not.toMatch(/INTEREST|Secret|Void|Later/);
  });
});
