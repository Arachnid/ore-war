import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import { HARNESS } from '../src/config';
import type { Block, CompleteRequest, Completion, ModelAdapter } from '../src/harness/adapters/types';
import { TRIAL_BRIEF, TRIAL_UNITS, runLookTrial } from '../src/harness/look-trial';
import { defaultLook } from '../src/look/defaults';
import { EXAMPLE_LIVERY, EXAMPLE_LOOKS } from '../src/look/examples';
import { sheetPng } from '../src/look/sheet';
import { DEFAULT_LIVERY } from '../src/look/types';
import { validateParts } from '../src/config';
import { PLAIN, hull } from './look-helpers';

const BASE_LOOK = () => hull({ 10: ['......PPPPTT', '000000222244'], 11: ['......PPPPTT', '000000222244'] }, 24, 12);
/** A model that answers with the given tool calls, then ends its turn. */
class Canned implements ModelAdapter {
  seen: CompleteRequest[] = [];
  constructor(private turns: { name: string; input: unknown }[][]) {}
  async complete(req: CompleteRequest): Promise<Completion> {
    this.seen.push(JSON.parse(JSON.stringify(req)));
    const turn = this.turns.shift() ?? [{ name: 'end_turn', input: {} }];
    const content: Block[] = turn.map((c, i) => ({ type: 'tool_use', id: `c${this.seen.length}_${i}`, name: c.name, input: c.input }));
    return { stop: 'tool_use', content, usage: { input: 100, output: 50 } };
  }
}

describe('look trial', () => {
  it('asks for the six designs with parts the game accepts', () => {
    expect(TRIAL_UNITS.map((u) => u.name)).toEqual(['skirmisher', 'heavy', 'hauler', 'scout', 'relay', 'tug']);
    for (const u of TRIAL_UNITS) { expect(validateParts(u.parts), u.name).toBeNull(); expect(TRIAL_BRIEF).toContain(`- ${u.name}: `); }
  });

  it('reports what a model set, what was repaired at its first attempt, and what it left alone', async () => {
    const model = new Canned([[
      { name: 'set_livery', input: { primary: '#aa3300', accent: '#00ff88', base: BASE_LOOK() } },
      { name: 'set_look', input: { design: 'hauler', look: PLAIN() } },
      { name: 'set_look', input: { design: 'scout', look: { colour: ['PPPPPPPPPP'], height: ['1111111111'] } } },
      { name: 'set_look', input: { design: 'tug', look: 'a tow truck' } },
      { name: 'set_look', input: { design: 'nonesuch', look: PLAIN() } },
    ], [{ name: 'set_look', input: { design: 'scout', look: PLAIN() } }]]);
    const fleet = await runLookTrial(model, 'canned');
    expect(fleet.model).toBe('canned');
    expect(fleet.livery).toEqual({ primary: '#aa3300', accent: '#00ff88' });
    expect(fleet.liverySet).toBe(true);
    expect(fleet.base).toEqual({ given: true, look: BASE_LOOK(), warnings: [] });
    const unit = (n: string) => fleet.units.find((u) => u.name === n)!;
    expect(unit('hauler')).toEqual({ name: 'hauler', given: true, look: PLAIN(), warnings: [], attempts: 1 });
    expect(unit('scout').attempts).toBe(2);
    expect(unit('scout').look).toEqual(PLAIN());            // the look it ended with
    expect(unit('scout').warnings.length).toBeGreaterThan(1); // the repairs to its first attempt
    expect(unit('tug')).toMatchObject({ given: false, attempts: 1, warnings: ['look: it must be an object with colour and height grids; the default look is used'] });
    expect(unit('heavy')).toMatchObject({ given: false, attempts: 0, warnings: [] });
    expect(unit('heavy').look).toEqual(defaultLook(TRIAL_UNITS[1].parts));
    expect(fleet.calls).toBe(7);
    expect(fleet.usage!.calls).toBe(3);
    // What the model was shown: the Looks rules and the brief, and no pictures.
    expect(model.seen[0].system).toContain('# Looks');
    expect(JSON.stringify(model.seen[0].messages)).toContain('set your colours and the look of your base with set_livery');
    expect(JSON.stringify(model.seen)).not.toContain('pngBase64');
    expect(HARNESS.look.preview).toBe(true); // put back as it was
  });

  it('a model that does nothing leaves defaults everywhere; with previews on, pictures go back', async () => {
    const idle = await runLookTrial(new Canned([]), 'idle');
    expect(idle.liverySet).toBe(false);
    expect(idle.livery).toEqual(DEFAULT_LIVERY);
    expect(idle.base.given).toBe(false);
    expect(idle.units.every((u) => !u.given && u.attempts === 0)).toBe(true);
    const seeing = new Canned([[{ name: 'set_look', input: { design: 'hauler', look: PLAIN() } }]]);
    await runLookTrial(seeing, 'seeing', { preview: true });
    expect(JSON.stringify(seeing.seen[1])).toContain('pngBase64');
  });
});

describe('fleet sheet', () => {
  const fleet = { livery: EXAMPLE_LIVERY, team: 0x3b82f6, units: Object.values(EXAMPLE_LOOKS), base: defaultLook(null) };
  it('draws one band per fleet', () => {
    const one = PNG.sync.read(Buffer.from(sheetPng([fleet]))), two = PNG.sync.read(Buffer.from(sheetPng([fleet, { ...fleet, team: 0xe5484d }])));
    expect(one.width).toBeGreaterThan(600);
    expect(two.height).toBe(one.height * 2);
    expect(two.width).toBe(one.width);
  });
  it('needs a fleet', () => { expect(() => sheetPng([])).toThrow('a sheet needs at least one fleet'); });
});
