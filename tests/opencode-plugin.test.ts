// The OpenCode plugin a dev box loads (src/devbox/opencode-plugin.ts): after a compaction, OpenCode's own "stop and ask
// for clarification" is replaced in what the model is sent.
import { describe, expect, it } from 'vitest';
import { OrewarPlugin } from '../src/devbox/opencode-plugin';

describe('the dev box\'s OpenCode plugin', () => {
  it('replaces OpenCode\'s message after a compaction, and nothing else', async () => {
    const hooks = await OrewarPlugin();
    const messages = [
      { parts: [{ type: 'text', text: 'Wake-up at tick 400' }] },
      { parts: [{ type: 'text', text: '<summary>did stuff</summary>' }] },
      { parts: [{ type: 'text', text: 'Continue if you have next steps, or stop and ask for clarification if you are unsure how to proceed.', synthetic: true, metadata: { compaction_continue: true } }] },
    ];
    await hooks['experimental.chat.messages.transform']({}, { messages });
    expect(messages[0].parts[0].text).toBe('Wake-up at tick 400');
    expect(messages[1].parts[0].text).toBe('<summary>did stuff</summary>');
    expect(messages[2].parts[0].text).toMatch(/^Your harness compacted this conversation into the summary above/);
    expect(messages[2].parts[0].text).toContain('Nobody will answer a question');
    expect(messages[2].parts[0].text).not.toContain('ask for clarification');
  });

  it('cuts a shell command\'s timeout to ten minutes, and leaves shorter ones and other tools alone', async () => {
    const hooks = await OrewarPlugin();
    const long = { args: { command: 'xargs -P 6 orewar simulate_match', timeout: 3_600_000 } };
    await hooks['tool.execute.before']({ tool: 'bash' }, long);
    expect(long.args.timeout).toBe(600_000);
    const short = { args: { command: 'ls', timeout: 5000 } }, none = { args: { command: 'ls' } as { command: string; timeout?: number } };
    await hooks['tool.execute.before']({ tool: 'bash' }, short);
    await hooks['tool.execute.before']({ tool: 'bash' }, none);
    expect(short.args.timeout).toBe(5000);
    expect(none.args.timeout).toBeUndefined();
    const other = { args: { timeout: 3_600_000 } };
    await hooks['tool.execute.before']({ tool: 'read' }, other);
    expect(other.args.timeout).toBe(3_600_000);
  });

  it('rewrites the tool descriptions written for a coding assistant with a user, and leaves others alone', async () => {
    const hooks = await OrewarPlugin();
    const tool = async (toolID: string, description: string) => {
      const out = { description, parameters: {} };
      await hooks['tool.definition']({ toolID }, out);
      return out.description;
    };
    const bash = await tool('bash', 'Executes a given bash command...\n# Git and GitHub\n- Only commit, amend, push, or create PRs when explicitly requested.');
    expect(bash).not.toMatch(/explicitly requested|GitHub/);
    expect(bash).toContain('at most 10 minutes');
    expect(await tool('write', 'Writes a file.\n- ALWAYS prefer editing existing files in the codebase. NEVER write new files unless explicitly required.\n- NEVER proactively create documentation files (*.md).\n- Overwrites.'))
      .toBe('Writes a file.\n- Overwrites.');
    expect(await tool('grep', '- Fast content search\n- When you are doing an open-ended search, use the Task tool instead')).toBe('- Fast content search');
    expect(await tool('todowrite', 'Surfaces status to the user.')).not.toContain('user');
    expect(await tool('read', 'Read a file. NEVER write new files.')).toBe('Read a file. NEVER write new files.');
  });

  it('exports nothing but the plugin: OpenCode takes every export for one', async () => {
    expect(Object.keys(await import('../src/devbox/opencode-plugin'))).toEqual(['OrewarPlugin']);
  });
});
