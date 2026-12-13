// Commentary notes: what a notes file must be, and the digest that ties it to its replay.
import { createHash } from 'node:crypto';
import { gzipSync, strToU8 } from 'fflate';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NOTES_LIMITS, NOTE_KINDS, parseNotes, replayDigest, validateNotes, type NotesFile } from '../src/commentary/notes';

const DIGEST = 'ab'.repeat(32);
const file = (more: Record<string, unknown> = {}, notes: unknown[] = [note()]) => ({ version: 1, replay: DIGEST, author: 'hand', summary: 'Red won.', notes, ...more });
function note(more: Record<string, unknown> = {}): Record<string, unknown> { return { id: 1, tick: 10, kind: 'tactic', title: 'A rush', text: 'Red sent everything at once.', ...more }; }
const errorsOf = (input: unknown): string[] => { const r = validateNotes(input); return r.ok ? [] : r.errors; };
const good = (input: unknown): { file: NotesFile; warnings: string[] } => { const r = validateNotes(input); if (!r.ok) throw new Error(r.errors.join('; ')); return r; };

describe('validateNotes', () => {
  it('takes a full file as it is, with nothing to warn of', () => {
    const full = file({}, [
      note({ id: 1, tick: 5, endTick: 9, factions: [0, 1], units: [3, 9], cells: [{ x: 1, y: 2 }], evidence: ['tick 5: unit 9 sent 0x3a1f on channel 2'], confidence: 'seen' }),
      note({ id: 2, tick: 5, kind: 'turning-point' }),
      note({ id: 3, tick: 40, endTick: 40, kind: 'other', confidence: 'guess' }),
    ]);
    const r = good(full);
    expect(r.warnings).toEqual([]);
    expect(r.file).toEqual(full);
    expect(r.file).not.toBe(full);
    for (const kind of NOTE_KINDS) expect(validateNotes(file({}, [note({ kind })])).ok).toBe(true);
  });

  it('sorts notes by tick, then id, and says so', () => {
    const r = good(file({}, [note({ id: 4, tick: 30 }), note({ id: 9, tick: 2 }), note({ id: 2, tick: 30 }), note({ id: 1, tick: 2 })]));
    expect(r.file.notes.map((n) => n.id)).toEqual([1, 9, 2, 4]);
    expect(r.warnings).toEqual(['notes were not in order of tick, then id; they were sorted']);
  });

  it('drops unknown fields, repeats and empty lists, and says what it dropped', () => {
    const r = good(file({ script: '<script>', replay: DIGEST.toUpperCase() }, [
      note({ onclick: 'x', factions: [1, 1, 0], units: [], cells: [{ x: 1, y: 1, z: 5 }, { x: 1, y: 1 }], evidence: [] }),
    ]));
    expect(r.file.replay).toBe(DIGEST);
    expect(r.file).not.toHaveProperty('script');
    expect(r.file.notes[0]).toEqual({ id: 1, tick: 10, kind: 'tactic', title: 'A rush', text: 'Red sent everything at once.', factions: [1, 0], cells: [{ x: 1, y: 1 }] });
    expect(r.warnings).toEqual([
      'unknown field "script" was dropped',
      'notes[0] (id 1): unknown field "onclick" was dropped',
      'notes[0] (id 1): factions: repeated entries were dropped',
      'notes[0] (id 1): cells: unknown field "z" was dropped',
      'notes[0] (id 1): cells: repeated entries were dropped',
    ]);
  });

  it('refuses what is not an object', () => {
    for (const v of [null, 7, 'x', [], undefined]) expect(errorsOf(v)).toEqual(['a notes file must be a JSON object']);
  });

  it('gives a message for each fault in the head of the file', () => {
    expect(errorsOf({ version: 2, replay: 'abc', author: '', summary: 5, notes: {} })).toEqual([
      'version must be 1 (it is 2)',
      'replay must be the SHA-256 of the uncompressed replay: 64 hex digits',
      'author must not be empty',
      'summary must be a string',
      'notes must be a list',
    ]);
    expect(errorsOf({})).toHaveLength(5);
    expect(errorsOf(file({ replay: 7 }))).toHaveLength(1);
    expect(errorsOf(file({ version: 'a very long value that is not a version number at all' }))[0]).toMatch(/^version must be 1 \(it is ".{39}…\)$/);
    expect(errorsOf(file({ version: () => 1 }))[0]).toMatch(/^version must be 1/);
  });

  it('holds text to its lengths, counted in characters', () => {
    const L = NOTES_LIMITS;
    expect(validateNotes(file({ summary: 'é'.repeat(L.summary), author: 'm'.repeat(L.author) }, [note({ title: '😀'.repeat(L.title), text: 't'.repeat(L.text), evidence: ['e'.repeat(L.evidence)] })])).ok).toBe(true);
    expect(validateNotes(file({ summary: '' })).ok).toBe(true);
    expect(errorsOf(file({ summary: 's'.repeat(L.summary + 1), author: 'm'.repeat(L.author + 1) }, [note({ title: 't'.repeat(L.title + 1), text: 't'.repeat(L.text + 1), evidence: ['ok', 'e'.repeat(L.evidence + 1), '', 4] })]))).toEqual([
      `author is ${L.author + 1} characters; at most ${L.author} are allowed`,
      `summary is ${L.summary + 1} characters; at most ${L.summary} are allowed`,
      `notes[0] (id 1): title is ${L.title + 1} characters; at most ${L.title} are allowed`,
      `notes[0] (id 1): text is ${L.text + 1} characters; at most ${L.text} are allowed`,
      `notes[0] (id 1): evidence[1] is ${L.evidence + 1} characters; at most ${L.evidence} are allowed`,
      'notes[0] (id 1): evidence[2] must not be empty',
      'notes[0] (id 1): evidence[3] must be a string',
    ]);
    expect(errorsOf(file({}, [note({ title: '   ', text: '' })]))).toEqual(['notes[0] (id 1): title must not be empty', 'notes[0] (id 1): text must not be empty']);
  });

  it('gives a message for each fault in a note', () => {
    expect(errorsOf(file({}, ['x', note({ id: 0 }), note({ id: 2.5 }), note({ id: 3 }), note({ id: 3 })]))).toEqual([
      'notes[0] must be an object',
      'notes[1] (id 0): id must be a whole number, 1 or more',
      'notes[2]: id must be a whole number, 1 or more',
      'notes[4] (id 3): id 3 is used by an earlier note',
    ]);
    expect(errorsOf(file({}, [note({ tick: -1, endTick: 4, kind: 'gossip', confidence: 'sure' })]))).toEqual([
      'notes[0] (id 1): tick must be a whole number, 0 or more',
      'notes[0] (id 1): kind must be one of tactic, protocol, deception, diplomacy, economy, combat, bug, turning-point, other (it is "gossip")',
      'notes[0] (id 1): confidence must be one of seen, inferred, guess (it is "sure")',
    ]);
    expect(errorsOf(file({}, [note({ endTick: 9 })]))).toEqual(['notes[0] (id 1): endTick must be a whole number, not before tick']);
    expect(errorsOf(file({}, [note({ endTick: '12' })]))).toEqual(['notes[0] (id 1): endTick must be a whole number, not before tick']);
    expect(errorsOf(file({}, [note({ endTick: null })]))).toHaveLength(1);
  });

  it('holds the lists in a note to their kinds and sizes', () => {
    const L = NOTES_LIMITS, many = (n: number) => Array.from({ length: n }, (_, i) => i);
    expect(validateNotes(file({}, [note({ factions: many(L.factions), units: many(L.units), cells: many(L.cells).map((x) => ({ x, y: 0 })), evidence: many(L.evidenceItems).map(String) })])).ok).toBe(true);
    expect(errorsOf(file({}, [note({ factions: many(L.factions + 1), units: many(L.units + 1), cells: many(L.cells + 1).map((x) => ({ x, y: 0 })), evidence: many(L.evidenceItems + 1).map(String) })]))).toEqual([
      `notes[0] (id 1): factions has ${L.factions + 1} entries; at most ${L.factions} are allowed`,
      `notes[0] (id 1): units has ${L.units + 1} entries; at most ${L.units} are allowed`,
      `notes[0] (id 1): cells has ${L.cells + 1} entries; at most ${L.cells} are allowed`,
      `notes[0] (id 1): evidence has ${L.evidenceItems + 1} entries; at most ${L.evidenceItems} are allowed`,
    ]);
    expect(errorsOf(file({}, [note({ factions: 'red', units: [1, -2], cells: 'here', evidence: 'because' })]))).toEqual([
      'notes[0] (id 1): factions must be a list of whole numbers',
      'notes[0] (id 1): units must be whole numbers, none negative',
      'notes[0] (id 1): cells must be a list of { x, y }',
      'notes[0] (id 1): evidence must be a list of strings',
    ]);
    for (const cells of [[{ x: 1 }], [{ x: 1, y: 1.5 }], [[1, 2]], [null], [{ x: -1, y: 0 }]])
      expect(errorsOf(file({}, [note({ cells })]))).toEqual(['notes[0] (id 1): cells must each be { x, y }, whole numbers, none negative']);
    expect(errorsOf(file({}, Array.from({ length: L.notes + 1 }, (_, i) => note({ id: i + 1 }))))).toEqual([`notes has ${L.notes + 1} entries; at most ${L.notes} are allowed`]);
  });
});

describe('parseNotes', () => {
  it('reads JSON and checks it', () => {
    const r = parseNotes(JSON.stringify(file()));
    expect(r.ok && r.file.notes[0].title).toBe('A rush');
    expect(parseNotes('{ not json')).toEqual({ ok: false, errors: ['a notes file must be JSON (this is not)'] });
    expect(parseNotes('[]')).toEqual({ ok: false, errors: ['a notes file must be a JSON object'] });
  });
});

describe('replayDigest', () => {
  afterEach(() => vi.unstubAllGlobals());
  const lines = strToU8('{"k":"header"}\n{"k":"tick","t":0}\n');
  const sha = createHash('sha256').update(lines).digest('hex');

  it('is the SHA-256 of the uncompressed bytes, in lower-case hex, gzipped or not', async () => {
    expect(await replayDigest(lines)).toBe(sha);
    expect(sha).toMatch(/^[0-9a-f]{64}$/);
    expect(await replayDigest(gzipSync(lines))).toBe(sha);
    expect(await replayDigest(gzipSync(lines, { level: 1, mtime: 86_400_000 }))).toBe(sha);
    expect(await replayDigest(new Uint8Array(0))).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    // a view into a larger buffer: only its own bytes count
    const big = new Uint8Array(lines.length + 8);
    big.set(lines, 4);
    expect(await replayDigest(big.subarray(4, 4 + lines.length))).toBe(sha);
  });

  it('says so when the file cannot be unpacked, or there is no WebCrypto', async () => {
    await expect(replayDigest(new Uint8Array([0x1f, 0x8b, 1, 2, 3]))).rejects.toThrow(/could not be unpacked/);
    vi.stubGlobal('crypto', undefined);
    await expect(replayDigest(lines)).rejects.toThrow(/SHA-256 is not available/);
  });
});
