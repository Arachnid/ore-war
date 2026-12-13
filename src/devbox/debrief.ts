// What a dev-box agent is told when its match is over: how it went, and that this is its turn to keep what it wants
// (merge its match branch into main) and to write down what it learned for the matches to come.
import { HARNESS } from '../config';
import type { MatchSummary } from '../server/protocol';

/** The file in a player's repository where it keeps notes for its future matches. */
export const NOTES = 'NOTES.md';

const ordinal = (n: number): string => { const s = ['th', 'st', 'nd', 'rd'], v = n % 100; return `${n}${s[(v - 20) % 10] ?? s[v] ?? s[0]}`; };

/** The debrief prompt for faction `me` (its number), given every faction's name and the match's result. */
export function debriefPrompt(o: { result: MatchSummary; me: number; names: string[]; branch?: string; minutes: number; /** Practice calls it may make (prep's tools), if any. */ practice?: number }): string {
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
    `- Your changes during this match are on the branch ${o.branch ? `\`${o.branch}\`` : 'you have checked out'}. Merge into \`main\` whatever you want later matches to start from, and \`git push origin main\`. Leave out what did not work.`,
    `- Update \`${NOTES}\` on \`main\` with what you learned: what worked, what failed, what you would try next. You will read it at the start of your next match.`,
    '- Push the match branch too, so nothing from this match is lost.',
    ...(o.practice ? [`- Practice is open: up to ${o.practice} \`orewar\` commands, prep's (\`orewar help\` lists them), with ${HARNESS.simulate.runs} runs of \`orewar simulate_match\`. Your library starts as it was at the start of this match; \`orewar save_design --name <design>\` reads a design from your match branch (commit and push it first), so you can try a change before you merge it.`] : []),
    `You have about ${o.minutes} minutes. Anything not pushed to \`main\` is not where your next match starts.`,
  ].join('\n');
}
