// The form guide: read from untrusted JSON (what does not fit is left out), and written for the writers' room.
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { main } from '../src/cli';
import { FORM_LIMITS, TOURNAMENT_LIMITS, formText, readForm, readTournament, tournamentText, type Form } from '../src/commentary/form';
import type { NotesFile } from '../src/commentary/notes';
import type { ShotsFile } from '../src/commentary/shots';
import { writersPrompt } from '../src/commentary/writers';
import type { Replay } from '../src/replay/format';
import { parseReplay } from '../src/replay/reader';

const DAY = Date.UTC(2026, 11, 12, 15);
const FORM: Form[] = [
  { faction: 'Red', model: 'anthropic/claude-opus-5.5', played: 6, won: 4,
    recent: [{ id: 'm6', when: DAY, map: 'faultline', result: 'won', opponents: ['openai/gpt-6.2-sol'] }, { id: 'm5', when: DAY - 86_400_000, map: 'ridge', result: 'drew', opponents: ['anthropic/claude-sonnet-5.5'] }],
    meetings: [{ opponent: 'Blue', played: 2, won: 1, lost: 0, drew: 1, last: { id: 'm5', when: DAY - 86_400_000, map: 'ridge', result: 'drew', opponents: ['anthropic/claude-sonnet-5.5'],
      title: 'Stalemate on the Ridge', summary: 'Both turtled; neither base took a hit.', notes: [{ title: 'Walls first', text: 'Red spent its first 300 ore on guards.' }] } }] },
  { faction: 'Blue', model: 'anthropic/claude-sonnet-5.5', played: 0, won: 0, recent: [], meetings: [{ opponent: 'Red', played: 0, won: 0, lost: 0, drew: 0 }] },
];

describe('the form guide', () => {
  it('reads what fits and leaves out the rest', () => {
    expect(readForm(FORM)).toEqual(FORM);
    expect(readForm('nope')).toEqual([]);
    const messy = readForm([
      null, { faction: 'X' },
      { faction: '  Gold\n  team ', model: 'm', played: 1, won: 0, recent: [{ id: 'a', when: 1, map: 'm', result: 'won', opponents: ['o', 7] }, { id: 'b', when: 1, map: 'm', result: 'crushed', opponents: [] }],
        meetings: [{ opponent: 'Red', played: -1, won: 0, lost: 0, drew: 0 }, { opponent: 'Red', played: 1, won: 1, lost: 0, drew: 0, last: { id: 'c', when: 2, map: 'm', result: 'won', opponents: [], notes: [{ title: 'T', text: 'x'.repeat(900) }, { title: '', text: 'no title' }] } }] },
    ]);
    expect(messy).toHaveLength(1);
    expect(messy[0].faction).toBe('Gold team');
    expect(messy[0].recent).toEqual([{ id: 'a', when: 1, map: 'm', result: 'won', opponents: ['o'] }]);
    expect(messy[0].meetings).toHaveLength(1);
    expect(messy[0].meetings[0].last!.notes).toEqual([{ title: 'T', text: 'x'.repeat(FORM_LIMITS.text) }]);
  });

  it('is written out for the writers', () => {
    const t = formText(FORM);
    expect(t).toContain('Red (anthropic/claude-opus-5.5): 6 matches before this one, 4 won.');
    expect(t).toContain('  - 2026-12-12, faultline: won against openai/gpt-6.2-sol');
    expect(t).toContain('Against Blue: 2 meetings before this one: 1 won, 0 lost, 1 drawn.');
    expect(t).toContain('Their last meeting, 2026-12-11 on ridge: Red drew. The film of it was called "Stalemate on the Ridge".');
    expect(t).toContain('    - Walls first: Red spent its first 300 ore on guards.');
    expect(t).toContain('Blue (anthropic/claude-sonnet-5.5): its first match here.');
    expect(t).toContain('Has never played Red before.');
    expect(formText([])).toBe('');
  });
});

