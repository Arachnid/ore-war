// "Inside the agents" on a match's page: for each side, its base and the bots its agent designed (as voxel portraits, with their
// parts and how many it built), its wake-ups, model calls and spend, a line in its own words, the commits it pushed
// during the match (each a link to that moment, and to the code at that commit), its code as it finished the match,
// the commits it made in the debrief and its code after them.
// A short version goes in the column beside the viewer. Everything a model wrote goes on the page as text.
import './agents.css';
import { FACTION_COLOURS } from '../../../src/palette';
import { agentWork, commitQuote, partsLine, placeCommits, subject, type AgentDesign, type AgentWork, type PlacedCommit } from '../../../src/replay/agents';
import type { Replay } from '../../../src/replay/format';
import { DEFAULT_LIVERY, type Livery } from '../../../src/look/types';
import { agentsPath, codePagePath, diffPagePath, type AgentRepo, type AgentsPage, type MatchInfo } from '../../../src/server/api';
import { $, cssColour, h } from './dom';
import { durationText, formatUsd, matchClock } from './format';
import { modelLabel } from './names';
import { portrait } from './portrait';

/** Bot portraits shown per side in the full section, and beside the viewer. */
const FLEET = 6, SHORT_FLEET = 4;

/** What one side shows: its agent's work from the replay, its repository's commits placed in the match. */
export interface Side {
  faction: number; name: string; model: string | null; colour: number; livery: Livery;
  work: AgentWork; repo: AgentRepo | null; commits: PlacedCommit[]; usd: number | null; /** wall-clock ms of its model's turns, when recorded */ ms: number | null;
  /** A line in its own words: from the replay, else a commit message, else none. */
  quote: AgentWork['quote'];
}

/** Each side of a match, from its replay, its info and the commits the API lists (none when it could not say). */
export function sidesOf(replay: Replay, m: Pick<MatchInfo, 'factions' | 'spend'>, page: AgentsPage | null): Side[] {
  return replay.header.factions.map((f, i) => {
    const repo = page?.agents.find((a) => a.faction === i) ?? null;
    const style = replay.styles.find((s) => s.faction === i);
    const model = m.factions[i]?.model ?? (f.model && f.model !== 'scripted' ? f.model : null);
    const work = agentWork(replay, i), commits = repo ? placeCommits(replay, i, repo.commits) : [];
    return {
      faction: i, name: f.name, model: model === 'scripted' ? null : model,
      colour: style?.team ?? FACTION_COLOURS[i % FACTION_COLOURS.length], livery: style?.livery ?? DEFAULT_LIVERY,
      work, repo, commits, usd: m.spend?.[i]?.usd ?? null, ms: m.spend?.[i]?.ms ?? null, quote: work.quote ?? commitQuote(commits),
    };
  });
}

/** The commit a side ended the match on: its last one made in the match, else the one it started from. */
export const finalCommit = (s: Side): string | null => [...s.commits].reverse().find((c) => !c.after)?.hash ?? s.repo?.start ?? null;

/** The bots to show: those it built, most first; if it built none, the bot designs it had. */
const fleetOf = (s: Side, n: number): AgentDesign[] => {
  const bots = s.work.designs.filter((d) => d.kind === 'bot');
  const built = bots.filter((d) => d.built > 0);
  return (built.length ? built : bots).slice(0, n);
};

const plural = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** "18 wake-ups (3 early) · 85 model calls · $1.49 · 42 min": the side's effort in one line. */
export function effortLine(s: Side): string {
  if (!s.model) return 'No model: the example programs';
  const w = s.work;
  return [
    `${plural(w.wakes, 'wake-up')}${w.early ? ` (${w.early} early)` : ''}`,
    plural(w.calls, 'model call'),
    s.usd !== null ? formatUsd(s.usd) : '',
    typeof s.ms === 'number' && s.ms > 0 ? durationText(s.ms) : '',
  ].filter(Boolean).join(' · ');
}

function design(s: Side, d: AgentDesign, small: boolean): HTMLElement {
  const parts = partsLine(d.parts), base = d.kind === 'base';
  return h('li', { class: base ? 'base' : 'bot' },
    portrait(d.look, d.parts, s.livery, s.colour, small ? 40 : 72, base ? `Its base, running ${d.name}` : `${d.name}${parts ? `: ${parts}` : ''}`),
    small ? null : h('b', {}, d.name),
    small ? null : h('span', { class: 'built' }, base ? 'its base' : d.built ? `${d.built} built` : 'not built'),
    small ? null : h('small', {}, parts));
}

