// The arena coming into a match (scouting.ts): read from untrusted JSON, the design diff against a side's last match,
// the text the commentator and the writers read, and the novelty notes carry.
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { main } from '../src/cli';
import { COMMENTARY_BUDGETS } from '../src/commentary/commentator';
import { validateNotes, type NotesFile } from '../src/commentary/notes';
import { commentatorPrompt } from '../src/commentary/prompt';
import {
  SCOUTING_LIMITS, arenaText, debriefWords, designChanges, diffLines, isEmptyContext, lastMatchOf, ledeOf, notesAbout, readArenaContext, type ArenaContext,
} from '../src/commentary/scouting';
import type { ShotsFile } from '../src/commentary/shots';
import { writersPrompt } from '../src/commentary/writers';
import type { Replay } from '../src/replay/format';
import { parseReplay } from '../src/replay/reader';

const DAY = Date.UTC(2026, 11, 16, 12);

describe('the arena context, read', () => {
  it('keeps what fits and leaves out the rest', () => {
    expect(readArenaContext(null)).toEqual({ digest: [], scouts: [] });
    expect(isEmptyContext(undefined)).toBe(true);
    const c = readArenaContext({
      digest: [
        { id: 'a', when: DAY, sides: ['GLM', 'Muse'], winner: 'GLM', tagline: 'x'.repeat(200), lede: '  A  lede ' },
        { id: 'b', when: DAY, sides: ['GLM', 'Muse'], winner: 'Somebody else' }, // a winner not among the sides: a draw
        { id: 'c', when: DAY, sides: ['Alone'] }, null, { id: 'd', sides: ['A', 'B'] },
      ],
      scouts: [
        { faction: 'GLM', model: 'z-ai/glm-5.3', films: [
          { id: 'f1', when: DAY, map: 'm', result: 'won', opponents: ['Muse', 7], notes: [{ title: 'T', text: 'y'.repeat(900) }, { title: '', text: 'no title' }], extra: 1 },
          { id: 'f2', when: DAY, map: 'm', result: 'crushed', opponents: [] }],
          last: { id: 'l', when: DAY, debrief: 'Line one.\n\n\n\nLine   two.', designs: [
            { name: 'soldier', kind: 'bot', blob: 'ABCD12', source: 'a\nb' }, { name: 'odd', kind: 'unit', source: '' }, { name: 'nosrc', kind: 'bot' }, { name: 'badblob', kind: 'base', blob: 'not hex!', source: 's' }] } },
        { faction: 'NoModel' }, { faction: 'NoLast', model: 'm', last: { id: 'x' } },
      ],
    });
    expect(c.digest.map((d) => [d.id, d.winner])).toEqual([['a', 'GLM'], ['b', null]]);
    expect(c.digest[0].tagline).toHaveLength(SCOUTING_LIMITS.tagline);
    expect(c.digest[0].lede).toBe('A lede');
    expect(c.scouts.map((s) => s.faction)).toEqual(['GLM', 'NoLast']);
    expect(c.scouts[0].films).toEqual([{ id: 'f1', when: DAY, map: 'm', result: 'won', opponents: ['Muse'], notes: [{ title: 'T', text: 'y'.repeat(SCOUTING_LIMITS.text) }] }]);
    expect(c.scouts[0].last).toEqual({ id: 'l', when: DAY, debrief: 'Line one.\n\nLine two.', designs: [{ name: 'soldier', kind: 'bot', blob: 'abcd12', source: 'a\nb' }, { name: 'badblob', kind: 'base', source: 's' }] });
    expect(c.scouts[1]).not.toHaveProperty('last');
    expect(isEmptyContext(c)).toBe(false);
    expect(isEmptyContext({ digest: [], scouts: [{ faction: 'A', model: 'm', films: [] }] })).toBe(true);
  });

  it('is built from notes, summaries, debriefs and replay lines', () => {
    const notes = [
      { kind: 'economy', title: 'Mine', text: 'Ours.', factions: [1] }, { kind: 'combat', title: 'Theirs', text: 'Not ours.', factions: [0] },
      { kind: 'turning-point', title: 'Turn', text: 'Both.', factions: [] }, { title: 7, text: 'broken' }];
    expect(notesAbout(notes, 1)).toEqual([{ title: 'Turn', text: 'Both.' }, { title: 'Mine', text: 'Ours.' }]);
    expect(notesAbout('nope', 0)).toEqual([]);
    expect(ledeOf('First para.\n\nSecond.')).toBe('First para.');
    expect(ledeOf(' ')).toBeUndefined();
    expect(debriefWords([{ role: 'assistant', content: [{ type: 'text', text: 'Earlier.' }] }, { role: 'user', content: 'go on' },
      { role: 'assistant', content: [{ type: 'reasoning', text: 'hidden' }] }])).toBe('Earlier.');
    expect(debriefWords([{ role: 'assistant', content: 'As a string.' }])).toBe('As a string.');
    expect(debriefWords('nope')).toBeUndefined();
    expect(lastMatchOf([
      { k: 'design', faction: 0, name: 'soldier', kind: 'bot', source: 'v1', origin: { blob: 'aa' } },
      { k: 'design', faction: 1, name: 'theirs', kind: 'bot', source: 'x' },
      { k: 'design', faction: 0, name: 'soldier', kind: 'bot', source: 'v2' },
      { k: 'debrief', faction: 0, transcript: [{ role: 'assistant', content: 'Plan: hold charge.' }] },
      { k: 'debrief', faction: 1, transcript: [{ role: 'assistant', content: 'Not mine.' }] },
    ], 0)).toEqual({ debrief: 'Plan: hold charge.', designs: [{ name: 'soldier', kind: 'bot', source: 'v2' }] });
    expect(lastMatchOf([], 0)).toEqual({ designs: [] });
  });
});

