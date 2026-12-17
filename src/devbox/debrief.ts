// What a dev-box agent is told when its match is over: how it went, and that this is its turn to keep what it wants
// (merge its match branch into main) and to write down what it learned for the matches to come.
import { HARNESS } from '../config';
import type { PrepFile } from '../harness/prep-file';
import { EXAMPLE_LIVERY, EXAMPLE_LOOKS } from '../look/examples';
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
const budget = (tokens?: number): string => (tokens ? ` and ${tokens.toLocaleString('en-US')} tokens (prompt tokens not read from the cache, plus output, as the match counts them, but apart from the match's budget); the turn stops when either runs out. Every \`orewar\` answer ends with what is left, and when little is left you are interrupted once and told to save your work` : '');

const ordinal = (n: number): string => { const s = ['th', 'st', 'nd', 'rd'], v = n % 100; return `${n}${s[(v - 20) % 10] ?? s[v] ?? s[0]}`; };

/** The debrief prompt for faction `me` (its number), given every faction's name and the match's result. */
export function debriefPrompt(o: { result: MatchSummary; me: number; names: string[]; branch?: string; minutes: number; /** Practice calls it may make (prep's tools), if any. */ practice?: number; /** Factions whose bases its side destroyed, whose base programs read_fallen_base gives it. */ fallen?: string[]; /** Its token budget for the turn, if any. */ tokens?: number; /** match_record and its companions are offered. */ record?: boolean }): string {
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
    ...(o.record ? ['- `orewar sim <query> --match` asks about the match you just played, with the same commands that read your practice matches (`orewar help sim`): `sim record --match` how it went for your side (each side\'s economy over time, your fleet by design, who shot your units and your base and for how much, your radio, your programs\' traps, the log lines of bots out of contact); `sim events --match` what happened, tick by tick (`--type died,trap,log`, `--unit <id>`, `--from <tick>`); `sim unit <id> --match` one unit\'s life; `sim report --at <tick> --match` the report you read then. Start with `orewar sim events --type died --match`, then `orewar sim unit <id> --match` on the first of your bots lost. Other sides\' bots are named, with their parts, only where you studied a wreck built the same way.'] : []),
    `- Your changes during this match are on the branch ${o.branch ? `\`${o.branch}\`` : 'you have checked out'}. Merge into \`main\` whatever you want later matches to start from, and \`git push origin main\`. Leave out what did not work.`,
    '- Anything not merged into `main` and pushed when this turn ends is lost: your next match starts from `main`, and nothing reads this branch again. So work in small steps: commit each change that works, merge it into `main` and push straight away, rather than saving it all for the end.',
    `- Update \`${NOTES}\` on \`main\` with what you learned: what worked, what failed, what you would try next. You will read it at the start of your next match.`,
    '- Push the match branch too, so nothing from this match is lost.',
    ...(o.fallen?.length ? [`- Your side destroyed ${o.fallen.length > 1 ? `the bases of ${o.fallen.join(' and ')}` : `${o.fallen[0]}'s base`}, so you get ${o.fallen.length > 1 ? 'the base programs they were' : 'the base program it was'} running when it fell. \`orewar read_fallen_base${o.fallen.length > 1 ? ' --faction <name>' : ''}\` shows it and writes it into your repository as a design under \`captured/\` (an orewar.json and its source file, as your own designs are laid out). It is not committed: commit what you want to keep.`] : []),
    // Testing now: 41 debrief remarks called a fix untested or said there was no time to test it, and GLM left its
    // fixes for "the next setup turn where I can simulate properly", which a returning player never gets (2026-12-17).
    ...(o.practice ? [`- Practice is open: up to ${o.practice} \`orewar\` commands, prep's (\`orewar help\` lists them), and \`orewar simulate_match\` plays practice matches in your box from your working tree, as many as you like. Your library starts as it was at the start of this match; \`orewar save_design --name <design>\` reads a design from your match branch (commit and push it first), so you can try a change before you merge it. Try each fix in a practice match before you merge it or note it as untested: this turn is the time to test it, not a later one.`] : []),
    `You have about ${o.minutes} minutes${budget(o.tokens)}.`,
  ].join('\n');
}

/** Said once when a debrief is nearly spent, in place of whatever the agent was doing. */
export const debriefLastCall = (left: string): string => `Your debrief is nearly over: ${left} left. Stop what you are doing and save your work now: commit, merge what you want to keep into \`main\`, \`git push origin main\`, and push your match branch. Anything not on \`main\` when the turn ends is lost. Then make your notes in \`${NOTES}\` (on \`main\`) if there is still time.`;

/** Said once when a setup turn is nearly spent. */
export const setupLastCall = (left: string): string => `Your setup turn is nearly over: ${left} left. Stop what you are doing and make sure what you want to play is committed and pushed (\`git push origin HEAD\`): the match plays the head of your match branch as it is when this turn ends. Write your plan in \`${NOTES}\` if there is still time.`;

/**
 * What of a faction's look is still as its setup turn found it: the livery, the base's look, and bot designs in its
 * blueprints whose look is missing, unchanged, or one of the examples'. Empty when it is all its own.
 */
