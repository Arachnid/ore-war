import type { Agent } from './agent';
import { Library, type PrepFile } from './library';
import { ToolExecutor } from './tools';

/** One prep session: the agent builds its library with no map and no opponent. The result is reused for every match. */
export async function runPrep(agent: Agent, model: string): Promise<PrepFile & { skipped?: string }> {
  const lib = await Library.withExamples();
  const tools = new ToolExecutor(lib);
  tools.beginWake();
  const text = 'This is your prep session. Your library holds the example designs. Build and test what you want to start every match with, write your notes, then call end_turn.';
  let skipped: string | undefined;
  try { skipped = (await agent.wake({ tick: 0, text, data: { ore: 0, fuel: 0, hp: 0, queue: 0, own: [], enemies: [] } }, tools)).skipped; }
  catch (e) { skipped = `agent failed: ${(e as Error).message}`; }
  return { ...lib.toFile(model), ...(skipped ? { skipped } : {}) };
}
