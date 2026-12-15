// The commentator, with scripted models only: no live model is ever called here.
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'fflate';
import { beforeAll, describe, expect, it } from 'vitest';
import { main } from '../src/cli';
import { ANALYST_TOOLS, Analyst } from '../src/commentary/analyst';
import { COMMENTARY_BUDGETS, CommentatorTools, DRAFT_TOOLS, Draft, runCommentary, type CommentaryProgress } from '../src/commentary/commentator';
import { replayDigest } from '../src/commentary/digest';
import { validateNotes, replayDigest as notesDigest } from '../src/commentary/notes';
import { commentatorPrompt } from '../src/commentary/prompt';
import { SHOT_LIMITS, cutMs, validateShots } from '../src/commentary/shots';
import { HARNESS, RULES } from '../src/config';
import type { Block, CompleteRequest } from '../src/harness/adapters/types';
import { scrubber } from '../src/harness/match';
import type { Replay } from '../src/replay/format';
import { parseReplay } from '../src/replay/reader';
import { Scripted, say, use, type Step } from './fixtures/commentary-script';
import { signalMatch } from './fixtures/signal-match';

/** Every tool result in a conversation, in order, as [text, isError]. */
const results = (req: CompleteRequest): [string, boolean][] => req.messages.flatMap((m) => m.content.flatMap((b) => (b.type === 'tool_result' ? [[b.text, !!b.isError] as [string, boolean]] : [])));
const lastText = (req: CompleteRequest): string => req.messages[req.messages.length - 1].content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n');

let bytes: Uint8Array, replay: Replay, digest: string;
let bot: number, base: number, last: number;
const NOTE = { tick: 20, kind: 'protocol', title: 'The word that starts the walk', text: 'The caller sends one word and the listener walks east for good.', confidence: 'seen', evidence: ['tick 20: the caller sent 0xbeef on channel 2'] };
const SHOT = { from: 10, to: 60, speed: 25, camera: { x: 3, y: 3, zoom: 2 }, narration: 'Two bots wait beside the red base.' };

beforeAll(async () => {
  bytes = await signalMatch();
  replay = parseReplay(bytes);
  digest = await replayDigest(bytes);
  last = replay.ticks.length - 1;
  const row = replay.ticks[50].units;
  bot = row.find((u) => !u[1])![0];
  base = row.find((u) => u[1])![0];
});

const tools = () => new CommentatorTools(new Analyst(replay), new Draft(replay, digest, 'tester'));
const good = async (t: CommentatorTools, name: string, input: unknown = {}): Promise<string> => { const r = await t.call(name, input); expect(r.isError, r.text).toBeFalsy(); return r.text; };
const refused = async (t: CommentatorTools, name: string, input: unknown = {}): Promise<string> => { const r = await t.call(name, input); expect(r.isError, r.text).toBe(true); expect(r.text).toMatch(/^error: /); return r.text; };

describe('one digest for notes and shots', () => {
  it('notes.ts hands on the function digest.ts defines', async () => {
    expect(notesDigest).toBe(replayDigest);
    expect(digest).toBe(createHash('sha256').update(gunzipSync(bytes)).digest('hex'));
  });
});

describe('a whole commentary', () => {
  it('surveys, writes notes and shots, is refused finish, then finishes with files that validate', async () => {
    const progress: CommentaryProgress[] = [];
    const model = new Scripted([
      [say('First the survey.'), use('match_summary')],
      [use('radio', { channel: 2 }), use('counterfactual', { tick: 15, ticks: 30, remove: [{ tick: 20, sender: bot }] })],
      [use('add_note', { ...NOTE, units: [bot], factions: [0], cells: [{ x: 3, y: 5 }] }), use('add_note', { tick: 90, endTick: 95, kind: 'tactic', title: 'An order by touch', text: 'The red base hands its caller a new byte.', confidence: 'inferred' })],
      [use('finish')],
      [use('add_shot', { ...SHOT, notes: [1] }), use('add_shot', { from: 20, to: 20, speed: 0, holdMs: 3000, camera: { follow: bot, zoom: 3 }, view: 0, select: bot, narration: 'The word goes out.', notes: [1], position: 1 })],
      [use('set_summary', { text: 'Red played alone and its bots talked to each other.' }), use('set_title', { text: 'Three signals' }), use('set_tagline', { text: 'Three quiet signals' }), use('list_notes'), use('list_shots')],
      [use('finish'), use('add_note', NOTE)],
    ]);
    const r = await runCommentary({ replay: bytes, adapter: model, model: 'claude-opus-5-5', instructions: 'Keep it short.', onProgress: (p) => progress.push(p) });

    expect(r.error).toBeUndefined();
    expect(r.finished).toBe(true);
    expect(r.stoppedBecause).toBe('finished');
    const notes = validateNotes(r.notes), shots = validateShots(r.shots, { length: replay.ticks.length, factions: 2 });
    expect(notes.ok && shots.ok).toBe(true);
    expect(r.notes).toEqual(notes.ok && notes.file);
    expect(r.shots).toEqual(shots.ok && shots.file);
    expect(r.notes!.replay).toBe(digest);
    expect(r.shots!.replay).toBe(digest);
    expect(r.notes!.author).toBe('claude-opus-5-5');
    expect(r.notes!.notes.map((n) => [n.id, n.tick])).toEqual([[1, 20], [2, 90]]);
    expect(r.notes!.notes[0]).toMatchObject({ units: [bot], factions: [0], cells: [{ x: 3, y: 5 }], confidence: 'seen' });
    expect(r.shots!.title).toBe('Three signals');
    // The shot added at position 1 plays first.
    expect(r.shots!.shots.map((s) => s.from)).toEqual([20, 10]);
    expect(r.shots!.shots[0]).toMatchObject({ speed: 0, holdMs: 3000, view: 0, select: bot, notes: [1] });

    // Usage is every model call's, priced by the model's list price.
    expect(r.usage).toEqual({ calls: 7, input: 7000, cacheRead: 4200, cacheWrite: 700, output: 700 });
    expect(r.usd).toBeCloseTo((2100 * 4 + 4200 * 0.2 + 700 * 5 + 700 * 20) / 1e6, 10);
    expect(r.toolCalls).toBe(15);
    expect(r.budgets).toEqual(COMMENTARY_BUDGETS);
    expect(progress.at(-1)).toMatchObject({ toolCalls: 15, notes: 2, shots: 2 });
    expect(progress.map((p) => p.round)).toEqual(progress.map((_p, i) => i + 1));

    // What the model was shown: the analyst answered, finish said what was missing, and a call after finish was refused.
    const seen = results(model.requests.at(-1)!);
    expect(seen[0][0]).toContain('red');
    expect(seen.find(([t]) => t.startsWith('error: not finished yet'))![0]).toMatch(/no summary \(set_summary\).*no tagline \(set_tagline\).*no title \(set_title\).*no shots \(add_shot\)/);
    expect(seen.some(([t]) => /^added note 1: tick 20, protocol, seen/.test(t))).toBe(true);
    expect(seen.some(([t]) => /^added shot 1 of 2: still on tick 20, hold 3\.0 s; following unit \d+ at zoom 3; as faction 0 saw it; unit \d+ selected; notes 1; 3\.0 s on screen/.test(t))).toBe(true);
    const transcript = JSON.stringify(r.transcript);
    expect(transcript).toContain('Finished: 2 notes, 2 shots');
    expect(transcript).toContain('the commentary is finished: nothing more can be asked or changed');

    // The prompt: the game's own rules text, this match, the instructions; and every tool on offer.
    const first = model.requests[0];
    expect(first.system).toContain('Scrapping:');
    expect(first.system).toContain('Factions: 0 red (scripted), 1 blue (scripted)');
    expect(first.system).toContain(`ticks 0 to ${last}`);
    expect(first.system).toMatch(/Instructions from the person who ordered this commentary:\nKeep it short\.$/);
    expect(first.tools.map((t) => t.name)).toEqual([...ANALYST_TOOLS.map((t) => t.name), 'add_note', 'edit_note', 'remove_note', 'list_notes', 'add_shot', 'edit_shot', 'remove_shot', 'list_shots', 'set_summary', 'set_tagline', 'set_title', 'find_quote', 'finish']);
    expect(lastText(first)).toMatch(/Start with match_summary\.\n\nLeft: 200 tool calls, about 150000 output tokens, \$15\.00 of spend\. So far: 0 notes, 0 shots; summary not set, tagline not set, title not set\./);
  });

  it('cuts the session into rounds, says where the work stands at each, and drops the oldest when the context fills', async () => {
    const steps: Step[] = Array.from({ length: 14 }, (_x, i) => [use('add_note', { ...NOTE, tick: i })]);
    const model = new Scripted(steps, { input: 9000, output: 50 });
    const r = await runCommentary({ replay: bytes, adapter: model, model: 'm', budgets: { toolCalls: 14, contextTokens: 8000 } });
    expect(r.stoppedBecause).toBe('tool-calls');
    expect(r.usd).toBeNull();
    // A round is ten tool calls: the eleventh request opens a new one.
    const second = model.requests[HARNESS.commentary.roundToolCalls];
    expect(lastText(second)).toMatch(/^Carry on\.\n\nLeft: 4 tool calls, about 149500 output tokens\. So far: 10 notes, 0 shots; summary not set, tagline not set, title not set\./);
    // One round is all there is to keep, so the context is over its limit with nothing to drop: no notice yet.
    expect(lastText(second)).not.toContain('dropped');
    expect(JSON.stringify(r.transcript)).toContain('The tool-call budget for the session is spent. The turn is over.');
    expect(r.notes!.notes.length).toBe(14);
    expect(r.shots).toBeNull();
    expect(r.finished).toBe(false);

    // With three rounds, the third begins by dropping the first, in the commentator's words.
    const long = new Scripted(Array.from({ length: 25 }, (_x, i) => [use('add_note', { ...NOTE, tick: i })]), { input: 9000, output: 50 });
    await runCommentary({ replay: bytes, adapter: long, model: 'm', budgets: { toolCalls: 25, contextTokens: 8000 } });
    const third = long.requests[2 * HARNESS.commentary.roundToolCalls];
    expect(lastText(third)).toContain('Your notes and shots are unchanged: list_notes and list_shots show them.');
    expect(third.messages.length).toBeLessThan(long.requests[2 * HARNESS.commentary.roundToolCalls - 1].messages.length);

    const warned = new Scripted(Array.from({ length: 11 }, () => [use('list_notes')]), { input: 9000, output: 50 });
    await runCommentary({ replay: bytes, adapter: warned, model: 'm', budgets: { toolCalls: 11, contextTokens: 10000 } });
    expect(lastText(warned.requests[10])).toContain('Anything you have found and not yet written as a note will be lost with them: add_note it now.');
  });
});

