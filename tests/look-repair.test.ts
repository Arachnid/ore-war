import { describe, expect, it } from 'vitest';
import { defaultTurret } from '../src/look/defaults';
import { repairLivery, repairLook } from '../src/look/repair';
import { LOOK } from '../src/look/types';
import { Rng } from '../src/sim/rng';
import { PLAIN, hull, isValid, teamCells } from './look-helpers';

const bot = (input: unknown, armed = false) => repairLook(input, 'bot', armed);

describe('repairLook: what is kept', () => {
  it('returns a valid look unchanged, with no warnings', () => {
    const r = bot(PLAIN());
    expect(r.warnings).toEqual([]);
    expect(r.look).toEqual(PLAIN());
  });
  it('is stable: repairing a repaired look changes nothing', () => {
    const once = bot({ colour: ['PPP', 'zzzzzzzzzz'], height: ['9'] }, true).look!;
    expect(repairLook(once, 'bot', true)).toEqual({ look: once, warnings: [] });
  });
  it('absent input means the default look, without a warning', () => {
    expect(bot(undefined)).toEqual({ look: null, warnings: [] });
    expect(bot(null)).toEqual({ look: null, warnings: [] });
  });
});

describe('repairLook: grids', () => {
  it('pads short rows and cuts long ones', () => {
    const g = PLAIN();
    g.colour[6] = 'PPPP'; g.height[6] = '2222';       // short: read from the left edge
    g.colour[8] = '....PPAAPP'; g.height[8] = '0000221122';
    const r = bot(g);
    expect(r.look!.colour[6]).toBe('PPPP....');
    expect(r.look!.height[6]).toBe('22220000');
    expect(r.look!.colour[8]).toBe('....PPAA');
    expect(r.warnings).toEqual(['hull: 2 rows were not 8 characters long (padded or cut)']);
  });
  it('leaves missing rows empty and drops extra ones', () => {
    const g = PLAIN();
    const short = bot({ colour: g.colour.slice(0, 10), height: g.height.slice(0, 10) });
    expect(short.look!.colour).toHaveLength(16);
    expect(short.look!.colour[15]).toBe('........');
    expect(short.warnings).toEqual(['hull: 6 rows are missing (left empty); it needs 16']);
    const long = bot({ colour: [...g.colour, 'PPPPPPPP', 'PPPPPPPP'], height: [...g.height, '11111111', '11111111'] });
    expect(long.look).toEqual(PLAIN());
    expect(long.warnings).toEqual(['hull: 2 extra rows dropped; it has 16']);
  });
  it('turns an unknown letter into P', () => {
    const g = PLAIN(); g.colour[6] = '....PxPP';
    const r = bot(g);
    expect(r.look!.colour[6]).toBe('....PPPP');
    expect(r.warnings).toEqual(['hull: 1 unknown letter became P']);
  });
  it('clamps heights: 6 for a hull, 3 for a turret, 8 for a base', () => {
    const g = PLAIN(); g.height[6] = '00009999';
    expect(bot(g).look!.height[6]).toBe('00006666');
    const t = { ...defaultTurret() }; t.height = [...t.height]; t.height[6] = '0199';
    const armed = bot({ ...PLAIN(), turret: t }, true);
    expect(armed.look!.turret!.height[6]).toBe('0133');
    expect(armed.warnings).toEqual(['turret: 2 heights above 3 lowered to 3']);
    const b = hull({ 3: ['........TTTT', '000000009999'] }, 24, 12);
    expect(repairLook(b, 'base', false).look!.height[3]).toBe('000000008888');
  });
  it('lets colour win where colour and height disagree', () => {
    const g = PLAIN(); g.height[6] = '03000222';   // an empty cell with height; a coloured cell with none
    const r = bot(g);
    expect(r.look!.height[6]).toBe('00001222');
    expect(r.warnings).toEqual(['hull: 2 cells where colour and height disagreed (colour wins)']);
  });
  it('reads rows by character, whatever the characters are', () => {
    const g = PLAIN(); g.colour[6] = 'PP日本PPPP'; g.colour[9] = '12345678'; g.height[9] = '11111111'; g.height[6] = '11111111';
    const r = bot(g);
    expect(r.look!.colour[6]).toBe('PPPPPPPP');
    expect(r.look!.colour[9]).toBe('PPPPPPPP');
    expect(isValid(r.look!, 'bot')).toBe(true);
  });
  it('treats a height that is not a digit as 0, and a missing height grid as all 1', () => {
    const g = PLAIN(); g.height[6] = '0000x222';
    expect(bot(g).look!.height[6]).toBe('00001222');
    const r = bot({ colour: PLAIN().colour });
    expect(r.look!.height[7]).toBe('00001111');
    expect(r.warnings).toEqual(['hull: no height grid; every coloured cell is 1 block tall']);
  });
  it('gives at most six warnings, then counts the rest', () => {
    const r = bot({ colour: ['PPP', 'xxxxxxxxx', ...Array(20).fill('........')], height: ['9', '.........', ...Array(20).fill('7.......')], turret: 3 }, true);
    expect(r.warnings).toHaveLength(LOOK.maxWarnings + 1);
    expect(r.warnings[LOOK.maxWarnings]).toMatch(/^and \d+ more$/);
    expect(isValid(r.look!, 'bot')).toBe(true);
  });
});

