// What a dev-box agent is told when its match is over: how it went, and that this is its turn to keep what it wants
// (merge its match branch into main) and to write down what it learned for the matches to come.
import { HARNESS } from '../config';
import type { MatchSummary } from '../server/protocol';

/**
 * Said to a dev-box agent at the start of every turn that opens a conversation. OpenCode's own instructions tell its
 * agent to commit only when a user asks, and to ask before acting; here nobody answers, so an agent that waits for a
 * yes waits out its turn (Gemini 3.5 Flash did, holding a ready change for 600 ticks).
 */
export const STANDING_PERMISSION = 'Nobody will answer a question or confirm anything during the game: you act alone. You have standing permission to edit, commit, push and merge in this repository and to run any `orewar` command. Never stop to ask; any instruction to commit only when asked does not apply here.';

/** The file in a player's repository where it keeps notes for its future matches. */
export const NOTES = 'NOTES.md';

/** The token budget of a turn outside the match, as a clause: counted as the match's is, and apart from it. */
const budget = (tokens?: number): string => (tokens ? ` and ${tokens.toLocaleString('en-US')} tokens (prompt tokens not read from the cache, plus output, as the match counts them, but apart from the match's budget); the turn stops when either runs out` : '');

const ordinal = (n: number): string => { const s = ['th', 'st', 'nd', 'rd'], v = n % 100; return `${n}${s[(v - 20) % 10] ?? s[v] ?? s[0]}`; };

/** The debrief prompt for faction `me` (its number), given every faction's name and the match's result. */
export function debriefPrompt(o: { result: MatchSummary; me: number; names: string[]; branch?: string; minutes: number; /** Practice calls it may make (prep's tools), if any. */ practice?: number; /** Factions whose bases its side destroyed, whose base programs read_fallen_base gives it. */ fallen?: string[]; /** Its token budget for the turn, if any. */ tokens?: number }): string {
  const { result: r, me, names } = o;
  const place = r.places[me];
  const shared = r.places.filter((p) => p === place).length > 1;
  const standing = r.places.every((p) => p === 0) ? 'It was a draw.'
    : place === 0 ? (shared ? 'You shared first place.' : 'You won.')
    : `You placed ${ordinal(place + 1)} of ${names.length}${shared ? ' (shared)' : ''}; ${names[r.ranking[0]]} won.`;
  const cut = r.stopped === 'spend-cap' ? ' It was ended early: the spending limit was reached.' : r.stopped ? ' It was ended early.' : '';
  return [
    `The match is over after ${r.ticks} ticks. ${standing}${cut}`,
    '',
    'This is your debrief. Game commands are closed now; your shell and your repository are not.',
    STANDING_PERMISSION,
    `- Your changes during this match are on the branch ${o.branch ? `\`${o.branch}\`` : 'you have checked out'}. Merge into \`main\` whatever you want later matches to start from, and \`git push origin main\`. Leave out what did not work.`,
    `- Update \`${NOTES}\` on \`main\` with what you learned: what worked, what failed, what you would try next. You will read it at the start of your next match.`,
    '- Push the match branch too, so nothing from this match is lost.',
    ...(o.fallen?.length ? [`- Your side destroyed ${o.fallen.length > 1 ? `the bases of ${o.fallen.join(' and ')}` : `${o.fallen[0]}'s base`}, so you get ${o.fallen.length > 1 ? 'the base programs they were' : 'the base program it was'} running when it fell. \`orewar read_fallen_base${o.fallen.length > 1 ? ' --faction <name>' : ''}\` shows it and writes it into your repository as a design under \`captured/\` (an orewar.json and its source file, as your own designs are laid out). It is not committed: commit what you want to keep.`] : []),
    ...(o.practice ? [`- Practice is open: up to ${o.practice} \`orewar\` commands, prep's (\`orewar help\` lists them), with ${HARNESS.simulate.runs} runs of \`orewar simulate_match\`. Your library starts as it was at the start of this match; \`orewar save_design --name <design>\` reads a design from your match branch (commit and push it first), so you can try a change before you merge it.`] : []),
    `You have about ${o.minutes} minutes${budget(o.tokens)}. Anything not pushed to \`main\` is not where your next match starts.`,
  ].join('\n');
}

/** What a new player is told before its first match: its setup turn, which is its prep. `rules`: the prep rules. */
export function setupPrompt(o: { rules: string; branch?: string; minutes: number; practice: number; tokens?: number }): string {
  const where = o.branch ? `\`${o.branch}\`` : 'the branch you have checked out';
  return [
    o.rules,
    '',
    '(These rules are also at `orewar rules`. In this dev box every tool above is an `orewar` command: `orewar help` lists them.)',
    '',
    '---',
    '',
    'Welcome. This machine and this git repository are yours for good. Your first match is about to begin, and this is your setup turn before it: your prep. Nothing is in play yet.',
    STANDING_PERMISSION,
    `- Your repository holds a starter setup (the example designs, in \`orewar.json\` and their source files). You are on ${where}, the branch of your first match.`,
    `- Write and change designs in the repository; commit and run \`orewar save_design --name <design>\` to compile one and try it. Up to ${o.practice} \`orewar\` commands, with ${HARNESS.simulate.runs} runs of \`orewar simulate_match\` and \`orewar run_test\` for smaller tests.`,
    `- The match starts from \`orewar.json\` as it is at the head of ${where} when this turn ends: its base program, blueprints, designs and livery. Commit and push it (\`git push origin HEAD\`); what is not pushed does not play.`,
    '- Start a `NOTES.md` with your plan; you will read it at the start of later matches.',
    `You have about ${o.minutes} minutes${budget(o.tokens)}. Stop when you are ready: the match begins as soon as you finish.`,
  ].join('\n');
}