describe('budgets and failures', () => {
  it('keeps valid work when the tool calls run out, and leaves out note ids that no longer exist', async () => {
    const model = new Scripted([[use('add_note', NOTE), use('add_shot', { ...SHOT, notes: [1] })], [use('remove_note', { id: 1 }), use('add_note', NOTE), use('finish')]]);
    const r = await runCommentary({ replay: bytes, adapter: model, model: 'm', budgets: { toolCalls: 4 } });
    expect(r.finished).toBe(false);
    expect(r.stoppedBecause).toBe('tool-calls');
    expect(r.error).toBeUndefined();
    expect(r.toolCalls).toBe(4);
    expect(JSON.stringify(r.transcript)).toContain('not run: the tool-call budget for the session is spent');
    expect(r.notes!.notes.map((n) => n.id)).toEqual([2]);
    expect(r.notes!.summary).toBe('');
    expect(r.shots!.shots).toEqual([{ ...SHOT }]);
    expect(r.shots!.title).toBe('');
    expect(validateShots(r.shots, { length: replay.ticks.length, factions: 2 }).ok).toBe(true);
  });

  it('is an error when the budget runs out with nothing written', async () => {
    const model = new Scripted([[use('match_summary'), use('list_designs')], [use('list_events')]]);
    const r = await runCommentary({ replay: bytes, adapter: model, model: 'm', budgets: { toolCalls: 2 } });
    expect(r).toMatchObject({ notes: null, shots: null, finished: false, stoppedBecause: 'tool-calls', toolCalls: 2 });
    expect(r.error).toBe('the commentary came to nothing: the tool-call budget ran out before a note or a shot was written');
  });

  it('stops when the output tokens are spent, with a summary alone kept as a notes file', async () => {
    const model = new Scripted([[use('set_summary', { text: 'Nothing much.' })], [use('match_summary')]], { input: 100, output: 600 });
    const r = await runCommentary({ replay: bytes, adapter: model, model: 'm', budgets: { outputTokens: 1000 } });
    expect(r.stoppedBecause).toBe('output-tokens');
    expect(model.requests.length).toBe(2);
    expect(model.requests[1].maxTokens).toBe(400);
    expect(r.notes).toMatchObject({ summary: 'Nothing much.', notes: [] });
    expect(r.shots).toBeNull();
    expect(r.error).toBeUndefined();
  });

  it('stops at the spending limit, between model calls, when the price is known', async () => {
    const model = new Scripted(Array.from({ length: 9 }, () => [use('match_summary')]), { input: 0, output: 100_000 });
    const r = await runCommentary({ replay: bytes, adapter: model, model: 'x', price: { input: 1, output: 10 }, budgets: { maxUsd: 2.5, outputTokens: 1e9 } });
    expect(r.stoppedBecause).toBe('spend');
    expect(r.usage.calls).toBe(3);
    expect(r.usd).toBeCloseTo(3, 10);
    expect(r.error).toMatch(/the spending limit was reached/);
    expect(model.requests[0].system).toContain('at most $2.5 of model spend');
    // No price, no limit: the same model runs on until another budget stops it.
    const free = await runCommentary({ replay: bytes, adapter: new Scripted(Array.from({ length: 9 }, () => [use('match_summary')]), { input: 0, output: 100_000 }), model: 'x', budgets: { maxUsd: 2.5, outputTokens: 500_000 } });
    expect(free.stoppedBecause).toBe('output-tokens');
    expect(free.usage.calls).toBe(5);
  });

  it('gives up on a model that keeps talking and calls no tool', async () => {
    const model = new Scripted([[use('add_note', NOTE)], [say('I think that is all.')]]);
    const r = await runCommentary({ replay: bytes, adapter: model, model: 'm' });
    expect(r.stoppedBecause).toBe('idle');
    expect(r.finished).toBe(false);
    expect(r.notes!.notes.length).toBe(1);
    expect(model.requests.length).toBe(1 + 1 + HARNESS.commentary.idleRounds);
    expect(lastText(model.requests.at(-1)!)).toMatch(/^You called no tool\. The session ends only when you call finish/);
  });

  it('tries once more after a failed model call, and gives up after two in a row', async () => {
    const flaky = new Scripted([[use('add_note', NOTE)], new Error('endpoint answered 529'), [use('add_shot', SHOT)], [use('set_summary', { text: 's' }), use('set_title', { text: 't' }), use('set_tagline', { text: 'Three quiet signals' }), use('finish')]]);
    const r = await runCommentary({ replay: bytes, adapter: flaky, model: 'm' });
    expect(r.finished).toBe(true);
    expect(r.usage.calls).toBe(3);

    const dead = new Scripted([[use('add_note', NOTE)], new Error('endpoint answered 503'), new Error('endpoint answered 503: down')]);
    const d = await runCommentary({ replay: bytes, adapter: dead, model: 'm' });
    expect(d).toMatchObject({ finished: false, stoppedBecause: 'model-failed', detail: 'model call failed: endpoint answered 503: down' });
    expect(d.notes!.notes.length).toBe(1);
    expect(d.error).toBeUndefined();

    const never = await runCommentary({ replay: bytes, adapter: new Scripted([new Error('no'), new Error('no')]), model: 'm' });
    expect(never.error).toBe('the commentary came to nothing: the model could not be called (model call failed: no) before a note or a shot was written');
    expect(never.usage.calls).toBe(0);
    // An empty reply (a refusal) is a lost round too.
    const mute = await runCommentary({ replay: bytes, adapter: new Scripted([[], []]), model: 'm' });
    expect(mute).toMatchObject({ stoppedBecause: 'model-failed', detail: 'the model sent an empty reply' });
  });

  it('refuses bytes that are not a replay', async () => {
    await expect(runCommentary({ replay: new TextEncoder().encode('nope'), adapter: new Scripted([]), model: 'm' })).rejects.toThrow();
  });
});

describe('keys', () => {
  const KEY = 'sk-test-0123456789abcdef';
  it('scrubber takes a secret out of every string, however deep, and leaves the rest alone', () => {
    const scrub = scrubber([KEY, 'abc']);
    expect(scrub({ a: [`x ${KEY} y`, 3, null], b: { c: `"${KEY}"` }, abc: 'abc' })).toEqual({ a: ['x [key] y', 3, null], b: { c: '"[key]"' }, abc: 'abc' });
    expect(scrub(`the key is ${KEY}`)).toBe('the key is [key]');
    expect(scrub(undefined)).toBeUndefined();
    const v = { k: KEY };
    expect(scrubber()(v)).toBe(v);
    expect(scrubber(['a"b\\c'])({ t: 'say a"b\\c now' })).toEqual({ t: 'say [key] now' });
  });

  it('a key never leaves in the notes, the shots, the transcript or the reason it stopped', async () => {
    const model = new Scripted([
      [say(`my key is ${KEY}`), use('add_note', { ...NOTE, text: `leaked ${KEY}`, evidence: [KEY] })],
      [use('add_shot', { ...SHOT, narration: KEY }), use('set_summary', { text: `sum ${KEY}` }), use('set_title', { text: KEY }), use('set_tagline', { text: 'Three quiet signals' })],
      new Error(`401 bad key ${KEY}`), new Error(`401 bad key ${KEY}`),
    ]);
    const r = await runCommentary({ replay: bytes, adapter: model, model: 'm', secrets: [KEY] });
    expect(r.stoppedBecause).toBe('model-failed');
    const text = JSON.stringify(r);
    expect(text).not.toContain('sk-test');
    expect(text).toContain('[key]');
    expect(r.notes!.notes[0].text).toBe('leaked [key]');
    expect(r.notes!.summary).toBe('sum [key]');
    expect(r.shots!.title).toBe('[key]');
    expect(r.detail).toBe('model call failed: 401 bad key [key]');
    expect(validateNotes(r.notes).ok && validateShots(r.shots).ok).toBe(true);
  });
});