describe('repairLook: team colour', () => {
  it('recolours accent cells when there is too little team colour', () => {
    const g = hull({ 6: ['....PPAA', '00002211'], 7: ['....PPPA', '00002221'] });
    const r = bot(g);
    expect(r.look!.colour[6]).toBe('....PPTT');
    expect(r.look!.colour[7]).toBe('....PPPT');
    expect(r.warnings).toEqual(['hull: fewer than 4 team-colour (T) cells; 3 cells recoloured to T (accent first, then the highest)']);
  });
  it('with no accent either, recolours the highest cells until there are four', () => {
    const g = hull({ 6: ['....PPPP', '00001251'], 7: ['....PPPP', '00001141'] });
    const r = bot(g);
    expect(r.look!.colour[6]).toBe('....PPTP');
    expect(r.look!.colour[7]).toBe('....PPTP');
    expect(teamCells(r.look!)).toBe(4);
  });
  it('a model of one cell becomes all team colour', () => {
    const r = bot(hull({ 6: ['.......P', '00000003'] }));
    expect(r.look!.colour[6]).toBe('.......T');
    expect(isValid(r.look!, 'bot')).toBe(true);
  });
  it('tops up from the highest cells when the accent is not enough', () => {
    const g = hull({ 6: ['....PPPA', '00001251'] });
    expect(bot(g).look!.colour[6]).toBe('....PPTT');
  });
});

describe('repairLook: turret', () => {
  it('gives an armed design the standard turret when it has none', () => {
    const r = bot(PLAIN(), true);
    expect(r.look!.turret).toEqual(defaultTurret());
    expect(r.warnings).toEqual(['turret: none given; the standard turret is used']);
    expect(bot({ ...PLAIN(), turret: { colour: Array(8).fill('....'), height: Array(8).fill('0000') } }, true).look!.turret).toEqual(defaultTurret());
  });
  it('keeps a valid turret', () => {
    const r = bot({ ...PLAIN(), turret: defaultTurret() }, true);
    expect(r).toEqual({ look: { ...PLAIN(), turret: defaultTurret() }, warnings: [] });
  });
  it('drops a turret from an unarmed design or a base', () => {
    const r = bot({ ...PLAIN(), turret: defaultTurret() }, false);
    expect(r.look!.turret).toBeUndefined();
    expect(r.warnings).toEqual(['turret: this design has no weapon; ignored']);
    const b = repairLook({ ...hull({ 3: ['........TTTT', '000000002222'] }, 24, 12), turret: defaultTurret() }, 'base', true);
    expect(b.look!.turret).toBeUndefined();
    expect(b.warnings).toEqual(['turret: a base has none; ignored']);
  });
  it('clamps the rows it turns about and sits on', () => {
    const r = bot({ ...PLAIN(), turret: { ...defaultTurret(), pivot_row: 99, mount_row: -3 } }, true);
    expect(r.look!.turret!.pivot_row).toBe(7);
    expect(r.look!.turret!.mount_row).toBe(0);
    expect(r.warnings).toEqual(['turret: pivot_row 99 is out of range; 7 used', 'turret: mount_row -3 is out of range; 0 used']);
    const d = bot({ ...PLAIN(), turret: { colour: defaultTurret().colour, height: defaultTurret().height, pivot_row: 'x', mount_row: 2.5 } }, true);
    expect(d.look!.turret!.pivot_row).toBe(6);
    expect(d.look!.turret!.mount_row).toBe(8);
  });
  it('keeps a turret between 6 and 12 rows long', () => {
    const t = defaultTurret();
    const short = bot({ ...PLAIN(), turret: { ...t, colour: t.colour.slice(4), height: t.height.slice(4) } }, true).look!.turret!;
    expect(short.colour).toHaveLength(6);
    const long = bot({ ...PLAIN(), turret: { ...t, colour: [...Array(10).fill('...L'), ...t.colour], height: [...Array(10).fill('0001'), ...t.height] } }, true).look!.turret!;
    expect(long.colour).toHaveLength(12);
  });
});