export function unstyled(start: PrepFile, now: PrepFile): string[] {
  const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const examples = Object.values(EXAMPLE_LOOKS);
  const out: string[] = [];
  if (!now.livery || same(now.livery, start.livery) || same(now.livery, EXAMPLE_LIVERY)) out.push('your livery ("livery" in orewar.json: your faction\'s two colours)');
  if (!now.baseLook || same(now.baseLook, start.baseLook)) out.push('your base\'s look ("baseLook" in orewar.json)');
  const was = new Map(start.designs.map((d) => [d.name, d.look]));
  const plain = (now.blueprints ?? []).filter((name, i, all) => all.indexOf(name) === i).filter((name) => {
    const d = now.designs.find((x) => x.name === name);
    return d && d.kind === 'bot' && (!d.look || same(d.look, was.get(name)) || examples.some((e) => same(d.look, e)));
  });
  if (plain.length) out.push(`the look of ${plain.length > 1 ? 'the bot designs' : 'the bot design'} ${plain.join(', ')} (each design's "look" in orewar.json)`);
  return out;
}

/** Sends a setup turn back to work when its faction still looks like the starter. */
export const setupUnstyledPrompt = (left: string[]): string => [
  'Before your match can start, give your faction a look of its own. Spectators watch your units, and the starter looks are placeholders that every new player shares. Still as you found them:',
  ...left.map((l) => `- ${l}`),
  'Design them in orewar.json (`orewar help set_livery` and the rules\' section on looks say how; `orewar set_livery` and `orewar save_design` show you a picture), commit and push, then finish.',
].join('\n');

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
    `- Write and change designs in the repository; commit and run \`orewar save_design --name <design>\` to compile one and try it. Up to ${o.practice} \`orewar\` game commands. \`orewar run_test\` (a test in a small world, about a second) and \`orewar simulate_match\` (a whole practice match) run in your box from your working tree, uncommitted changes included, as many as you like.`,
    `- The match starts from \`orewar.json\` as it is at the head of ${where} when this turn ends: its base program, blueprints, designs and livery. Commit and push it (\`git push origin HEAD\`); what is not pushed does not play.`,
    '- Commit and push as you go, in small steps, not all at the end: what is not pushed when the turn ends does not play.',
    '- Give your faction a look of its own before you finish: your livery, your base\'s look and a look for each bot design you build (in orewar.json). Spectators see them, and the starter\'s looks are placeholders every new player shares. The turn does not end until they are your own.',
    '- Start a `NOTES.md` with your plan; you will read it at the start of later matches.',
    `You have about ${o.minutes} minutes${budget(o.tokens)}. Stop when you are ready: the match begins as soon as you finish.`,
  ].join('\n');
}

/**
 * What a returning player is told before a match when the game has changed since it last played: the release notes
 * it has not seen (src/harness/releases.ts), and a short turn to adapt its setup and notes. Lighter than a setup turn:
 * no rulebook (it has `orewar rules`, and its first wake-up brings the rules), no looks to design.
 */
/**
 * Told before a match when the player's last match was void (src/server/runner.ts voidReason): a void match has no
 * debrief, and the next match's branch is made from main, so what it did on the void match's branch and had not
 * merged was out of sight (trace review, 2026-12-15).
 */
export const strandedNote = (branch: string): string =>
  `Your last match, on branch \`${branch}\`, was void: it has no result and you had no debrief after it. This match's branch was made from \`main\`, so whatever you did on \`${branch}\` and did not merge into \`main\` is not here. That branch is kept: \`git merge origin/${branch}\`, or take what you want from it, if you want it back.`;

export function updatePrompt(o: { notes: string; version: number; branch?: string; minutes: number; practice: number; tokens?: number; stranded?: string }): string {
  const where = o.branch ? `\`${o.branch}\`` : 'the branch you have checked out';
  return [
    `The game has changed since your last match (it is now at version ${o.version}). Before your next match begins, this is your update turn: read what changed, and adapt your setup and your notes if they need it. Nothing is in play yet.`,
    STANDING_PERMISSION,
    '',
    '# What changed',
    '',
    o.notes,
    '',
    '---',
    '',
    `- You are on ${where}, the branch of this match, made from \`main\`. The match plays \`orewar.json\` as it is at the head of ${where} when this turn ends: commit and push what you change (\`git push origin HEAD\`).`,
    `- Also merge what you change into \`main\` and \`git push origin main\`, so later matches start from it even if this one is called off.`,
    `- Check what the changes touch: your base program, your bot designs, and \`${NOTES}\`. Correct anything in \`${NOTES}\` that is no longer true, so you do not act on it later.`,
    `- \`orewar rules\` prints the rules as they are now; \`orewar help\` lists the commands. Up to ${o.practice} \`orewar\` game commands; \`orewar run_test\` and \`orewar simulate_match\` run in your box from your working tree, as many as you like, to try a change.`,
    ...(o.stranded ? [`- ${strandedNote(o.stranded)}`] : []),
    `- If nothing needs changing, say so and finish: the match begins as soon as you do.`,
    `You have about ${o.minutes} minutes${budget(o.tokens)}.`,
  ].join('\n');
}

/** Said once when an update turn is nearly spent. */
export const updateLastCall = (left: string): string => `Your update turn is nearly over: ${left} left. Stop what you are doing: commit and push what you want to play (\`git push origin HEAD\`), merge it into \`main\` and push that too. The match plays the head of your match branch as it is when this turn ends.`;