describe("the form guide in the writers' room", () => {
  let replay: Replay;
  const SHA = 'ab'.repeat(32);
  const notes = { version: 1, replay: SHA, author: 'hand', notes: [{ id: 1, tick: 10, kind: 'economy', title: 'Miners', text: 'Both dig.', confidence: 'seen' }] } as NotesFile;
  const shots: ShotsFile = { version: 1, replay: SHA, author: 'hand', title: 'T', shots: [{ from: 0, to: 100, speed: 50, camera: { fit: 'map' }, narration: '' }] };
  beforeAll(async () => {
    const dir = mkdtempSync(join(tmpdir(), 'form-test-'));
    expect(await main(['run', join(__dirname, '..', 'examples/scripted.json'), '--out', dir, '--ticks', '200'], () => {})).toBe(0);
    replay = parseReplay(new Uint8Array(readFileSync(join(dir, 'match-1.replay.gz'))));
  });

  it('is in the prompt, and lines may rest on it', () => {
    const cast = [{ name: 'Jax' }, { name: 'Ada' }];
    const p = writersPrompt({ replay, notes, shots, cast, form: FORM });
    expect(p).toContain('# Form coming in');
    expect(p).toContain('Stalemate on the Ridge');
    expect(p).toContain('So may a line that rests only on the form guide');
    const without = writersPrompt({ replay, notes, shots, cast });
    expect(without).not.toContain('# Form coming in');
    expect(without).not.toContain('form guide');
  });

});

describe('the tournament a match is part of', () => {
  it('keeps what holds together from untrusted JSON, cut to size, and says it for the writers', () => {
    expect(readTournament(null)).toBeNull();
    expect(readTournament({ name: 'Cup' })).toBeNull(); // no stage
    const t = readTournament({
      name: 'Open Weights Cup Dec 2026', stage: 'Final', description: 'x'.repeat(500), format: 'Four models.', stakes: 'The winner takes the cup.', extra: 1,
      table: [{ name: 'GLM', won: 3, lost: 0, drew: 0 }, { name: 'bad', won: -1, lost: 0, drew: 0 }, 'junk'],
      sides: [
        { faction: 'GLM', rank: 1, won: 3, lost: 0, drew: 1, games: [{ stage: 'Round 1', opponent: 'Kimi', result: 'won' }, { stage: 'Round 2', opponent: null, result: 'bye' }, { stage: 'Round 3', opponent: 'X', result: 'crushed' }, { stage: 'Round 3', result: 'won' }] },
        { faction: 'Muse', rank: null, won: 0, lost: 0, drew: 0, games: [] },
        { faction: 'No record' },
      ],
    })!;
    expect(t.description).toHaveLength(TOURNAMENT_LIMITS.description);
    expect(t.table).toEqual([{ name: 'GLM', won: 3, lost: 0, drew: 0 }]);
    expect(t.sides.map((s) => [s.faction, s.rank, s.games.length])).toEqual([['GLM', 1, 2], ['Muse', null, 0]]);
    expect(t).not.toHaveProperty('extra');
    const text = tournamentText(t);
    expect(text).toContain('This match is the Final of the Open Weights Cup Dec 2026.');
    expect(text).toContain('How it runs: Four models.\n\nWhat this match decides: The winner takes the cup.');
    expect(text).toContain('  1. GLM: 3 won, 0 lost');
    expect(text).toContain('GLM in this tournament so far: 3 won, 0 lost, 1 drawn, 1st in the standings.\n  - Round 1: beat Kimi\n  - Round 2: a bye');
    expect(text).toContain('Muse in this tournament so far: this is its first game.');
    expect(tournamentText({ ...t, table: [], format: '', stakes: '', sides: [{ faction: 'A', rank: 2, won: 1, lost: 1, drew: 1, games: [{ stage: 'Round 1', opponent: 'B', result: 'walkover' }, { stage: 'Round 2', opponent: 'C', result: 'lost' }, { stage: 'Round 3', opponent: 'D', result: 'drew' }] }] }))
      .toContain('No game of the tournament had been decided before this one.\n\nA in this tournament so far: 1 won, 1 lost, 1 drawn, 2nd in the standings.\n  - Round 1: won: B withdrew\n  - Round 2: lost to C\n  - Round 3: drew with D');
  });
});
