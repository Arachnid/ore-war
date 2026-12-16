// The writers' room: the prompt, the checks on a script (no spoilers, known notes, the cast), and the call with a
// stand-in model that gets one chance to mend its faults.
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { main } from '../src/cli';
import type { NotesFile } from '../src/commentary/notes';
import { playMs, type ShotsFile } from '../src/commentary/shots';
import type { TournamentContext } from '../src/commentary/form';
import { OUTRO_HOLD_MS, SETTING_MS, checkScript, coldOpen, settingShot, withRoomToSet, spanText, stockPhrase, talkShare, withOutro, writeLines, writersPrompt } from '../src/commentary/writers';
import type { CompleteRequest, Completion, ModelAdapter } from '../src/harness/adapters/types';
import type { Replay } from '../src/replay/format';
import { parseReplay } from '../src/replay/reader';

const SHA = 'ab'.repeat(32);
const cast = [{ name: 'Jax', role: 'caller' }, { name: 'Ada', role: 'analyst' }];
const notes: NotesFile = { version: 1, replay: SHA, author: 'hand', summary: 'Red wins at tick 500.', notes: [
  { id: 1, tick: 10, kind: 'economy', title: 'Both open with miners', text: 'Each base builds two miners first.', confidence: 'seen', evidence: ['tick 10: red builds a miner'] },
  { id: 2, tick: 200, endTick: 260, kind: 'combat', title: 'Blue raid fails', text: 'Blue sends two attackers; both die.', confidence: 'seen' },
  { id: 3, tick: 480, kind: 'turning-point', title: 'Red breaks through', text: 'Red destroys the base.', confidence: 'inferred' },
] } as NotesFile;
const shots: ShotsFile = { version: 1, replay: SHA, author: 'hand', title: 'Red rises', shots: [
  { from: 470, to: 500, speed: 10, camera: { x: 5, y: 5, zoom: 3 }, narration: 'The end.', notes: [3] },
  { from: 0, to: 199, speed: 100, camera: { fit: 'map' }, narration: '' },
  { from: 200, to: 260, speed: 20, camera: { fit: { x: 0, y: 0, width: 10, height: 10 } }, view: 1, narration: 'The raid.', notes: [2] },
] };
let replay: Replay;
beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'writers-test-'));
  expect(await main(['run', join(__dirname, '..', 'examples/scripted.json'), '--out', dir, '--ticks', '600'], () => {})).toBe(0);
  replay = parseReplay(new Uint8Array(readFileSync(join(dir, 'match-1.replay.gz'))));
});

/** A stand-in model that hands in the scripts it is given, one a call, and records what it was asked. */
function model(...scripts: unknown[]): ModelAdapter & { asked: CompleteRequest[] } {
  const asked: CompleteRequest[] = [];
  return { asked, complete: async (req): Promise<Completion> => {
    asked.push(structuredClone(req));
    const s = scripts.shift();
    if (s === undefined) return { content: [{ type: 'text', text: 'I have nothing more.' }], stop: 'end', usage: { input: 1000, output: 10 } };
    return { content: [{ type: 'tool_use', id: `t${asked.length}`, name: 'write_script', input: s }], stop: 'tool_use', usage: { input: 1000, output: 200 } };
  } };
}

