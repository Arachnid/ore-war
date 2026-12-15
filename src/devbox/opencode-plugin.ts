// An OpenCode plugin, loaded by a dev box's OpenCode (cloud/devbox/start.sh names it in OpenCode's config; OpenCode
// runs TypeScript as it is). It imports nothing, so it loads with no packages installed, and it exports nothing but the
// plugin: OpenCode 1.19.6 takes every export for one, and with any other it loads none of them.
//
// After OpenCode compacts a long conversation into a summary, it adds a message of its own to carry on: "Continue if
// you have next steps, or stop and ask for clarification if you are unsure how to proceed." Nobody can answer in a
// match, and the rules say never to stop and ask; MiMo spent over 100 lines of reasoning on the clash in match rjwv
// (2026-12-15). OpenCode has no setting for that message, so before each model call this puts ours in its place.
// In OpenCode 1.19.6 it is a synthetic text part marked `metadata.compaction_continue`; the hook changes what the
// model is sent, not the session as stored.
//
// It also caps how long one shell command may run (SHELL_MAX_MS): the model names a bash tool's timeout itself, and
// every second of it comes out of its match's time budget. Nothing an agent does here needs one command to run
// longer; a longer timeout is cut to this.

/** What the model is told after its conversation was compacted. */
const COMPACTED = 'Your harness compacted this conversation into the summary above, to make room. Carry on from where you were. Nobody will answer a question, so decide for yourself and act.';

/** The longest one shell command may run, in ms (the agents' docs say 10 minutes). */
const SHELL_MAX_MS = 600_000;

interface Part { type: string; text?: string; metadata?: Record<string, unknown> }

/** Puts COMPACTED in place of OpenCode's own message after a compaction, in the messages about to be sent. */
export const OrewarPlugin = async () => ({
  'experimental.chat.messages.transform': async (_input: unknown, output: { messages: { parts: Part[] }[] }) => {
    for (const m of output.messages) for (const p of m.parts) if (p.type === 'text' && p.metadata?.compaction_continue) p.text = COMPACTED;
  },
  // OpenCode runs the tool with these very args, so a timeout set here is the one it keeps to.
  'tool.execute.before': async (input: { tool?: string }, output: { args?: { timeout?: unknown } }) => {
    if (input.tool !== 'bash' || !output.args) return;
    const t = output.args.timeout;
    if (typeof t === 'number' && t > SHELL_MAX_MS) output.args.timeout = SHELL_MAX_MS;
  },
});