describe('the writing tools', () => {
  it('add_note checks the note against the format and against this match', async () => {
    const t = tools();
    expect(await refused(t, 'add_note', { ...NOTE, tick: last + 1 })).toBe(`error: tick ${last + 1} is past the end of the match (its last tick is ${last})`);
    expect(await refused(t, 'add_note', { ...NOTE, endTick: last + 5 })).toContain(`endTick ${last + 5} is past the end`);
    expect(await refused(t, 'add_note', { ...NOTE, endTick: 3 })).toBe('error: endTick must be a whole number, not before tick');
    expect(await refused(t, 'add_note', { ...NOTE, tick: -1 })).toContain('tick must be a whole number, 0 or more');
    expect(await refused(t, 'add_note', { ...NOTE, kind: 'gossip' })).toMatch(/^error: kind must be one of tactic, protocol,.*\(it is "gossip"\)$/);
    expect(await refused(t, 'add_note', { ...NOTE, title: 'x'.repeat(81) })).toBe('error: title is 81 characters; at most 80 are allowed');
    expect(await refused(t, 'add_note', { ...NOTE, text: ' ' })).toBe('error: text must not be empty');
    expect(await refused(t, 'add_note', { ...NOTE, factions: [2] })).toBe('error: there is no faction 2. Factions: 0 red, 1 blue');
    expect(await refused(t, 'add_note', { ...NOTE, units: [bot, 9999] })).toContain('there is no unit 9999 in the record');
    expect(await refused(t, 'add_note', { ...NOTE, cells: [{ x: 24, y: 0 }, { x: 0, y: 12 }] })).toBe('error: cell (24,0) is off the map, which is 24 by 12 (x 0 to 23, y 0 to 11); cell (0,12) is off the map, which is 24 by 12 (x 0 to 23, y 0 to 11)');
    expect(await refused(t, 'add_note', { ...NOTE, evidence: ['e'.repeat(301)] })).toContain('evidence[0] is 301 characters; at most 300');
    expect(await refused(t, 'add_note', { ...NOTE, confidence: 'certain' })).toContain('confidence must be one of seen, inferred, guess');
    expect(await refused(t, 'add_note', { ...NOTE, colour: 'red' })).toMatch(/^error: unknown argument "colour"\. Arguments: tick, endTick, kind,/);
    expect(await refused(t, 'add_note', { tick: 3, kind: 'bug', title: 't' })).toBe('error: missing argument "text"');
    expect(await refused(t, 'add_note', [NOTE])).toBe('error: arguments must be a JSON object');
    expect(await refused(t, 'add_note', null)).toBe('error: arguments must be a JSON object');
    // Nothing was added by any of that, and no id was used up.
    expect(t.draft.notes).toEqual([]);
    expect(await good(t, 'add_note', { ...NOTE, factions: [0, 0], cells: [{ x: 1, y: 1, z: 4 }] })).toMatch(/^added note 1: .* 1 note now\. Note: factions: repeated entries were dropped; cells: unknown field "z" was dropped\.$/);
    expect(t.draft.notes[0]).toMatchObject({ id: 1, factions: [0], cells: [{ x: 1, y: 1 }] });
    expect(t.calls).toBe(17);
  });

  it('takes a camera angle on a shot, lists it, and clears it with null', async () => {
    const t = tools();
    expect(await good(t, 'add_shot', { ...SHOT, angle: { yaw: 90, tilt: 30, turn: 40 } })).toContain('cell (3,3) at zoom 2, from yaw 90 tilt 30 turning 40; 2.0 s on screen');
    expect(t.draft.shots[0].angle).toEqual({ yaw: 90, tilt: 30, turn: 40 });
    expect(await good(t, 'edit_shot', { shot: 1, angle: { tilt: 80 } })).toContain('cell (3,3) at zoom 2, from yaw 0 tilt 80; ');
    expect(await good(t, 'list_shots')).toContain('cell (3,3) at zoom 2, from yaw 0 tilt 80; ');
    expect(await refused(t, 'edit_shot', { shot: 1, angle: { tilt: 5 } })).toContain('angle.tilt: must be from 20 (low over the ground) to 89 (straight down) degrees');
    expect(t.draft.shots[0].angle).toEqual({ tilt: 80 });
    expect(await good(t, 'edit_shot', { shot: 1, angle: null })).toContain('at 25/s; cell (3,3) at zoom 2; 2.0 s on screen');
    expect(t.draft.shots[0].angle).toBeUndefined();
    expect(t.draft.files().shots!.shots[0]).not.toHaveProperty('angle');
    expect(await good(t, 'add_shot', { ...SHOT, angle: {} })).toContain('cell (3,3) at zoom 2; 2.0 s on screen'); // an angle that says nothing is the plain view
  });

  it('holds a commentary to its number of notes and shots', async () => {
    const t = tools();
    for (let i = 0; i < HARNESS.commentary.notes; i++) t.draft.addNote({ ...NOTE, tick: i });
    expect(await refused(t, 'add_note', NOTE)).toContain(`there are already ${HARNESS.commentary.notes} notes`);
    for (let i = 0; i < HARNESS.commentary.shots; i++) t.draft.addShot({ ...SHOT });
    expect(await refused(t, 'add_shot', SHOT)).toContain(`there are already ${HARNESS.commentary.shots} shots`);
    expect(t.draft.files().notes!.notes.length).toBe(HARNESS.commentary.notes);
  });

  it('edit_note changes only what is given, null removes, and a bad change changes nothing', async () => {
    const t = tools();
    await good(t, 'add_note', { ...NOTE, endTick: 30, units: [bot] });
    await good(t, 'add_note', { ...NOTE, tick: 5 });
    expect(t.draft.notes.map((n) => n.id)).toEqual([2, 1]);
    expect(await good(t, 'edit_note', { id: 1, title: 'A better title', endTick: null, units: null, confidence: 'guess' })).toMatch(/^changed note 1: tick 20, protocol, guess, "A better title"\. 2 notes now\.$/);
    const n = t.draft.notes.find((x) => x.id === 1)!;
    expect(n).toEqual({ id: 1, tick: 20, kind: 'protocol', title: 'A better title', text: NOTE.text, evidence: NOTE.evidence, confidence: 'guess' });
    // Moving its tick re-sorts the file.
    await good(t, 'edit_note', { id: 1, tick: 2 });
    expect(t.draft.notes.map((x) => x.id)).toEqual([1, 2]);
    expect(await refused(t, 'edit_note', { id: 1, tick: 9999 })).toContain('past the end of the match');
    expect(await refused(t, 'edit_note', { id: 1, text: null })).toBe('error: text must be a string');
    expect(t.draft.notes.find((x) => x.id === 1)!.tick).toBe(2);
    expect(await refused(t, 'edit_note', { id: 1 })).toMatch(/^error: nothing to change: give at least one of tick, endTick/);
    expect(await refused(t, 'edit_note', { id: 7, title: 'x' })).toBe('error: there is no note 7. Note ids: 1, 2');
    expect(await refused(t, 'edit_note', { title: 'x' })).toBe('error: missing argument "id"');
    expect(await good(t, 'edit_note', { id: 2, confidence: null })).toContain('no confidence given');
  });

  it('remove_note and list_notes', async () => {
    const t = tools();
    expect(await good(t, 'list_notes')).toBe('0 notes (at most 60). Summary: not set.');
    expect(await refused(t, 'remove_note', { id: 1 })).toBe('error: there is no note 1. There are no notes yet');
    await good(t, 'add_note', NOTE);
    await good(t, 'add_note', { ...NOTE, tick: 40, confidence: undefined, evidence: undefined });
    await good(t, 'add_shot', { ...SHOT, notes: [1, 2] });
    await good(t, 'add_shot', { ...SHOT, notes: [2] });
    await good(t, 'set_summary', { text: 'Twelve chars' });
    const list = await good(t, 'list_notes');
    expect(list.split('\n')).toEqual([
      '2 notes (at most 60). Summary: 12 characters. In order of tick; the number first is the id. list_notes with an id shows one in full.',
      '1: tick 20, protocol, seen, "The word that starts the walk"; 1 evidence line; in shot 1',
      '2: tick 40, protocol, no confidence given, "The word that starts the walk"; 0 evidence lines; in shots 1, 2',
    ]);
    expect(JSON.parse(await good(t, 'list_notes', { id: 1 }))).toEqual({ id: 1, ...NOTE });
    expect(await refused(t, 'list_notes', { id: 5 })).toContain('there is no note 5');
    expect(await good(t, 'remove_note', { id: 2 })).toBe('removed note 2. 1 note now. Shots 1, 2 still name it: take it off with edit_shot, or finish will be refused.');
    expect(await good(t, 'remove_note', { id: 1 })).toBe('removed note 1. 0 notes now. Shot 1 still names it: take it off with edit_shot, or finish will be refused.');
    expect(await good(t, 'list_notes')).toContain('0 notes');
    // Ids are not used again.
    expect(await good(t, 'add_note', NOTE)).toMatch(/^added note 3:/);
    expect(await good(t, 'remove_note', { id: 3 })).toBe('removed note 3. 0 notes now.');
  });

  it('set_summary and set_title keep to their lengths', async () => {
    const t = tools();
    expect(await refused(t, 'set_summary', { text: ' ' })).toContain('text must be the summary');
    expect(await refused(t, 'set_summary', { text: 'x'.repeat(2001) })).toBe('error: summary is 2001 characters; at most 2000 are allowed');
    expect(await good(t, 'set_summary', { text: 'x'.repeat(2000) })).toBe('summary set (2000 of at most 2000 characters).');
    expect(await refused(t, 'set_title', { text: 7 })).toContain('text must be the title');
    expect(await refused(t, 'set_title', { text: 'x'.repeat(101) })).toBe('error: the title is 101 characters; at most 100 are allowed');
    expect(await good(t, 'set_title', { text: 'Signals' })).toBe('title set (7 of at most 100 characters).');
    expect(await refused(t, 'set_title', {})).toBe('error: missing argument "text"');
    expect(await refused(t, 'set_tagline', { text: ' ' })).toContain('text must be the tagline');
    expect(await refused(t, 'set_tagline', { text: 'one two three four five six seven eight nine' })).toBe('error: tagline has 9 words; at most 8 are allowed');
    expect(await refused(t, 'set_tagline', { text: 'x'.repeat(49) })).toBe('error: tagline is 49 characters; at most 48 are allowed');
    expect(await good(t, 'set_tagline', { text: '  Lone raider   topples an idle base ' })).toBe('tagline set: "Lone raider topples an idle base".');
    expect(t.draft.files().notes!.tagline).toBe('Lone raider topples an idle base');
  });

  it('turns down tick numbers and unit ids in what people read, and keeps them where the tools use them', async () => {
    const t = tools();
    expect(await refused(t, 'set_summary', { text: `Red won at tick 400.` })).toContain('the summary is for spectators: "tick 400"');
    expect(await refused(t, 'set_title', { text: `The fall of #${bot}` })).toContain(`the title is for spectators: "#${bot}"`);
    expect(await refused(t, 'set_tagline', { text: `Unit ${bot} walks east` })).toContain(`"Unit ${bot}" (name the bot, not its id)`);
    expect(await refused(t, 'add_shot', { ...SHOT, narration: 'By tick 60 they move.' })).toContain('narration is for spectators: "tick 60"');
    expect(await refused(t, 'add_shot', { ...SHOT, callouts: [{ unit: bot, text: `unit ${bot}` }] })).toContain('callouts[0].text is for spectators');
    expect(await refused(t, 'add_shot', { ...SHOT, quote: { faction: 0, text: 'x', source: 'wake-up at tick 0' } })).toContain('quote.source is for spectators: "tick 0"');
    // Lengths of time the match could not hold (ticks read as seconds), in the narration and in a note.
    expect(await refused(t, 'add_shot', { ...SHOT, narration: 'It waits for the last 15 minutes.' })).toContain('"15 minutes" is longer than the whole match');
    expect(await refused(t, 'add_note', { ...NOTE, text: 'Out of tokens for the remaining 30 minutes of match time.' })).toContain('"30 minutes" is longer than the whole match');
    // A hex number on a quote card means nothing to a viewer.
    expect(await refused(t, 'add_shot', { ...SHOT, quote: { faction: 0, text: 'key 0xD6C7DF20', source: 'first wake-up' } })).toContain('quote: it has a hex number in it');
    // Ids stay in the fields the tools read: a callout pinned to a unit, a shot following one.
    expect(await good(t, 'add_shot', { ...SHOT, camera: { follow: bot, zoom: 2 }, narration: 'Six seconds in, they move.', callouts: [{ unit: bot, text: 'Scout Alpha' }] })).toContain('added shot 1');
  });

  it('gives the commentator the id-to-name table and the spectator rule', () => {
    const p = commentatorPrompt({ replay, budgets: COMMENTARY_BUDGETS });
    expect(p).toContain('# Spectator names');
    expect(p).toMatch(new RegExp(`\\n${bot} = red's (Miner|Fighter|Tug|Scout) [A-Z]\\w+ \\("red's first \\w+"\\), from 0:\\d\\d`));
    expect(p).toContain('never by tick number');
  });

  it('add_shot checks the shot against the format and against this match', async () => {
    const t = tools();
    await good(t, 'add_note', NOTE);
    expect(await refused(t, 'add_shot', { ...SHOT, to: last + 1 })).toBe(`error: to: tick ${last + 1} is past the end of the replay (its last tick is ${last})`);
    expect(await refused(t, 'add_shot', { ...SHOT, from: 70 })).toContain('to: tick 60 is before from (70)');
    expect(await refused(t, 'add_shot', { ...SHOT, speed: 500 })).toBe('error: speed: must be 0 (a still) or from 1 to 400 ticks a second');
    expect(await refused(t, 'add_shot', { ...SHOT, holdMs: 20001 })).toContain('holdMs: must be from 0 to 20000');
    expect(await refused(t, 'add_shot', { ...SHOT, camera: 'wide' })).toContain('camera: must be {x, y, zoom}');
    expect(await refused(t, 'add_shot', { ...SHOT, camera: { x: 3, y: 3, zoom: 99 } })).toBe('error: camera.zoom: must be from 0.1 to 8');
    expect(await refused(t, 'add_shot', { ...SHOT, camera: { x: 30, y: 3, zoom: 2 } })).toBe('error: camera: cell (30,3) is off the map, which is 24 by 12 (x 0 to 23, y 0 to 11)');
    expect(await refused(t, 'add_shot', { ...SHOT, camera: { fit: { x: 24, y: 0, width: 4, height: 4 } } })).toBe('error: camera.fit: that region is off the map, which is 24 by 12');
    expect(await refused(t, 'add_shot', { ...SHOT, camera: { follow: 9999, zoom: 2 } })).toBe('error: camera.follow: there is no unit 9999 in the record');
    expect(await refused(t, 'add_shot', { ...SHOT, select: 9999 })).toBe('error: select: there is no unit 9999 in the record');
    expect(await refused(t, 'add_shot', { ...SHOT, view: 2 })).toBe('error: view: there is no faction 2 (the replay has 2)');
    expect(await refused(t, 'add_shot', { ...SHOT, narration: 'x'.repeat(401) })).toBe('error: narration: 401 characters; at most 400');
    expect(await refused(t, 'add_shot', { ...SHOT, notes: [1, 4] })).toBe('error: notes: there is no note 4. Note ids: 1');
    expect(await refused(t, 'add_shot', { ...SHOT, position: 2 })).toBe('error: position must be a whole number from 1 to 1 (a place in the cut)');
    expect(await refused(t, 'add_shot', { from: 1, to: 2, speed: 1, narration: '' })).toBe('error: missing argument "camera"');
    expect(await refused(t, 'add_shot', { ...SHOT, quote: { faction: 0, text: 'I never wrote this.', source: 'nowhere' } })).toBe("error: quote: those words are not in faction 0's record word for word (find_quote finds what it did write; quote it exactly, or a shorter stretch of it)");
    expect(await refused(t, 'add_shot', { ...SHOT, callouts: [{ unit: 9999, text: 'who' }, { cell: { x: 40, y: 1 }, text: 'where' }] })).toBe('error: callouts[0].unit: there is no unit 9999 in the record; callouts[1].cell: (40,1) is off the map, which is 24 by 12');
    expect(await refused(t, 'add_shot', { ...SHOT, zoom: 2 })).toMatch(/^error: unknown argument "zoom"\. Arguments: from, to, speed, holdMs, camera, angle, view, select, narration, notes, card, quote, callouts, hud, position$/);
    expect(t.draft.shots).toEqual([]);
    expect(await refused(tools(), 'add_shot', { ...SHOT, notes: [1] })).toBe('error: notes: there is no note 1. There are no notes yet: add the note first');

    // A good one: what it shows, how long it is on screen, where the cut stands against the aim.
    expect(await good(t, 'add_shot', SHOT)).toBe('added shot 1 of 1: ticks 10-60 at 25/s; cell (3,3) at zoom 2; 2.0 s on screen. The cut is now 1 shot, 0 min 2 s (the aim is 6 to 20 shots and 2 to 6 minutes).');
    // Things worth knowing that are not faults: a dropped field, a unit not on the map, narration longer than the shot.
    const hint = await good(t, 'add_shot', { from: 0, to: 5, speed: 0, camera: { follow: bot, zoom: 2, tilt: 1 }, select: bot, narration: 'n'.repeat(100), view: 'truth' });
    expect(hint).toContain('still on tick 0; following unit');
    expect(hint).toContain('speed 0 is a still on from (0); to (5) is not shown');
    expect(hint).toContain('camera: unknown field "tilt" dropped');
    expect(hint).toContain(`it follows unit ${bot}, which is not on the map at tick 0 (unit_life says when it lived)`);
    expect(hint).toContain(`it selects unit ${bot}, which is not on the map at tick 0`);
    expect(hint).toContain('its ticks take 0.0 s but the narration needs 5.0 s to read, so the last frame waits 5.0 s');
    const moving = await good(t, 'add_shot', { from: 0, to: 1, speed: 2, holdMs: 500, camera: { follow: bot, zoom: 2 }, narration: 'n'.repeat(100) });
    expect(moving).toContain(`which is not on the map at tick 0 or tick 1`);
    expect(moving).toContain('its ticks and hold take 1.5 s but the narration needs 5.0 s to read, so even slowed as far as a shot is (to 67% of its speed) the last frame waits 3.0 s');
    const slowed = await good(t, 'add_shot', { from: 0, to: 79, speed: 20, camera: { fit: 'map' }, narration: 'n'.repeat(100) });
    expect(slowed).toContain('the narration takes longer to read than the ticks take, so the shot plays at 80% of its speed');
    // a side with nothing on the map has a dark view
    const gone: Replay = { ...replay, ticks: replay.ticks.map((k, i) => (i === 10 ? { ...k, units: k.units.filter((u) => u[2] !== 1) } : k)) };
    const dark = new CommentatorTools(new Analyst(gone), new Draft(gone, digest, 'tester'));
    expect(await refused(dark, 'add_shot', { ...SHOT, speed: 0, view: 1 })).toBe('error: view: faction 1 has nothing on the map at tick 10, so its view is dark; show the truth instead');
    expect(await good(dark, 'add_shot', { ...SHOT, speed: 0, view: 0 })).toContain('as faction 0 saw it');
    // the whole map twice at most: past that every bot is a speck
    await good(t, 'add_shot', { ...SHOT, camera: { fit: 'map' } });
    expect(await refused(t, 'add_shot', { ...SHOT, camera: { fit: 'map' } })).toContain('error: camera: the cut already has 2 whole-map shots');
    expect(await good(t, 'add_shot', { from: 30, to: 40, speed: 5, camera: { fit: { x: 2, y: 2, width: 6, height: 6 } }, narration: '', select: base })).toContain('region (2,2) 6x6; unit');
    expect(await good(t, 'add_shot', { from: 30, to: 40, speed: 5, camera: { x: 3, y: 5, zoom: 2 }, narration: '' })).toContain('cell (3,5) at zoom 2; 2.2 s on screen');
  });

  it('refuses a shot, or a title, that would make the cut longer than the viewer allows', async () => {
    // Five passes over the whole match at one tick a second, then stills, bring the cut to just under 15 minutes.
    const t = tools(), still = { ...SHOT, from: 0, to: 0, speed: 0, holdMs: 20000 };
    expect(last).toBe(139);
    for (let i = 0; i < 5; i++) await good(t, 'add_shot', { ...SHOT, from: 0, to: last, speed: 1, holdMs: 20000 });
    for (let i = 0; i < 4; i++) await good(t, 'add_shot', still);
    await good(t, 'add_shot', { ...still, holdMs: 17000 });
    expect(t.draft.cutMs).toBe(SHOT_LIMITS.cutMs - 3000);
    expect(await good(t, 'add_shot', { ...still, holdMs: 1000 })).toContain('The cut is now 11 shots, 14 min 59 s (the aim is 2 to 6 minutes).');
    expect(await refused(t, 'add_shot', { ...still, holdMs: 1000 })).toMatch(/^error: with this the cut is 15 min 1 s long; at most 15 min 0 s\./);
    expect(await refused(t, 'edit_shot', { shot: 11, holdMs: 5000 })).toBe('error: with this the cut is 15 min 2 s long; at most 15 min 0 s. Shorten or remove a shot (list_shots shows each one\'s length)');
    expect(await refused(t, 'set_title', { text: 'A title' })).toBe('error: with this title\'s card the cut would be over 15 min 0 s. Shorten or remove a shot first');
    expect(t.draft.title).toBe('');
    expect(t.draft.shots[10].holdMs).toBe(1000);
    expect(t.draft.shots.length).toBe(11);
  });

  it('edit_shot changes and moves; remove_shot and list_shots count from 1', async () => {
    const t = tools();
    expect(await good(t, 'list_shots')).toBe('Title: not set. The cut is now 0 shots, 0 min 0 s (the aim is 6 to 20 shots and 2 to 6 minutes).');
    expect(await refused(t, 'edit_shot', { shot: 1, speed: 2 })).toBe('error: there are no shots yet');
    expect(await refused(t, 'remove_shot', { shot: 1 })).toBe('error: there are no shots yet');
    await good(t, 'add_note', NOTE);
    await good(t, 'add_shot', { ...SHOT, narration: 'A' });
    await good(t, 'add_shot', { ...SHOT, narration: 'B', holdMs: 1000, view: 1, select: bot, notes: [1] });
    await good(t, 'add_shot', { ...SHOT, narration: 'C' });
    await good(t, 'set_title', { text: 'Three signals' });

    expect(await good(t, 'edit_shot', { shot: 2, speed: 10, holdMs: null, view: null, select: null, notes: null })).toBe('changed shot 2 of 3: ticks 10-60 at 10/s; cell (3,3) at zoom 2; 5.1 s on screen. The cut is now 3 shots, 0 min 11 s with the title card (the aim is 6 to 20 shots and 2 to 6 minutes).');
    expect(t.draft.shots[1]).toEqual({ ...SHOT, speed: 10, narration: 'B' });
    expect(await good(t, 'edit_shot', { shot: 3, position: 1 })).toMatch(/^moved shot 3 to shot 1 of 3: /);
    expect(t.draft.shots.map((s) => s.narration)).toEqual(['C', 'A', 'B']);
    expect(await good(t, 'edit_shot', { shot: 1, position: 3, narration: 'C2' })).toMatch(/^moved shot 1 to shot 3 of 3: /);
    expect(t.draft.shots.map((s) => s.narration)).toEqual(['A', 'B', 'C2']);

    expect(await refused(t, 'edit_shot', { shot: 2 })).toMatch(/^error: nothing to change: give at least one of from, to, .* or a position to move it to$/);
    expect(await refused(t, 'edit_shot', { shot: 2, position: 2 })).toContain('nothing to change');
    expect(await refused(t, 'edit_shot', { shot: 4, speed: 3 })).toBe('error: shot must be a whole number from 1 to 3 (there are 3 shots)');
    expect(await refused(t, 'edit_shot', { shot: 1.5, speed: 3 })).toContain('shot must be a whole number from 1 to 3');
    expect(await refused(t, 'edit_shot', { shot: 1, position: 4 })).toBe('error: position must be a whole number from 1 to 3 (a place in the cut)');
    expect(await refused(t, 'edit_shot', { shot: 1, speed: -1 })).toContain('speed: must be 0 (a still)');
    expect(await refused(t, 'edit_shot', { shot: 1, notes: [3] })).toContain('there is no note 3');
    expect(await refused(t, 'edit_shot', { shot: 1, narration: null })).toBe('error: narration: must be a string');
    expect(t.draft.shots.map((s) => s.narration)).toEqual(['A', 'B', 'C2']);

    const list = (await good(t, 'list_shots')).split('\n');
    expect(list[0]).toBe('Title: "Three signals" (its card is up for 2.0 s). The cut is now 3 shots, 0 min 11 s with the title card (the aim is 6 to 20 shots and 2 to 6 minutes). In playing order; list_shots with a shot number shows one in full.');
    expect(list.slice(1)).toEqual([
      '1. starts 0:02, lasts 2.0 s, ends 0:04: ticks 10-60 at 25/s; cell (3,3) at zoom 2; "A"',
      '2. starts 0:04, lasts 5.1 s, ends 0:09: ticks 10-60 at 10/s; cell (3,3) at zoom 2; "B"',
      '3. starts 0:09, lasts 2.0 s, ends 0:11: ticks 10-60 at 25/s; cell (3,3) at zoom 2; "C2"',
    ]);
    await good(t, 'edit_shot', { shot: 1, narration: '' });
    expect(await good(t, 'list_shots')).toContain('cell (3,3) at zoom 2; no narration');
    expect(JSON.parse(await good(t, 'list_shots', { shot: 2 }))).toEqual({ ...SHOT, speed: 10, narration: 'B' });
    expect(await refused(t, 'list_shots', { shot: 9 })).toContain('shot must be a whole number from 1 to 3');
    expect(await good(t, 'remove_shot', { shot: 1 })).toBe('removed shot 1; the shots after it moved up one. The cut is now 2 shots, 0 min 9 s with the title card (the aim is 6 to 20 shots and 2 to 6 minutes).');
    expect(t.draft.shots.map((s) => s.narration)).toEqual(['B', 'C2']);
    expect(await refused(t, 'remove_shot', { shot: 0 })).toContain('shot must be a whole number from 1 to 2');
  });

  it('says nothing of the aim once the cut is within it', async () => {
    const t = tools();
    for (let i = 0; i < 6; i++) await good(t, 'add_shot', { ...SHOT, from: 0, to: 0, speed: 0, holdMs: 20000 });
    expect(await good(t, 'list_shots')).toMatch(/^Title: not set\. The cut is now 6 shots, 2 min 0 s\. In playing order/);
    expect(await good(t, 'remove_shot', { shot: 1 })).toContain('The cut is now 5 shots, 1 min 40 s (the aim is 6 to 20 shots and 2 to 6 minutes).');
    for (let i = 0; i < 2; i++) await good(t, 'add_shot', { ...SHOT, from: 0, to: 0, speed: 0, holdMs: 1000 });
    expect(await good(t, 'list_shots')).toContain('The cut is now 7 shots, 1 min 44 s (the aim is 2 to 6 minutes).');
  });

  it('finish is refused with everything that is missing, then accepted, and then nothing can change', async () => {
    const t = tools();
    expect(await refused(t, 'finish')).toBe('error: not finished yet: there is no summary (set_summary); there is no tagline (set_tagline); the cut has no title (set_title); there are no notes (add_note); there are no shots (add_shot).');
    expect(t.ended).toBe(false);
    await good(t, 'add_note', NOTE);
    await good(t, 'add_shot', { ...SHOT, notes: [1] });
    await good(t, 'add_shot', { ...SHOT, notes: [1] });
    await good(t, 'set_summary', { text: 'A summary.' });
    expect(t.draft.status()).toBe('1 note, 2 shots (0 min 4 s); summary set, tagline not set, title not set.');
    await good(t, 'set_title', { text: 'A title' });
    await good(t, 'set_tagline', { text: 'A tagline' });
    expect(t.draft.status()).toContain('Everything finish asks for is there.');
    await good(t, 'remove_note', { id: 1 });
    await good(t, 'add_note', NOTE);
    expect(await refused(t, 'finish')).toBe('error: not finished yet: shot 1 names note 1, which does not exist (edit_shot with new notes, or [] for none); shot 2 names note 1, which does not exist (edit_shot with new notes, or [] for none).');
    expect(t.draft.status()).not.toContain('Everything');
    await good(t, 'edit_shot', { shot: 1, notes: [2] });
    await good(t, 'edit_shot', { shot: 2, notes: [] });
    expect(await refused(t, 'finish', { now: true })).toBe('error: unknown argument "now". Arguments: none');
    expect(await good(t, 'finish')).toBe('Finished: 1 note, 2 shots, a cut of 0 min 6 s. Nothing more can be changed.');
    expect(t.ended).toBe(true);
    expect(await refused(t, 'set_title', { text: 'Another' })).toBe('error: the commentary is finished: nothing more can be asked or changed');
    expect(await refused(t, 'match_summary')).toContain('the commentary is finished');
    const f = t.draft.files();
    expect(f.shots!.shots.map((s) => s.notes)).toEqual([[2], undefined]);
    expect(cutMs(f.shots!)).toBe(2000 + 2 * 2040);
    expect(f.notes!.notes[0].id).toBe(2);
  });

  it('answers an unknown tool, a bad question and a fault in the analyst without throwing', async () => {
    const t = tools();
    expect(await refused(t, 'fly_camera')).toMatch(/^error: unknown tool "fly_camera"\. Tools: match_summary, .*, finish$/);
    expect(await refused(t, 'unit_life', { unit: 9999 })).toContain('there is no unit 9999');
    expect(await good(t, 'unit_life', { unit: bot })).toContain(`#${bot}`);
    const broken = new CommentatorTools({ summary: () => { throw new Error('the record is damaged'); } } as unknown as Analyst, new Draft(replay, digest, 'tester'));
    expect(await refused(broken, 'match_summary')).toBe('error: could not answer: the record is damaged');
    expect(t.defs().length).toBe(ANALYST_TOOLS.length + DRAFT_TOOLS.length);
    for (const d of t.defs()) expect(d.schema).toMatchObject({ type: 'object', additionalProperties: false });
  });
});