describe("the writers' room", () => {
  it('knows the cold open, and tells the model what each shot may know', () => {
    expect(coldOpen(shots)).toBe(true);
    expect(coldOpen({ ...shots, shots: shots.shots.slice(1) })).toBe(false);
    const p = writersPrompt({ replay, notes, shots, cast });
    expect(p).toContain('0. Jax: caller\n1. Ada: analyst');
    expect(p).toContain('Shot 1 (the cold open): ticks 470 to 500 (0:47 to 0:50) at 10 a second, 3.1 s on screen. Close on (5,5).');
    expect(p).toContain('Shot 2: ticks 0 to 199 (0:00 to 0:19) at 100 a second, 2.0 s on screen. The whole map.\n    Notes known by now: 1.');
    expect(p).toContain('Shot 3: ticks 200 to 260 (0:20 to 0:26) at 20 a second, 3.0 s on screen. The area from (0,0), 10 by 10 cells. Seen through faction 1\'s eyes (fog of war).');
    expect(p).toMatch(/The map is drawn as .* saw it, and labelled so: dark where it had never looked/);
    expect(p).toContain('Notes known by now: 1, 2.');
    expect(p).toContain('[2] tick 200-260 (0:20 to 0:26, 6 s), combat, seen: Blue raid fails');
    expect(p).toContain('[1] tick 10 (at 0:01), economy');
    expect(p).not.toContain('Red wins at tick 500.'); // the summary gives the result away
    expect(p).toMatch(/\n\d+ = \w+'s Miner Alpha \("\w+'s first miner"\), from 0:\d\d\n/); // the id-to-name table
  });

  it('turns down lines that say ticks or unit ids, and follows a unit by its name', () => {
    const bot = replay.ticks[100].units.find((u) => u[1] === 0)![0];
    const r = checkScript({ lines: [
      { shot: 2, speaker: 0, text: 'At tick 150 the miners roll out.', notes: [1] },
      { shot: 2, speaker: 1, text: `Watch unit ${bot}.`, notes: [1] },
      { shot: 2, speaker: 1, text: `And ${bot} too.`, notes: [1] },
      { shot: 2, speaker: 0, text: 'Fifteen seconds in, the miners roll out.', notes: [1] },
    ] }, shots, notes, cast, new Set([bot]));
    expect(r.lines[1].map((l) => l.text)).toEqual(['Fifteen seconds in, the miners roll out.']);
    expect(r.faults).toHaveLength(3);
    expect(r.faults[0]).toContain('"tick 150" (say match time');
    expect(r.faults[1]).toContain(`"unit ${bot}" (name the bot, not its id)`);
    expect(r.faults[2]).toContain(`"${bot}" (that is a unit id`);
    const follow = { ...shots, shots: [{ ...shots.shots[1], camera: { follow: bot, zoom: 2 } }] };
    expect(writersPrompt({ replay, notes, shots: follow, cast })).toMatch(new RegExp(`Following unit ${bot} \\((Miner|Fighter|Tug|Scout) [A-Z]\\w+\\)\\.`));
  });

  it('turns down the stock lines every broadcast uses', () => {
    const r = checkScript({ lines: [
      { shot: 2, speaker: 0, text: 'They met last week and Red won. Blue wants that one back.', notes: [1] },
      { shot: 2, speaker: 1, text: 'Back to the start!', notes: [1] },
      { shot: 2, speaker: 0, text: 'Last time Blue lost its base to a single raider.', notes: [1] },
    ] }, shots, notes, cast);
    expect(r.lines[1].map((l) => l.text)).toEqual(['Last time Blue lost its base to a single raider.']);
    expect(r.faults).toHaveLength(2);
    expect(r.faults[0]).toContain('"wants that one back" is a stock line');
    expect(r.faults[1]).toContain('"Back to the start" is a stock line');
    expect(stockPhrase('MiMo wants it back.')).toBe('wants it back');
    expect(stockPhrase('Red takes the ore back to base.')).toBeNull();
  });

  it('keeps the lines that pass and says what is wrong with the rest', () => {
    const r = checkScript({ lines: [
      { shot: 1, speaker: 0, text: '[excited] Look at that!', notes: [3] },      // the cold open may show the end
      { shot: 2, speaker: 1, text: 'Miners first.', notes: [1] },
      { shot: 2, speaker: 0, text: 'And red wins it.', notes: [3] },             // a spoiler
      { shot: 3, speaker: 2, text: 'Who am I?', notes: [] },
      { shot: 4, speaker: 0, text: 'Nowhere.', notes: [] },
      { shot: 3, speaker: 0, text: '[sighs]', notes: [] },
      { shot: 3, speaker: 1, text: 'Gone.', notes: [9] },
      { shot: 3, speaker: 0, text: 'x'.repeat(301), notes: [] },
      { shot: 3, speaker: 1, text: 'Both raiders down.', notes: [2, 2] },
    ] }, shots, notes, cast);
    expect(r.lines).toEqual([
      [{ speaker: 0, text: '[excited] Look at that!', notes: [3] }],
      [{ speaker: 1, text: 'Miners first.', notes: [1] }],
      [{ speaker: 1, text: 'Both raiders down.', notes: [2] }],
    ]);
    expect(r.faults).toEqual([
      'line 3 (shot 2, "And red wins it."): note 3 is about tick 480, after shot 2 (which reaches tick 199): that gives away what happens later',
      'line 4 (shot 3, "Who am I?"): speaker must be 0 to 1',
      'line 5 (shot 4, "Nowhere."): shot must be a shot\'s number, 1 to 3',
      'line 6 (shot 3, "[sighs]"): text must say something',
      'line 7 (shot 3, "Gone."): there is no note 9',
      `line 8 (shot 3, "${'x'.repeat(49)}…"): text is 301 characters; at most 300`,
    ]);
    expect(checkScript({}, shots, notes, cast).faults).toEqual(['write_script needs "lines": a list of {shot, speaker, text, notes}']);
  });

  it('sends a faulty script back once, and keeps the mended one', async () => {
    const first = { lines: [{ shot: 2, speaker: 0, text: 'Red wins!', notes: [3] }, { shot: 2, speaker: 1, text: 'Miners first.', notes: [1] }] };
    const second = { lines: [{ shot: 2, speaker: 0, text: 'Here we go.', notes: [] }, { shot: 2, speaker: 1, text: 'Miners first.', notes: [1] }, { shot: 3, speaker: 0, text: 'The raid!', notes: [2] }] };
    const m = model(first, second);
    const r = await writeLines({ replay, notes, shots, adapter: m, model: 'anthropic/claude-opus-5.5', cast });
    expect(m.asked).toHaveLength(2);
    const back = m.asked[1].messages.at(-1)!.content[0];
    expect(back).toMatchObject({ type: 'tool_result', id: 't1', isError: true });
    expect((back as { text: string }).text).toContain('note 3 is about tick 480, after shot 2');
    expect(r.dropped).toEqual([]);
    expect(r.file!.cast).toEqual(cast);
    // and the closing shot, added after the cut: no lines, the closing card with no takeaways (no debriefs here)
    expect(r.file!.shots.map((s) => s.lines?.map((l) => l.text))).toEqual([undefined, ['Here we go.', 'Miners first.'], ['The raid!'], undefined]);
    expect(r.file!.shots[3]).toMatchObject({ from: replay.ticks.length - 1, to: replay.ticks.length - 1, speed: 0, camera: { fit: 'map' }, hud: false, outro: { takeaways: [] } });
    expect(r.file!.shots[2]).toMatchObject({ narration: 'The raid.', view: 1 });
    expect(r.calls).toBe(2);
    expect(r.usd).toBeCloseTo((2000 * 4 + 400 * 20) / 1e6, 6); // the catalogue price of Opus 5.5
  });

  it('closes on a card with each side\'s takeaway, copied from its debrief, and lines that may say how it ended', async () => {
    const said = (text: string) => [{ role: 'user', content: [{ type: 'text', text: 'The match is over.' }] }, { role: 'assistant', content: [{ type: 'reasoning', text: 'Think.' }, { type: 'text', text }] }];
    const debriefed: Replay = { ...replay, debriefs: [
      { k: 'debrief', faction: 0, transcript: said('We won.\n\n**Next time**\n- Keep two miners on the far deposit, and build the guard before tick 300.') },
      { k: 'debrief', faction: 1, transcript: said('We lost: our raid went in with half-empty batteries.') },
    ] };
    const closing = withOutro(shots, debriefed), last = closing.shots.length;
    expect(withOutro(closing, debriefed)).toBe(closing); // once only
    expect(closing.shots[3]).toEqual({ from: replay.ticks.length - 1, to: replay.ticks.length - 1, speed: 0, holdMs: OUTRO_HOLD_MS, camera: { fit: 'map' }, narration: '', hud: false, outro: { takeaways: [] } });
    const p = writersPrompt({ replay: debriefed, notes, shots: closing, cast });
    expect(p).toContain(`The last shot, shot ${last}, is the sign-off`);
    expect(p).toContain('Keep two miners on the far deposit'); // its last words in the debrief, as written
    expect(p).toContain('The closing card is up (see The closing).');
    const first = { lines: [{ shot: 4, speaker: 1, text: 'Red takes it, and the lesson is in the miners.', notes: [3] }],
      takeaways: [{ faction: 0, text: 'Keep two miners on the far deposit, and build the guard early.' }, { faction: 1, text: 'our raid went in with half-empty batteries' }, { faction: 1, text: 'again' }] };
    const r1 = checkScript(first, closing, notes, cast, new Set(), undefined, undefined, debriefed);
    expect(r1.lines[3]).toEqual([{ speaker: 1, text: 'Red takes it, and the lesson is in the miners.', notes: [3] }]); // after the end: any note
    expect(r1.takeaways).toEqual([{ faction: 1, text: 'our raid went in with half-empty batteries' }]);
    expect(r1.faults).toEqual([
      'takeaway 1 (faction 0, "Keep two miners on the far deposit, and build the…"): those words are not in that side\'s debrief word for word: copy a stretch of it exactly',
      'takeaway 3: faction 1 has a takeaway already',
    ]);
    const mended = { ...first, takeaways: [{ faction: 1, text: 'our raid went in with half-empty batteries' }, { faction: 0, text: 'Next time Keep two miners on the far deposit, and build the guard before tick 300.' }] };
    const r = await writeLines({ replay: debriefed, notes, shots, adapter: model(first, mended), model: 'anthropic/claude-opus-5.5', cast });
    // Markdown in the debrief does not count against the copy; the takeaways go on the card in faction order.
    expect(r.file!.shots[3].outro).toEqual({ takeaways: [{ faction: 0, text: 'Next time Keep two miners on the far deposit, and build the guard before tick 300.' }, { faction: 1, text: 'our raid went in with half-empty batteries' }] });
    expect(r.file!.shots[3].lines?.map((l) => l.text)).toEqual(['Red takes it, and the lesson is in the miners.']);
    expect(checkScript({ lines: [], takeaways: 'x' }, closing, notes, cast).faults).toEqual(['takeaways must be a list of {faction, text}']);
  });

  it('drops what is still wrong after the second try, and fails with nothing to keep', async () => {
    const bad = { lines: [{ shot: 2, speaker: 0, text: 'Red wins!', notes: [3] }, { shot: 2, speaker: 1, text: 'Miners.', notes: [1] }] };
    const r = await writeLines({ replay, notes, shots, adapter: model(bad, bad), model: 'm', cast });
    expect(r.file!.shots[1].lines).toEqual([{ speaker: 1, text: 'Miners.', notes: [1] }]);
    expect(r.dropped).toHaveLength(1);
    expect(r.usd).toBeNull();
    const none = await writeLines({ replay, notes, shots, adapter: model(), model: 'm', cast });
    expect(none).toMatchObject({ file: null, error: 'the model did not hand in a script', calls: 2 });
    const broken: ModelAdapter = { complete: async () => { throw new Error('503 from upstream'); } };
    expect(await writeLines({ replay, notes, shots, adapter: broken, model: 'm', cast })).toMatchObject({ file: null, error: 'the model could not be called: 503 from upstream' });
  });

  it('says spans of ticks in match time, minutes and seconds', () => {
    expect(spanText(1508)).toBe('at 2:30');
    expect(spanText(1508, 3338)).toBe('2:30 to 5:33, 3 min 3 s');
    expect(spanText(2280, 2880)).toBe('3:48 to 4:48, 1 min');
    expect(spanText(1054, 1260)).toBe('1:45 to 2:06, 21 s');
  });

  it('turns down lengths of time the match could not hold, and counts of ticks', () => {
    const r = checkScript({ lines: [
      { shot: 2, speaker: 0, text: 'It stands there for the last fifteen minutes!', notes: [] },
      { shot: 2, speaker: 1, text: 'One word every 64 ticks.', notes: [] },
      { shot: 2, speaker: 0, text: 'Half a minute of quiet.', notes: [] },
    ] }, shots, notes, cast, new Set(), 600);
    expect(r.faults).toHaveLength(2);
    expect(r.faults[0]).toContain('"fifteen minutes" is longer than the whole match, which is 1:00 long');
    expect(r.faults[1]).toContain('"64 ticks" (say it in seconds');
    expect(r.lines[1].map((l) => l.text)).toEqual(['Half a minute of quiet.']);
  });

  it('asks once for room when the lines would fill the film, and keeps the shorter script', async () => {
    const long = 'x'.repeat(140);
    const crowded = { lines: [{ shot: 1, speaker: 0, text: long, notes: [] }, { shot: 2, speaker: 1, text: long, notes: [] }, { shot: 3, speaker: 0, text: long, notes: [] }] };
    const roomy = { lines: [{ shot: 1, speaker: 0, text: 'Look at that.', notes: [] }] };
    expect(talkShare(shots, [[{ speaker: 0, text: long }], [{ speaker: 1, text: long }], [{ speaker: 0, text: long }]])).toBeGreaterThan(0.78);
    const m = model(crowded, roomy);
    const r = await writeLines({ replay, notes, shots, adapter: m, model: 'm', cast });
    expect(m.asked).toHaveLength(2);
    expect((m.asked[1].messages.at(-1)!.content[0] as { text: string }).text).toMatch(/The lines fill about \d+% of the film's running time\. Aim for about 65%/);
    expect(r.file!.shots[0].lines).toEqual([{ speaker: 0, text: 'Look at that.', notes: [] }]);
  });

  it('gives the tale of the tape its place after the cold open, when there is a form guide', () => {
    const form = [{ faction: 'Red', model: 'a/red', played: 12, won: 9, recent: [], meetings: [{ opponent: 'Blue', played: 1, won: 0, lost: 1, drew: 0 }] },
      { faction: 'Blue', model: 'b/blue', played: 1, won: 1, recent: [], meetings: [{ opponent: 'Red', played: 1, won: 1, lost: 0, drew: 0 }] }];
    const p = writersPrompt({ replay, notes, shots, cast, form });
    expect(p).toContain('# The tale of the tape');
    expect(p).toContain('over the shot that sets the scene (shot 2, the first after the cold open)');
    expect(p).toContain('Take two or three lines to say who these contestants are coming in');
    expect(p).not.toContain('# The tournament');
    expect(writersPrompt({ replay, notes, shots, cast })).not.toContain('# The tale of the tape');
    expect(p).toContain('no "how did it come to this", "let\'s rewind"');
  });

  const tournament: TournamentContext = {
    name: 'Open Weights Cup Dec 2026', stage: 'Semi-final', format: '8 models. 4 Swiss rounds, then the top 4 play knockout playoffs.',
    stakes: 'Knockout: the winner goes through to the final, the loser is out.', table: [{ name: 'Red', won: 4, lost: 0, drew: 0 }, { name: 'Blue', won: 3, lost: 1, drew: 0 }],
    sides: [{ faction: 'Red', rank: 1, won: 4, lost: 0, drew: 0, games: [{ stage: 'Round 1', opponent: 'Kimi', result: 'won' }] },
      { faction: 'Blue', rank: 2, won: 3, lost: 1, drew: 0, games: [{ stage: 'Round 1', opponent: null, result: 'bye' }] }],
  };

  it('puts a tournament game\'s tournament, stage and records first in the tale of the tape', () => {
    const p = writersPrompt({ replay, notes, shots, cast, tournament });
    expect(p).toContain('# The tale of the tape');
    expect(p).toContain('This match is a game of a tournament, and that comes first: say which tournament it is and which game');
    expect(p).toContain('# The tournament');
    expect(p).toContain('This match is the Semi-final of the Open Weights Cup Dec 2026.');
    expect(p).toContain('What this match decides: Knockout: the winner goes through to the final');
    expect(p).toContain('Red in this tournament so far: 4 won, 0 lost, 1st in the standings.');
    expect(p).toContain('  - Round 1: a bye (no opponent, counted as a win)');
    expect(p).toContain('a line that rests only on the tournament');
    expect(p).not.toContain('# Form coming in');
  });

  it('gives the shot after the cold open time enough to set the scene', async () => {
    expect(settingShot(shots)).toBe(1);
    expect(settingShot({ ...shots, shots: shots.shots.slice(1) })).toBe(0);
    // A moving shot plays slower, its ticks the same.
    const roomy = withRoomToSet(shots, SETTING_MS.tournament);
    expect(roomy.shots[1]).toMatchObject({ from: 0, to: 199, speed: 8 });
    expect(playMs(roomy.shots[1])).toBeGreaterThanOrEqual(SETTING_MS.tournament);
    expect(roomy.shots[0]).toBe(shots.shots[0]);
    // A still holds; a shot long enough already, or a cut with only its closing card, is left as it is.
    const still = withRoomToSet({ ...shots, shots: [shots.shots[0], { ...shots.shots[1], speed: 0, holdMs: 1000 }] }, 15_000);
    expect(still.shots[1].holdMs).toBe(15_000);
    const slowest = withRoomToSet({ ...shots, shots: [shots.shots[0], { ...shots.shots[1], to: 9, speed: 1 }] }, 15_000);
    expect(slowest.shots[1]).toMatchObject({ speed: 1, holdMs: 5000 });
    expect(withRoomToSet(roomy, SETTING_MS.form)).toBe(roomy);
    const closing = withOutro({ ...shots, shots: [] }, replay);
    expect(withRoomToSet(closing, 15_000)).toBe(closing);
    // The writers' room makes the room, and says so.
    const m = model({ lines: [{ shot: 2, speaker: 0, text: 'Welcome to the semi-final of the Open Weights Cup.', notes: [] }] });
    const r = await writeLines({ replay, notes, shots, adapter: m, model: 'm', cast, tournament });
    expect(r.file!.shots[1].speed).toBe(8);
    expect(m.asked[0].system).toMatch(/Shot 2: ticks 0 to 199 \(0:00 to 0:19\) at 8 a second, 25\.0 s on screen/);
    const f = await writeLines({ replay, notes, shots, adapter: model({ lines: [{ shot: 1, speaker: 0, text: 'Hello.', notes: [] }] }), model: 'm', cast,
      form: [{ faction: 'Red', model: 'a/red', played: 2, won: 1, recent: [], meetings: [] }] });
    expect(playMs(f.file!.shots[1])).toBeGreaterThanOrEqual(SETTING_MS.form);
    expect(f.file!.shots[1].speed).toBe(13);
    const none = await writeLines({ replay, notes, shots, adapter: model({ lines: [{ shot: 1, speaker: 0, text: 'Hello.', notes: [] }] }), model: 'm', cast });
    expect(none.file!.shots[1].speed).toBe(100);
  });
});