describe('repairLook: input that is no look at all', () => {
  it.each([['a string', 'nope'], ['a number', 42], ['an array', []], ['grids of the wrong type', { colour: null, height: 7 }], ['an empty model', hull()]])('%s gives the default look and one warning', (_n, input) => {
    const r = bot(input, true);
    expect(r.look).toBeNull();
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toMatch(/^look: .*; the default look is used$/);
  });

  it('never throws, and whatever it keeps is valid', () => {
    const rng = new Rng(20261213);
    const pick = <T>(a: T[]): T => a[rng.below(a.length)];
    const text = () => Array.from({ length: rng.below(14) }, () => pick([...'.PSATDLWGOBxq0123456789日 '])).join('');
    const junk = (depth: number): unknown => {
      const k = rng.below(depth > 2 ? 5 : 8);
      if (k === 0) return text();
      if (k === 1) return rng.below(40) - 10;
      if (k === 2) return null;
      if (k === 3) return undefined;
      if (k === 4) return rng.below(2) === 0;
      if (k === 5) return Array.from({ length: rng.below(30) }, () => (rng.below(4) ? text() : junk(depth + 1)));
      const grid = () => Array.from({ length: rng.below(30) }, () => (rng.below(6) ? text() : junk(depth + 1)));
      return { colour: rng.below(8) ? grid() : junk(depth + 1), height: rng.below(8) ? grid() : junk(depth + 1), turret: rng.below(2) ? junk(depth + 1) : undefined, pivot_row: junk(3), mount_row: junk(3) };
    };
    let kept = 0;
    for (let i = 0; i < 400; i++) {
      const kind = rng.below(3) ? 'bot' : 'base', armed = rng.below(2) === 0;
      const r = repairLook(junk(0), kind, armed);
      expect(r.warnings.length).toBeLessThanOrEqual(LOOK.maxWarnings + 1);
      if (!r.look) continue;
      kept++;
      expect(isValid(r.look, kind)).toBe(true);
      expect(!!r.look.turret).toBe(kind === 'bot' && armed);
    }
    expect(kept).toBeGreaterThan(40);
  });
});

describe('repairLivery', () => {
  const cur = { primary: '#aa3300', accent: '#00ff88' };
  it('takes valid colours, lower-cased, and keeps what is left out', () => {
    expect(repairLivery({ primary: '#C8372D' }, cur)).toEqual({ livery: { primary: '#c8372d', accent: '#00ff88' }, warnings: [] });
    expect(repairLivery({ accent: '#ffffff' }, cur).livery).toEqual({ primary: '#aa3300', accent: '#ffffff' });
    expect(repairLivery(undefined, cur)).toEqual({ livery: cur, warnings: [] });
  });
  it('keeps the current colour when one is not a colour', () => {
    const r = repairLivery({ primary: 'red', accent: '#12' }, cur);
    expect(r.livery).toEqual(cur);
    expect(r.warnings).toHaveLength(2);
    expect(repairLivery('blue', cur)).toEqual({ livery: cur, warnings: ['livery: it must be an object with primary and accent colours; unchanged'] });
    expect(repairLivery({ primary: 7 }, cur).warnings).toHaveLength(1);
  });
  it('lightens a colour too dark to see', () => {
    const r = repairLivery({ primary: '#000000', accent: '#0a0a12' }, cur);
    expect(r.livery.primary).not.toBe('#000000');
    expect(r.livery.primary).toMatch(/^#[0-9a-f]{6}$/);
    expect(r.warnings).toHaveLength(2);
    expect(r.warnings[0]).toMatch(/^livery: primary #000000 is too dark to see on the ground; lightened to #/);
    expect(repairLivery(r.livery, cur)).toEqual({ livery: r.livery, warnings: [] });
  });
});