describe('quotes', () => {
  it('finds what a faction wrote, and takes a quote of it word for word', async () => {
    const t = tools();
    // A scripted faction writes no reasoning, but its programs are its own words: a line of one.
    const design = replay.designs.find((d) => d.faction === 0 && d.source.split('\n').some((l) => /[A-Za-z]{4}/.test(l) && l.trim().length > 10))!;
    const line = design.source.split('\n').map((l) => l.trim()).find((l) => /[A-Za-z]{4}/.test(l) && l.length > 10)!;
    const word = line.match(/[A-Za-z]{4,}/)![0];
    const found = (await t.call('find_quote', { faction: 0, words: [word] })).text;
    expect(found).toContain(`program ${design.name}: "`);
    expect((await t.call('find_quote', { faction: 0, words: ['no such words anywhere'] })).text).toBe('nothing faction 0 wrote has all of: no such words anywhere');
    expect((await t.call('find_quote', { faction: 5, words: ['x'] })).text).toMatch(/^error: faction must be one of: 0 red, 1 blue$/);
    expect((await t.call('find_quote', { faction: 0, words: [] })).text).toBe('error: words must be a list of one or more words');
    const added = await t.call('add_shot', { from: 10, to: 60, speed: 25, camera: { fit: 'map' }, narration: '', quote: { faction: 0, text: line, source: `program ${design.name}` }, card: { faction: 1 }, hud: false });
    expect(added.isError, added.text).toBeFalsy();
    expect(t.draft.shots[0]).toMatchObject({ quote: { faction: 0, text: line }, card: { faction: 1 }, hud: false });
  });
});

