import type { Agent } from './agent';
import { Library, type PrepFile } from './library';
import { ToolExecutor, type Practice } from './tools';
import type { Usage } from './spend';

/** One prep session: the agent builds its library with no map and no opponent. The result is reused for every match. */
export async function runPrep(agent: Agent, model: string, opts: { examples?: boolean; practice?: Practice } = {}): Promise<PrepFile & { skipped?: string }> {
  const scratch = opts.examples === false;
  const lib = scratch ? new Library() : await Library.withExamples();
  const tools = new ToolExecutor(lib, undefined, opts.practice);
  tools.beginWake();
  const text = (scratch
    ? 'This is your prep session. Your library is empty: every design your faction will have is one you write here. Write, test and save your bots and a base program, try the whole setup with simulate_match, write your notes, then call end_turn.'
    : 'This is your prep session. Your library holds the example designs. Build and test what you want to start every match with, try the whole setup with simulate_match and improve it until you are satisfied, write your notes, then call end_turn.')
    + ' This is the only preparation you get, and whatever you leave unused of this session\'s budget is lost.';
  return session(agent, model, lib, tools, text);
}

async function session(agent: Agent, model: string, lib: Library, tools: ToolExecutor, text: string): Promise<PrepFile & { skipped?: string }> {
  let usage: Usage | undefined;
  let skipped: string | undefined, transcript: unknown[] = [];
  try { const rec = await agent.wake({ tick: 0, text, data: { ore: 0, crystal: 0, hp: 0, queue: 0, own: [], enemies: [] } }, tools); skipped = rec.skipped; usage = rec.usage; transcript = rec.transcript; }
  catch (e) { skipped = `agent failed: ${(e as Error).message}`; }
  return { ...lib.toFile(model), ...(usage ? { usage } : {}), ...(transcript.length ? { transcript } : {}), ...(skipped ? { skipped } : {}) };
}

/** A revision session: the agent starts from the library an earlier prep left, reads `brief` (how that setup did
 *  in a series: src/harness/revise.ts) and may change anything, with the tools of prep. `practice.rivals` lets
 *  simulate_match play the setups it met. The result is a new prep file; `usage` and `transcript` are this session's alone. */
export async function runRevision(agent: Agent, model: string, prep: PrepFile, brief: string, practice: Practice = {}): Promise<PrepFile & { skipped?: string }> {
  const lib = await Library.fromFile(prep);
  const tools = new ToolExecutor(lib, undefined, practice);
  tools.beginWake();
  return session(agent, model, lib, tools, brief);
}
