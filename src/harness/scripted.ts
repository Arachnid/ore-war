import { designCost, designCrystal } from '../config';
import { EXAMPLES } from './examples';
import type { Agent, WakeRecord } from './agent';
import type { Observation } from './observe';
import type { ToolExecutor } from './tools';

const RAIDER = EXAMPLES.find((e) => e.name === 'raider')!.parts!;
const RAIDER_COST = designCost(RAIDER), RAIDER_CRYSTAL = designCrystal(RAIDER);

export type Policy = (obs: Observation, tools: ToolExecutor, wake: number) => Promise<void>;

/** A fixed policy using the same tools as a model. For tests, demos and as a baseline opponent. */
export class ScriptedAgent implements Agent {
  readonly model = 'scripted';
  private wakes = 0;
  constructor(private policy: Policy = defaultPolicy) {}
  async wake(obs: Observation, tools: ToolExecutor): Promise<WakeRecord> {
    await this.policy(obs, tools, this.wakes++);
    return { transcript: tools.log.slice(), calls: tools.log.length, tokens: { input: 0, output: 0 } };
  }
}

/** One-shot play with the example designs: the foreman base program runs the factory, and the relay is queued by hand because only an agent knows where to post it. */
export const oneShotPolicy: Policy = async (obs, tools, wake) => {
  if (wake > 0) return;
  const d = obs.data;
  await tools.call('set_base_program', { design: 'foreman', blueprints: ['miner', 'relay', 'raider'] });
  if (d.base && d.map) {
    const step = (from: number, to: number) => from + Math.sign(to - from) * 4;
    await tools.call('queue_build', { design: 'relay', message: [step(d.base.x, d.map.width >> 1), step(d.base.y, d.map.height >> 1)] });
  }
};

/** One-shot play of the rush example: the rusher base program builds two miners and then fighters, which go for the point opposite their base. */
export const rushPolicy: Policy = async (_obs, tools, wake) => {
  if (wake === 0) await tools.call('set_base_program', { design: 'rusher', blueprints: ['miner', 'fighter'] });
};

/** Plays the example designs: miners first, a relay towards the middle, then raiders while ore and crystal allow. */
export const defaultPolicy: Policy = async (obs, tools, wake) => {
  const d = obs.data;
  const count = (name: string) => d.own.filter((u) => u.design === name).length;
  if (wake === 0) {
    await tools.call('queue_build', { design: 'miner', count: 2 });
    if (d.base && d.map) {
      const step = (from: number, to: number) => from + Math.sign(to - from) * 4;
      await tools.call('queue_build', { design: 'relay', message: [step(d.base.x, d.map.width >> 1), step(d.base.y, d.map.height >> 1)] });
    }
    await tools.call('write_notes', { text: 'Opening: two miners, a relay, then raiders.' });
    return;
  }
  if (wake === 1 && d.others?.length) await tools.call('send_dm', { to: d.others[0], text: 'Good luck. I will leave your miners alone if you leave mine.' });
  if (d.queue > 0) return;
  if (count('miner') < 4) await tools.call('queue_build', { design: 'miner' });
  else if (d.ore >= RAIDER_COST && d.crystal >= RAIDER_CRYSTAL) await tools.call('queue_build', { design: 'raider', count: Math.min(2, Math.floor(d.ore / RAIDER_COST), Math.floor(d.crystal / RAIDER_CRYSTAL)) });
};