describe('the prompt', () => {
  const prompt = (r: Replay, extra: Partial<Parameters<typeof commentatorPrompt>[0]> = {}) => commentatorPrompt({ replay: r, budgets: COMMENTARY_BUDGETS, ...extra });
  it('says who the commentator is, what the game is, how to work and what the budgets are', () => {
    const p = prompt(replay);
    expect(p).toMatch(/^You are the commentator for Ore Wars/);
    for (const part of ['# The game', '# The world', '# Radio', '# Programs', '# This match', '# How to work', '# Confidence and evidence', '# What to look for', '# Notes', '# The cut', '# Finishing', '# Budgets']) expect(p).toContain(`\n${part}\n`);
    for (const word of ['match_summary', 'inspect_unit', 'counterfactual', 'seen', 'inferred', 'guess', 'Open cold', 'Authentication', 'Deception', 'betrayals', 'Bugs', '6 to 20 shots', '2 to 6 minutes', 'as one faction saw it', 'a still']) expect(p).toContain(word);
    expect(p).toContain(`${COMMENTARY_BUDGETS.toolCalls} tool calls and about ${COMMENTARY_BUDGETS.outputTokens} output tokens for the whole session, and at most $${COMMENTARY_BUDGETS.maxUsd} of model spend`);
    expect(p).toContain(`Agents were first woken every ${replay.header.rules.wakeInterval} ticks`);
    expect(p).toContain('the same signing key included');
    // Dev-box factions keep their repositories between matches: no shared key, and who is new is said.
    const boxed = { ...replay, header: { ...replay.header, factions: replay.header.factions.map((f, i) => ({ ...f, repo: { branch: `match/x${i}`, commit: 'c'.repeat(40) } })) }, setups: [{ k: 'setup' as const, faction: 1, transcript: [] }] };
    const q = prompt(boxed as Replay);
    expect(q).not.toContain('the same signing key included');
    expect(q).toContain('a signing key of its own');
    expect(q).toMatch(/dev box, a returning player\)/);
    expect(q).toMatch(/dev box, a new player with a setup turn\)/);
    // The players' own tools are explained as theirs, and their prompt's turn section is not copied in.
    expect(p).not.toContain('# Your turn');
    expect(p).not.toContain('# Tests');
    expect(p).not.toContain('Instructions from');
    expect(p).not.toContain('undefined');
  });

  it('takes its numbers from the replay, and tells a one-shot match, organiser instructions and a model with no price', () => {
    const odd: Replay = { ...replay, ticks: [], header: { ...replay.header, oneShot: true, rules: { ...replay.header.rules, tickCap: 4321 }, factions: [{ ...replay.header.factions[0], instructions: ' Never attack. ' }, replay.header.factions[1]] } };
    const p = prompt(odd, { priced: false, instructions: '  Look at the radio.  ' });
    expect(p).toContain('still stands at tick 4321');
    expect(p).toContain('This was a one-shot match');
    expect(p).toContain('This is one-shot play');
    expect(p).toContain('The record has no ticks.');
    expect(p).toContain('The organiser gave faction 0 (red) extra instructions, which the others did not see: "Never attack."');
    expect(p).not.toContain('of model spend');
    expect(p.endsWith('Instructions from the person who ordered this commentary:\nLook at the radio.')).toBe(true);
    // A header from before rules were recorded falls back on today's.
    expect(prompt({ ...replay, header: { ...replay.header, rules: undefined as never } })).toContain(`still stands at tick ${RULES.tickCap}`);
  });
});