function commitRow(id: string, s: Side, c: PlacedCommit, goTo: (tick: number) => void): HTMLElement {
  const when = c.tick === null ? h('span', { class: 'when' }, c.after ? 'after' : '–')
    : h('a', { class: 'when', href: `/m/${id}?t=${c.tick}`, 'aria-label': `Show the match at ${matchClock(c.tick)}` }, matchClock(c.tick));
  when.addEventListener('click', (e) => {
    if (c.tick === null || e.metaKey || e.ctrlKey || e.shiftKey) return;
    e.preventDefault(); goTo(c.tick);
  });
  return h('li', {}, when,
    h('span', { class: 'msg' }, subject(c.message) || '(no message)', c.flashed.length ? h('small', {}, ` Built ${c.flashed.join(', ')} from it.`) : null),
    h('a', { class: 'hash', href: diffPagePath(id, s.faction, c.hash), title: 'What this commit changed' }, c.hash.slice(0, 7)));
}

/** A button to the side's code at one commit: "Read its code as it finished the match, at 1a2b3c4". */
const codeButton = (id: string, s: Side, commit: string, when: string): HTMLElement =>
  h('p', { class: 'code' }, h('a', { class: 'button', href: codePagePath(id, s.faction, commit) }, 'Read its code'), ' ', h('span', { class: 'note' }, `${when}, at ${commit.slice(0, 7)}`));

function sideColumn(id: string, s: Side, goTo: (tick: number) => void): HTMLElement {
  const fleet = fleetOf(s, FLEET), inMatch = s.commits.filter((c) => !c.after), after = s.commits.filter((c) => c.after);
  const final = finalCommit(s), debriefed = after.at(-1)?.hash ?? null, q = s.quote;
  return h('article', { class: 'agent', style: `--c:${cssColour(s.colour)}` },
    h('h3', {}, s.model ? modelLabel(s.model) : 'House bot'),
    h('p', { class: 'effort' }, effortLine(s)),
    h('ul', { class: 'fleet' }, design(s, s.work.base, false), ...fleet.map((d) => design(s, d, false))),
    fleet.length ? null : h('p', { class: 'note' }, 'No bot designs.'),
    q && s.model && h('blockquote', {}, h('p', {}, `“${q.text}”`), h('cite', {}, `${q.source}, ${matchClock(q.tick)}`)),
    s.repo && h('h4', {}, inMatch.length ? `${plural(inMatch.length, 'commit')} in the match` : 'No commits in the match'),
    inMatch.length ? h('ol', { class: 'commits' }, ...inMatch.map((c) => commitRow(id, s, c, goTo))) : null,
    final && codeButton(id, s, final, 'as it finished the match'),
    after.length ? h('h4', {}, `${plural(after.length, 'commit')} after the match`) : null,
    after.length ? h('ol', { class: 'commits' }, ...after.map((c) => commitRow(id, s, c, goTo))) : null,
    debriefed && codeButton(id, s, debriefed, 'after the debrief'),
  );
}

/** What a side's agent did, for its row beside the viewer: a few of its bots and a line of its effort. The row
 *  above it already names the model, so this does not. */
export function crewOf(s: Side): HTMLElement {
  const commits = s.commits.filter((c) => !c.after).length;
  return h('div', { class: 'crew' },
    h('ul', { class: 'fleet small' }, design(s, s.work.base, true), ...fleetOf(s, SHORT_FLEET).map((d) => design(s, d, true))),
    h('small', {}, s.model ? [effortLine(s), s.repo ? plural(commits, 'commit') : ''].filter(Boolean).join(' · ') : 'Example programs'));
}

/** One side beside the viewer while its match is live: wake-ups so far, spend, and the latest commit it pushed. */
export interface LiveCrew { model: string | null; colour: number; wakes: number; usd: number | null; commit: string | null }

export function liveCrewLine(s: LiveCrew): string {
  if (!s.model) return 'Example programs';
  return [`${plural(s.wakes, 'wake-up')} so far`, s.usd !== null ? formatUsd(s.usd) : '', s.commit ? `latest commit “${subject(s.commit, 60)}”` : ''].filter(Boolean).join(' · ');
}

/** A live side's line for its row beside the viewer (the full section waits for the replay). */
export function liveCrewOf(s: LiveCrew): HTMLElement {
  return h('div', { class: 'crew' }, h('small', {}, liveCrewLine(s)));
}

/** Fills in the section below, and gives each side's short version for its row beside the viewer, by faction. */
export function drawAgents(id: string, sides: readonly Side[], goTo: (tick: number) => void): HTMLElement[] {
  if (!sides.length) return [];
  $('agents-sides').replaceChildren(...sides.map((s) => sideColumn(id, s, goTo)));
  $('agents').hidden = false;
  const crew: HTMLElement[] = [];
  for (const s of sides) crew[s.faction] = crewOf(s);
  return crew;
}

/** The commits each side pushed, or null if the server cannot say (the section shows the rest). */
export async function getAgents(id: string, doFetch: typeof fetch = fetch): Promise<AgentsPage | null> {
  try {
    const res = await doFetch(agentsPath(id), { headers: { accept: 'application/json' } });
    return res.ok ? ((await res.json()) as AgentsPage) : null;
  } catch { return null; }
}
