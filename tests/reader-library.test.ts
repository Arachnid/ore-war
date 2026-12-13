import { describe, expect, it } from 'vitest';
import { gzipSync, strToU8 } from 'fflate';
import { parseReplay } from '../src/replay/reader';
import { REPLAY_VERSION } from '../src/replay/format';
import { HARNESS } from '../src/config';
import { Library, type PrepFile } from '../src/harness/library';
import { BASIC, IDLE } from './helpers';

const header = { k: 'header', version: REPLAY_VERSION, map: { name: 'm', width: 8, height: 8, rows: [], deposits: [], sites: [] }, seed: 1, rules: {}, parts: {}, factions: [] };
const text = (...lines: unknown[]) => strToU8(lines.map((l) => JSON.stringify(l)).join('\n') + '\n');

describe('replay reader', () => {
  it('reads a plain (unzipped) replay and sorts every kind of line', () => {
    const r = parseReplay(text(
      header,
      { k: 'design', id: 1, faction: 0, name: 'd', kind: 'bot', parts: null, source: '', wasm: '' },
      { k: 'cmd', tick: 0, commands: [] },
      { k: 'wake', tick: 0, faction: 0, observation: { text: '' }, transcript: [], commands: [], dms: [], notes: '' },
      { k: 'tick', t: 0 },
      { k: 'mem', t: 0, id: 1, data: '' },
      { k: 'hash', t: 0, h: 'abc' },
      { k: 'end', tick: 1, ranking: [0] },
    ));
    expect(r.header.seed).toBe(1);
    expect([r.designs.length, r.cmds.length, r.wakes.length, r.ticks.length, r.mems.length, r.hashes.length]).toEqual([1, 1, 1, 1, 1, 1]);
    expect(r.end?.ranking).toEqual([0]);
  });

  it('reads the same replay gzipped', () => {
    const r = parseReplay(gzipSync(text(header, { k: 'hash', t: 5, h: 'x' })));
    expect(r.hashes).toEqual([{ k: 'hash', t: 5, h: 'x' }]);
    expect(r.end).toBeUndefined();
  });

  it('says plainly why a file is not a replay', () => {
    expect(() => parseReplay(new Uint8Array([0x1f, 0x8b, 1, 2, 3]))).toThrow(/could not be unpacked/);
    expect(() => parseReplay(strToU8('not json\n'))).toThrow(/not JSON/);
    expect(() => parseReplay(text(header, { k: 'mystery' }))).toThrow(/unknown line kind/);
    expect(() => parseReplay(text({ k: 'hash', t: 0, h: 'a' }))).toThrow(/no header/);
    expect(() => parseReplay(new Uint8Array())).toThrow(/no header/);
  });
});

describe('library', () => {
  it('rejects bad names, kinds and sources before compiling anything', async () => {
    const lib = new Library();
    expect(await lib.save('1abc', 'bot', BASIC, IDLE)).toMatchObject({ ok: false, error: expect.stringMatching(/name must be/) });
    expect(await lib.save('a'.repeat(25), 'bot', BASIC, IDLE)).toMatchObject({ ok: false });
    expect(await lib.save(7, 'bot', BASIC, IDLE)).toMatchObject({ ok: false });
    expect(await lib.save('ok', 'tank', BASIC, IDLE)).toMatchObject({ ok: false, error: expect.stringMatching(/kind/) });
    expect(await lib.save('ok', 'bot', BASIC, '   ')).toMatchObject({ ok: false, error: expect.stringMatching(/source/) });
    expect(await lib.save('ok', 'bot', BASIC, 'x'.repeat(HARNESS.sourceChars + 1))).toMatchObject({ ok: false, error: expect.stringMatching(/limited/) });
    expect(lib.designs.size).toBe(0);
  });

  it('a base design needs no parts and costs nothing', async () => {
    const lib = new Library();
    expect(await lib.save('home', 'base', undefined, IDLE)).toEqual({ ok: true, cost: 0, warnings: [] });
    expect(lib.designs.get('home')!.parts).toBeNull();
  });

  it('holds at most the design limit, but a full library can still replace a design', async () => {
    const lib = new Library();
    for (let i = 0; i < HARNESS.maxDesigns; i++) expect((await lib.save('d' + i, 'bot', BASIC, IDLE)).ok).toBe(true);
    expect(await lib.save('extra', 'bot', BASIC, IDLE)).toMatchObject({ ok: false, error: expect.stringMatching(/at most/) });
    expect((await lib.save('d0', 'base', null, IDLE)).ok).toBe(true);
    expect(lib.designs.get('d0')!.kind).toBe('base');
  });

  it('round-trips through a prep file, recompiling everything', async () => {
    const lib = new Library();
    await lib.save('walker', 'bot', BASIC, IDLE);
    await lib.save('home', 'base', null, IDLE);
    lib.tests.set('t1', 'export function run(): void {}');
    lib.notes = 'remember';
    lib.baseProgram = 'home';
    const back = await Library.fromFile(JSON.parse(JSON.stringify(lib.toFile('m'))));
    expect([...back.designs.keys()]).toEqual(['walker', 'home']);
    expect(back.designs.get('walker')!.wasm).toEqual(lib.designs.get('walker')!.wasm);
    expect(back.tests.get('t1')).toBe('export function run(): void {}');
    expect(back.notes).toBe('remember');
    expect(back.baseProgram).toBe('home');
  });

  it('refuses a prep file it does not understand, or one with a bad design', async () => {
    await expect(Library.fromFile({ version: 2 } as unknown as PrepFile)).rejects.toThrow(/not a prep file/);
    await expect(Library.fromFile(null as unknown as PrepFile)).rejects.toThrow(/not a prep file/);
    const bad: PrepFile = { version: 1, model: 'm', notes: '', baseProgram: null, tests: [], designs: [{ name: 'x', kind: 'bot', parts: BASIC, source: 'nope' }] };
    await expect(Library.fromFile(bad)).rejects.toThrow(/design "x" was rejected/);
  });

  it('drops a base program that names a bot design or nothing, cuts long notes, and tolerates missing tests', async () => {
    const file = { version: 1, model: 'm', notes: 'n'.repeat(HARNESS.notesChars + 50), baseProgram: 'walker',
      designs: [{ name: 'walker', kind: 'bot', parts: BASIC, source: IDLE }] } as unknown as PrepFile;
    const lib = await Library.fromFile(file);
    expect(lib.baseProgram).toBeNull();
    expect(lib.notes.length).toBe(HARNESS.notesChars);
    expect(lib.tests.size).toBe(0);
    const ghost = await Library.fromFile({ ...file, baseProgram: 'ghost' });
    expect(ghost.baseProgram).toBeNull();
  });
});