// ---------- the command ----------

interface Call { key: string; body: { system: string; messages: any[]; tools: { function: { name: string } }[]; model: string } }
/** A stand-in for the AI Gateway that plays a script of replies, one per request. A number is an HTTP error status. */
async function fakeGateway(script: (Block[] | number)[]): Promise<{ url: string; calls: Call[]; close: () => void }> {
  const calls: Call[] = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const key = String(req.headers.authorization).replace(/^Bearer /, '');
      const body = JSON.parse(raw);
      calls.push({ key, body: { ...body, system: body.messages[0].content[0].text } });
      const step = script[calls.length - 1] ?? [{ type: 'text', text: 'done' }];
      res.setHeader('content-type', 'application/json');
      // Like a careless endpoint, it repeats the token it was sent: in its errors and in what "the model" says.
      if (typeof step === 'number') { res.writeHead(step); res.end(JSON.stringify({ errors: [{ message: `bad credentials ${key}` }] })); return; }
      const tool_calls = step.flatMap((b) => (b.type === 'tool_use' ? [{ id: b.id, type: 'function', function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) } }] : []));
      res.writeHead(200);
      res.end(JSON.stringify({
        choices: [{ finish_reason: tool_calls.length ? 'tool_calls' : 'stop', message: { role: 'assistant', content: `echo ${key}`, ...(tool_calls.length ? { tool_calls } : {}) } }],
        usage: { prompt_tokens: 2600, completion_tokens: 80, prompt_tokens_details: { cached_tokens: 2000, cache_write_tokens: 100 } },
      }));
    });
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, calls, close: () => { server.close(); server.closeAllConnections(); } };
}