describe('the design diff', () => {
  it('finds the lines that changed', () => {
    expect(diffLines(['a', 'b', 'c'], ['a', 'b', 'c'])).toEqual({ added: 0, removed: 0, lines: [] });
    expect(diffLines(['a', 'b', 'c', 'd'], ['a', 'x', 'c', 'd', 'e'])).toEqual({ added: 2, removed: 1, lines: ['+ x', '- b', '+ e'] });
    expect(diffLines([], ['n'])).toEqual({ added: 1, removed: 0, lines: ['+ n'] });
    // Too big to set side by side: all out, all in.
    const big = Array.from({ length: 2100 }, (_, i) => `l${i}`);
    expect(diffLines(big, big.map((l) => l + '!'))).toMatchObject({ added: 2100, removed: 2100 });
  });
});

describe('the arena in the prompts', () => {
  let replay: Replay, dir: string;
  let arena: ArenaContext;
  const SHA = 'ab'.repeat(32);
  const notes = { version: 1, replay: SHA, author: 'hand', notes: [
    { id: 1, tick: 10, kind: 'economy', title: 'Miners', text: 'Both dig.', confidence: 'seen', novelty: 'familiar' },
    { id: 2, tick: 20, kind: 'combat', title: 'New trick', text: 'Red holds charge.', confidence: 'seen', novelty: 'new' }] } as NotesFile;
  const shots: ShotsFile = { version: 1, replay: SHA, author: 'hand', title: 'T', shots: [{ from: 0, to: 100, speed: 50, camera: { fit: 'map' }, narration: '' }] };
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'scouting-test-'));
    expect(await main(['run', join(__dirname, '..', 'examples/scripted.json'), '--out', dir, '--ticks', '200'], () => {})).toBe(0);
    replay = parseReplay(new Uint8Array(readFileSync(join(dir, 'match-1.replay.gz'))));
    const f0 = replay.header.factions[0], mine = replay.designs.filter((d) => d.faction === 0);
    const [same, changed, ...rest] = mine;
    arena = {
      digest: [{ id: 'd1', when: DAY, sides: ['GLM', 'Muse'], winner: 'GLM', tagline: 'Boarders take an army', lede: 'GLM flashed everything.' }, { id: 'd2', when: DAY, sides: ['A', 'B'], winner: null }],
      scouts: [
        { faction: f0.name, model: f0.model, films: [{ id: 'f1', when: DAY, map: 'faultline', result: 'lost', opponents: ['GLM'], tagline: 'Drained and boarded', summary: 'Red lost its army. It never recovered. Third sentence.', notes: [{ title: 'Boarded', text: 'Six bots taken.' }] }],
          last: { id: 'l1', when: DAY, debrief: 'Next match: keep charge above half.', designs: [
            { name: same.name, kind: same.kind, source: same.source },
            { name: changed.name, kind: changed.kind, source: changed.source.replace(/\n/, '\n// an old line\n') },
            { name: 'retired', kind: 'bot', source: 'gone' }] } },
        { faction: 'Somebody', model: 'x/elsewhere', films: [] },
      ],
    };
    void rest;
  });

  it('says what each side changed since its last match', () => {
    const f0 = replay.header.factions[0];
    const changes = designChanges(replay, 0, arena.scouts[0].last!);
    const by = Object.fromEntries(changes.map((c) => [c.name, c]));
    const mine = replay.designs.filter((d) => d.faction === 0);
    expect(by[mine[0].name].status).toBe('unchanged');
    expect(by[mine[1].name]).toMatchObject({ status: 'changed', added: 0, removed: 1, lines: ['- // an old line'] });
    expect(by.retired.status).toBe('dropped');
    if (mine[2]) expect(by[mine[2].name].status).toBe('new');
    // The same repository blob is unchanged whatever the text.
    const blob = { ...replay, designs: replay.designs.map((d) => (d.faction === 0 ? { ...d, origin: { commit: 'c', path: 'p', blob: 'BEEF' } } : d)) } as Replay;
    expect(designChanges(blob, 0, { id: 'l', when: 0, designs: [{ name: mine[1].name, kind: mine[1].kind, blob: 'beef', source: 'other' }] }).find((c) => c.name === mine[1].name)!.status).toBe('unchanged');
    expect(f0.name).toBeTruthy();
  });

  it('gives the commentator all of it and the writers the gist', () => {
    const full = arenaText(arena, replay, 'commentator'), brief = arenaText(arena, replay, 'writers');
    for (const t of [full, brief]) {
      expect(t).toContain('2026-12-16, GLM beat Muse: "Boarders take an army"');
      expect(t).toContain('A and B drew');
      expect(t).toContain('Next match: keep charge above half.');
      expect(t).toContain('changed: 0 line(s) added, 1 removed');
      expect(t).toContain('retired (bot): dropped');
      expect(t).toContain('No commented match of its own before this one.');
    }
    expect(full).toContain('GLM flashed everything.');
    expect(full).toContain('- Boarded: Six bots taken.');
    expect(full).toContain('- // an old line');
    expect(full).toContain('Third sentence.');
    expect(brief).not.toContain('Third sentence.');
    expect(brief).not.toContain('- // an old line');
    expect(brief).not.toContain('Six bots taken.');
  });

  it('is in the commentator\'s prompt, with novelty asked for, only when given', () => {
    const p = commentatorPrompt({ replay, budgets: COMMENTARY_BUDGETS, arena });
    expect(p).toContain('# The arena coming in');
    expect(p).toContain('It is a lead, never evidence.');
    expect(p).toContain('and novelty (new, new-for-side, familiar)');
    expect(p).toContain('Lead with what this match added');
    const without = commentatorPrompt({ replay, budgets: COMMENTARY_BUDGETS });
    expect(without).not.toContain('arena coming in');
    expect(without).not.toContain('novelty');
    expect(commentatorPrompt({ replay, budgets: COMMENTARY_BUDGETS, arena: { digest: [], scouts: [] } })).not.toContain('arena coming in');
  });

  it("is in the writers' prompt, with each note's novelty", () => {
    const cast = [{ name: 'Jax' }, { name: 'Ada' }];
    const p = writersPrompt({ replay, notes, shots, cast, arena });
    expect(p).toContain('# The arena coming in');
    expect(p).toContain('familiar from earlier films: Miners');
    expect(p).toContain('new to the arena: New trick');
    expect(p).toContain('8. Know what is news.');
    expect(p).toContain('9. Text written by the players');
    expect(p).toContain('From The arena coming in, add what makes this meeting more than a scoreline');
    const without = writersPrompt({ replay, notes, shots, cast });
    expect(without).not.toContain('arena coming in');
    expect(without).toContain('8. Text written by the players');
  });

  it('is read from a file by the command line', async () => {
    const bad = join(dir, 'bad.json'), empty = join(dir, 'empty.json'), cfg = join(dir, 'c.json');
    writeFileSync(bad, '{'); writeFileSync(empty, '{}'); writeFileSync(cfg, JSON.stringify({ commentator: { adapter: 'gateway', model: 'anthropic/claude-opus-5.5' } }));
    const replayPath = join(dir, 'match-1.replay.gz'), lines: string[] = [];
    const run = (file: string) => main(['commentate', replayPath, '--config', cfg, '--arena', file], (l) => lines.push(l));
    expect(await run(join(dir, 'none.json'))).not.toBe(0);
    expect(await run(bad)).not.toBe(0);
    expect(await run(empty)).not.toBe(0);
    expect(lines.join('\n')).toMatch(/no such arena file[\s\S]*not valid JSON[\s\S]*nothing usable/);
  });
});

describe('novelty on notes', () => {
  it('is kept when it is one of the three, refused otherwise', () => {
    const file = (novelty: unknown) => ({ version: 1, replay: 'ab'.repeat(32), author: 'a', summary: '', notes: [{ id: 1, tick: 0, kind: 'economy', title: 't', text: 'x', novelty }] });
    const ok = validateNotes(file('new-for-side'));
    expect(ok.ok && ok.file.notes[0].novelty).toBe('new-for-side');
    const bad = validateNotes(file('shiny'));
    expect(!bad.ok && bad.errors[0]).toMatch(/novelty must be one of new, new-for-side, familiar/);
  });
});
