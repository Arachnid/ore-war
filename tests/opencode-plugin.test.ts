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

  it('exports nothing but the plugin: OpenCode takes every export for one', async () => {
    expect(Object.keys(await import('../src/devbox/opencode-plugin'))).toEqual(['OrewarPlugin']);
  });
});