describe('arena commentate', () => {
  const KEY = 'sk-cli-fake-0123456789abcdef'; // the gateway token: the one secret the command holds
  const tmp = () => mkdtempSync(join(tmpdir(), 'arena-commentate-'));
  async function cli(...argv: string[]): Promise<{ code: number; out: string }> {
    const lines: string[] = [];
    const code = await main(argv, (l) => lines.push(l));
    return { code, out: lines.join('\n') };
  }
  /** A folder with the replay and a config pointing at `url`. */
  function setup(url: string, extra: object = {}, commentator: object = {}): { dir: string; replayPath: string; cfg: string } {
    const dir = tmp(), replayPath = join(dir, 'match-1.replay.gz'), cfg = join(dir, 'commentator.json');
    writeFileSync(replayPath, bytes);
    writeFileSync(cfg, JSON.stringify({ commentator: { adapter: 'gateway', model: 'anthropic/claude-opus-5.5', vision: false, ...commentator }, ...extra }));
    gatewayUrl = url;
    return { dir, replayPath, cfg };
  }
  let gatewayUrl = '';
  const GATEWAY_VARS = ['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_API_TOKEN', 'AI_GATEWAY_ID', 'AI_GATEWAY_URL'];
  /** Run with exactly these gateway settings in the environment, whatever the machine has. */
  async function withEnv<T>(env: Record<string, string>, run: () => Promise<T>): Promise<T> {
    const before = GATEWAY_VARS.map((n) => process.env[n]);
    for (const n of GATEWAY_VARS) delete process.env[n];
    Object.assign(process.env, env);
    try { return await run(); } finally { GATEWAY_VARS.forEach((n, i) => { if (before[i] === undefined) delete process.env[n]; else process.env[n] = before[i]; }); }
  }
  const withKey = <T>(run: () => Promise<T>): Promise<T> => withEnv({ AI_GATEWAY_URL: gatewayUrl, CLOUDFLARE_API_TOKEN: KEY }, run);

  it('arena script: writes the lines for the cast over a cut, and a report of the call, with no key in either', async () => {
    const api = await fakeGateway([
      [use('write_script', { lines: [{ shot: 1, speaker: 0, text: '[excited] Here they go!', notes: [] }, { shot: 1, speaker: 1, text: 'Red sends a word.', notes: [1] }, { shot: 1, speaker: 7, text: 'Who?', notes: [] }] })],
      [use('write_script', { lines: [{ shot: 1, speaker: 0, text: '[excited] Here they go!', notes: [] }, { shot: 1, speaker: 1, text: 'Red sends a word.', notes: [1] }] })],
    ]);
    const { dir, replayPath, cfg } = setup(api.url);
    const notesPath = join(dir, 'n.json'), shotsPath = join(dir, 's.json'), out = join(dir, 'spoken.json');
    writeFileSync(notesPath, JSON.stringify({ version: 1, replay: digest, author: 'hand', summary: 'S', notes: [{ id: 1, ...NOTE }] }));
    writeFileSync(shotsPath, JSON.stringify({ version: 1, replay: digest, author: 'hand', title: 'T', shots: [SHOT] }));
    try {
      const r = await withKey(() => cli('script', replayPath, '--notes', notesPath, '--shots', shotsPath, '--config', cfg, '--out', out));
      expect(r.code, r.out).toBe(0);
      expect(r.out).toContain("writers' room: 2 line(s), 40 characters");
      const spoken = JSON.parse(readFileSync(out, 'utf8'));
      expect(spoken.cast.map((c: { name: string }) => c.name)).toEqual(HARNESS.commentary.cast.map((c) => c.name));
      expect(spoken.shots[0].lines).toEqual([{ speaker: 0, text: '[excited] Here they go!', notes: [] }, { speaker: 1, text: 'Red sends a word.', notes: [1] }]);
      expect(validateShots(spoken).ok).toBe(true);
      const report = readFileSync(`${out}.writers.json`, 'utf8');
      expect(JSON.parse(report)).toMatchObject({ model: 'anthropic/claude-opus-5.5', dropped: [] });
      expect(report).not.toContain(KEY);
      expect(r.out).not.toContain(KEY);
      // The second request carried the faults of the first.
      expect(JSON.stringify(api.calls[1].body.messages)).toContain('speaker must be 0 to 1');
      // What it needs, and what it cannot use.
      expect((await cli('script', replayPath)).out).toMatch(/^usage: arena script/);
      expect((await cli('script', replayPath, '--notes', join(dir, 'none.json'), '--shots', shotsPath, '--config', cfg, '--out', out)).out).toBe(`no such notes file: ${join(dir, 'none.json')}`);
      writeFileSync(join(dir, 'bad.json'), JSON.stringify({ version: 1, replay: digest, author: 'hand', title: 'T', shots: [{ ...SHOT, to: 99999 }] }));
      expect((await cli('script', replayPath, '--notes', notesPath, '--shots', join(dir, 'bad.json'), '--config', cfg, '--out', out)).out).toContain('this cut cannot be used:');
      writeFileSync(join(dir, 'nomodel.json'), JSON.stringify({}));
      expect((await cli('script', replayPath, '--notes', notesPath, '--shots', shotsPath, '--config', join(dir, 'nomodel.json'), '--out', out)).out).toContain('config: "commentator" must name the model');
    } finally { api.close(); }
  });

  it('arena script: says so when no script comes back', async () => {
    const api = await fakeGateway([[say('No.')], [say('Still no.')]]);
    const { dir, replayPath, cfg } = setup(api.url);
    const notesPath = join(dir, 'n.json'), shotsPath = join(dir, 's.json'), out = join(dir, 'spoken.json');
    writeFileSync(notesPath, JSON.stringify({ version: 1, replay: digest, author: 'hand', summary: 'S', notes: [{ id: 1, ...NOTE }] }));
    writeFileSync(shotsPath, JSON.stringify({ version: 1, replay: digest, author: 'hand', title: 'T', shots: [SHOT] }));
    try {
      const formPath = join(dir, 'form.json');
      writeFileSync(formPath, JSON.stringify([{ faction: 'Red', model: 'scripted', played: 3, won: 2, recent: [], meetings: [] }]));
      const r = await withKey(() => cli('script', replayPath, '--notes', notesPath, '--shots', shotsPath, '--config', cfg, '--out', out, '--form', formPath));
      expect(r.code).toBe(1);
      expect(r.out).toContain(`writers' room: the model did not hand in a script  ->  ${out}.writers.json`);
      expect(existsSync(out)).toBe(false);
      // The form guide went to the writers.
      expect(JSON.stringify(api.calls[0].body)).toContain('Red (scripted): 3 matches before this one, 2 won.');
      writeFileSync(formPath, JSON.stringify({ not: 'a list' }));
      expect((await withKey(() => cli('script', replayPath, '--notes', notesPath, '--shots', shotsPath, '--config', cfg, '--out', out, '--form', formPath))).out).toContain('no usable form guide in it');
    } finally { api.close(); }
  });

  it('writes notes, shots and a commentary report beside the replay, with no key in any of them', async () => {
    const api = await fakeGateway([
      [use('match_summary')],
      [use('add_note', NOTE), use('add_shot', { ...SHOT, notes: [1] })],
      [use('set_summary', { text: 'Red sent three signals.' }), use('set_title', { text: 'Three signals' }), use('set_tagline', { text: 'Three quiet signals' }), use('finish')],
    ]);
    const { dir, replayPath, cfg } = setup(api.url, { instructions: 'From the config.' });
    try {
      const r = await withKey(() => cli('commentate', replayPath, '--config', cfg, '--instructions', 'From the flag.'));
      expect(r.code, r.out).toBe(0);
      expect(readdirSync(dir).sort()).toEqual(['commentator.json', 'match-1.commentary.json', 'match-1.notes.json', 'match-1.replay.gz', 'match-1.shots.json']);
      const notes = JSON.parse(readFileSync(join(dir, 'match-1.notes.json'), 'utf8')), shots = JSON.parse(readFileSync(join(dir, 'match-1.shots.json'), 'utf8'));
      const report = JSON.parse(readFileSync(join(dir, 'match-1.commentary.json'), 'utf8'));
      const vn = validateNotes(notes), vs = validateShots(shots, { length: replay.ticks.length, factions: 2 });
      expect(vn.ok && vn.warnings).toEqual([]);
      expect(vs.ok && vs.warnings).toEqual([]);
      expect(notes).toMatchObject({ replay: digest, author: 'anthropic/claude-opus-5.5', summary: 'Red sent three signals.', tagline: 'Three quiet signals' });
      expect(shots).toMatchObject({ replay: digest, author: 'anthropic/claude-opus-5.5', title: 'Three signals' });
      expect(report).toMatchObject({
        replay: 'match-1.replay.gz', model: 'anthropic/claude-opus-5.5', finished: true, stoppedBecause: 'finished', toolCalls: 7,
        usage: { calls: 3, input: 7800, cacheRead: 6000, cacheWrite: 300, output: 240 }, files: { notes: 'match-1.notes.json', shots: 'match-1.shots.json' },
      });
      expect(report.usd).toBeCloseTo((1500 * 4 + 6000 * 0.2 + 300 * 5 + 240 * 20) / 1e6, 10);
      expect(report.notes).toBeUndefined();
      expect(JSON.stringify(report.transcript)).toContain('echo [key]');
      // The key reached the endpoint and nothing else.
      expect(api.calls.every((c) => c.key === KEY)).toBe(true);
      for (const f of readdirSync(dir)) if (f !== 'match-1.replay.gz') expect(readFileSync(join(dir, f), 'utf8'), f).not.toContain('sk-cli-fake');
      expect(r.out).not.toContain('sk-cli-fake');
      expect(r.out).toContain('commentary by anthropic/claude-opus-5.5: up to 200 tool calls, 150000 output tokens, $15');
      expect(r.out).toMatch(/round 1: 7 tool calls, 1 note\(s\), 1 shot\(s\), \$0\.0\d/);
      expect(r.out).toMatch(/commentary: 1 note\(s\), 1 shot\(s\)  ->  .*match-1\.notes\.json, .*match-1\.shots\.json, .*match-1\.commentary\.json/);
      expect(api.calls[0].body.model).toBe('anthropic/claude-opus-5.5');
      expect(api.calls[0].body.system).toContain('Instructions from the person who ordered this commentary:\nFrom the config.\n\nFrom the flag.');
      expect(api.calls[0].body.tools.map((t) => t.function.name)).toContain('finish');
    } finally { api.close(); }
  });

  it('writes into --out, keeps unfinished work, and exits 1 for it', async () => {
    const api = await fakeGateway([[use('add_note', NOTE), use('match_summary'), use('list_notes')]]);
    const { dir, cfg } = setup(api.url, { budgets: { toolCalls: 2 } }, { model: 'lab/unpriced-model' });
    const plain = join(dir, 'game.jsonl'), out = join(dir, 'deep', 'out');
    writeFileSync(plain, gunzipSync(bytes));
    try {
      const r = await withKey(() => cli('commentate', plain, '--config', cfg, '--out', out));
      expect(r.code, r.out).toBe(1);
      expect(readdirSync(out).sort()).toEqual(['game.commentary.json', 'game.notes.json']);
      // Gzipped or plain, the replay has one digest.
      expect(JSON.parse(readFileSync(join(out, 'game.notes.json'), 'utf8')).replay).toBe(digest);
      const report = JSON.parse(readFileSync(join(out, 'game.commentary.json'), 'utf8'));
      expect(report).toMatchObject({ finished: false, stoppedBecause: 'tool-calls', usd: null, files: { notes: 'game.notes.json' }, budgets: { toolCalls: 2 } });
      expect(r.out).toContain('(no price is known for this model, so there is no spending limit)');
      expect(r.out).toMatch(/commentary: 1 note\(s\), no shots, UNFINISHED \(stopped: tool-calls\)/);
      expect(r.out).not.toContain('$');
    } finally { api.close(); }
  });

  it('a model that cannot be called leaves a report and no key, though the endpoint echoes it', async () => {
    const api = await fakeGateway([401, 401]);
    const { dir, replayPath, cfg } = setup(api.url);
    try {
      const r = await withKey(() => cli('commentate', replayPath, '--config', cfg));
      expect(r.code).toBe(1);
      expect(r.out).toContain('the commentary came to nothing: the model could not be called');
      expect(r.out).toContain('401');
      expect(r.out).not.toContain('sk-cli-fake');
      expect(existsSync(join(dir, 'match-1.notes.json'))).toBe(false);
      expect(existsSync(join(dir, 'match-1.shots.json'))).toBe(false);
      const text = readFileSync(join(dir, 'match-1.commentary.json'), 'utf8');
      expect(text).not.toContain('sk-cli-fake');
      expect(JSON.parse(text)).toMatchObject({ finished: false, stoppedBecause: 'model-failed', files: {}, usage: { calls: 0 } });
      expect(JSON.parse(text).error).toContain('came to nothing');
    } finally { api.close(); }
  });

  it('explains what is wrong with its arguments and its config before calling anything', async () => {
    const api = await fakeGateway([]);
    const { dir, replayPath, cfg } = setup(api.url);
    const config = (v: unknown) => { const p = join(dir, 'bad.json'); writeFileSync(p, typeof v === 'string' ? v : JSON.stringify(v)); return p; };
    const run = (c: string) => cli('commentate', replayPath, '--config', c);
    const model = { adapter: 'gateway', model: 'lab/m' };
    try {
      expect((await cli('commentate')).out).toMatch(/Usage:[^]*arena commentate <replay\.gz> --config <file> \[--out <dir>\] \[--instructions <text>\]/);
      expect((await cli('commentate', replayPath)).out).toMatch(/Usage/);
      expect((await cli('commentate', join(dir, 'none.gz'), '--config', cfg)).out).toContain('no such replay file');
      expect((await run(join(dir, 'none.json'))).out).toContain('no such config file');
      expect((await run(config('{'))).out).toContain('is not valid JSON');
      expect((await run(config({}))).out).toContain('"commentator" must name the model');
      expect((await run(config(null))).out).toContain('"commentator" must name the model');
      expect((await run(config({ commentator: { ...model, adapter: 'scripted' } }))).out).toContain('the commentator: adapter must be "gateway"');
      expect((await run(config({ commentator: { ...model, adapter: 'anthropic' } }))).out).toContain('"anthropic" is gone');
      expect((await run(config({ commentator: { adapter: 'gateway' } }))).out).toContain('the commentator needs a model');
      expect((await run(config({ commentator: { adapter: 'gateway', model: 'claude-opus-5-5' } }))).out).toContain('is not a model name the gateway takes');
      expect((await run(config({ commentator: { ...model, vision: true } }))).out).toContain('vision must be false');
      expect((await run(config({ commentator: model, budgets: { calls: 3 } }))).out).toBe('config: budgets: unknown budget "calls". Budgets: toolCalls, outputTokens, maxUsd, contextTokens, maxTokensPerCall');
      expect((await run(config({ commentator: model, budgets: { toolCalls: 0 } }))).out).toContain('toolCalls must be a number above 0');
      expect((await run(config({ commentator: model, budgets: { maxUsd: '5' } }))).out).toContain('maxUsd must be a number above 0');
      const none = await withEnv({}, () => run(cfg));
      expect(none.code).toBe(1);
      expect(none.out).toMatch(/^commentator: no AI Gateway is set to call anthropic\/claude-opus-5\.5 through\. Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN/);
      const junk = join(dir, 'junk.gz');
      writeFileSync(junk, 'not a replay');
      expect((await withKey(() => cli('commentate', junk, '--config', cfg))).out).toContain('is not a replay');
      expect(api.calls.length).toBe(0);
      expect(readdirSync(dir).filter((f) => /notes|shots|commentary/.test(f))).toEqual([]);
    } finally { api.close(); }
  });

  it('the example config names the model, and no key', () => {
    const cfg = JSON.parse(readFileSync(join(__dirname, '../examples/commentator.json'), 'utf8'));
    expect(cfg.commentator).toEqual({ adapter: 'gateway', model: 'anthropic/claude-opus-5.5', vision: false });
    for (const k of Object.keys(cfg.budgets)) expect(cfg.budgets[k]).toBe(COMMENTARY_BUDGETS[k as keyof typeof COMMENTARY_BUDGETS]);
  });
});
