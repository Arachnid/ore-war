// The look trial: can a model design a fleet's looks at the first attempt? One tool turn, with the real Looks rules
// and the real set_look and set_livery tools, and (by default) no pictures back, so what is measured is the first try.
// Run against live models by scripts/look-trial.ts; the brief follows docs/graphics-trial/voxel-brief.md.
import { HARNESS, type Budgets, type Parts } from '../config';
import type { Look, Livery } from '../look/types';
import type { ModelAdapter } from './adapters/types';
import { LlmAgent } from './agent';
import { Library } from './library';
import { LOOKS } from './prompt';
import type { Usage } from './spend';
import { ToolExecutor } from './tools';

const P = (over: Partial<Parts>): Parts => ({ drive: 1, plant: 1, battery: 1, armour: 0, weapon: 0, cargo: 0, hitch: 0, antenna: 1, sensor: 1, cpu: 1, ...over });
export const TRIAL_UNITS: { name: string; about: string; parts: Parts }[] = [
  { name: 'skirmisher', about: 'light gun bot, one gun', parts: P({ weapon: 1, drive: 2 }) },
  { name: 'heavy', about: 'big slow tank, twin-barrel gun', parts: P({ weapon: 2, armour: 2, battery: 2 }) },
  { name: 'hauler', about: 'ore truck with an open cargo bin', parts: P({ cargo: 2 }) },
  { name: 'scout', about: 'small fast unarmed bot', parts: P({ drive: 3, sensor: 2 }) },
  { name: 'relay', about: 'radio relay with a dish antenna and a big power plant', parts: P({ antenna: 1, plant: 2 }) },
  { name: 'tug', about: 'tow truck with a hitch at the rear', parts: P({ hitch: 1, battery: 2 }) },
];
const SYSTEM = `You command a faction in Ore Wars, a top-down robot strategy game watched by spectators. This session is only about how your faction looks.\n\n# Looks\n\n${LOOKS}`;
export const TRIAL_BRIEF = `Your library holds six bot designs, already programmed:\n${TRIAL_UNITS.map((u) => `- ${u.name}: ${u.about}`).join('\n')}\n\n` +
  'Invent your faction: a visual theme and two livery colours. Then, in this one turn: set your colours and the look of your base with set_livery, give each of the six designs a look with set_look, and call end_turn. ' +
  'You get one attempt at each: nothing you write is shown back to you as a picture. Make the fleet one family, and each design clearly different from the others at a glance.';
export const TRIAL_BUDGETS: Budgets = { toolCallsPerWake: 16, outputTokensPerWake: 40_000, maxTokensPerCall: 16_000, contextTokens: HARNESS.contextTokens };

export interface TrialUnit { name: string; /** The model set a look that was kept (not the default). */ given: boolean; look: Look; /** Repairs made to its first attempt. */ warnings: string[]; /** How many times it set this look. */ attempts: number }
export interface TrialFleet {
  model: string; livery: Livery; liverySet: boolean; units: TrialUnit[];
  base: { given: boolean; look: Look; warnings: string[] };
  calls: number; usage?: Usage; skipped?: string;
}

const repairs = (result: string): string[] => result.split('\n').filter((l) => l.startsWith('- ')).map((l) => l.slice(2));

/** One model, one fleet. `preview`: send pictures back (then later attempts are not first attempts; `warnings` still counts only the first). */
export async function runLookTrial(adapter: ModelAdapter, model: string, o: { preview?: boolean; budgets?: Budgets } = {}): Promise<TrialFleet> {
  const lib = new Library(), tools = new ToolExecutor(lib);
  for (const u of TRIAL_UNITS) {
    const r = await lib.save(u.name, 'bot', u.parts, 'export function tick(): void {}');
    if (!r.ok) throw new Error(`trial design "${u.name}" was rejected: ${r.error}`);
  }
  const agent = new LlmAgent(adapter, { system: SYSTEM, model, vision: !!o.preview, budgets: o.budgets ?? TRIAL_BUDGETS });
  const before = HARNESS.look.preview;
  HARNESS.look.preview = !!o.preview;
  let record;
  try { record = await agent.wake({ tick: 0, text: TRIAL_BRIEF, data: {} as never }, tools); } finally { HARNESS.look.preview = before; }
  const calls = (name: string, design?: string) => tools.log.filter((l) => l.name === name && !l.isError && (design === undefined || (l.input as { design?: unknown })?.design === design));
  const baseCalls = calls('set_livery').filter((l) => (l.input as { base?: unknown })?.base !== undefined);
  return {
    model, livery: { ...lib.livery }, liverySet: calls('set_livery').length > 0,
    units: TRIAL_UNITS.map((u) => {
      const mine = calls('set_look', u.name);
      return { name: u.name, given: !!lib.designs.get(u.name)!.look, look: lib.lookOf(u.name), warnings: mine.length ? repairs(mine[0].result) : [], attempts: mine.length };
    }),
    base: { given: !!lib.baseLook, look: lib.baseLookOrDefault(), warnings: baseCalls.length ? repairs(baseCalls[0].result) : [] },
    calls: record.calls, ...(record.usage ? { usage: record.usage } : {}), ...(record.skipped ? { skipped: record.skipped } : {}),
  };
}
