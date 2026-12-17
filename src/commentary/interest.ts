// How worth watching a finished match is, worked out cheaply when it ends, so the admin can tell which matches to
// commentate (Nick, 2026-12-15), and a commentary can be started on its own above a threshold. Two parts:
//
// - Signals read from the replay alone, at no cost: how it ended, how often the lead changed hands, how close it
//   was, how much fighting there was, tricks (flashing, captures, wrecks read), and whether both models played.
// - One call to a cheap model: those signals and what each side's agent said at its wake-ups, a few thousand
//   tokens; it answers a score, and a tagline and short story of the match for its page when it has no commentary
//   (Nick, 2026-12-15: one call for all three; the older spoiler-free "pitch" line is gone).
//
// The model also gets a short form of the arena coming in (Nick, 2026-12-17): what recent matches were decided by,
// each side's latest results and which of its designs changed, so a side's usual trick is not scored or headlined as
// a surprise. Tried on 12 matches against no context and the commentator's whole arena section: the short form
// lowered repeat tricks most and spared first meetings (/mnt/project-files/ore-war/interest-context/).
//
// None of it is ever shown to a commentator (its prompt, its form guide and its tools read none of it), so it cannot
// bias what the commentator finds. A commentary's own tagline and story replace these on the pages.
import type { Replay, WakeLine } from '../replay/format';
import { placesOf } from '../replay/format';
import { matchClock } from '../replay/bot-names';
import { engineWords } from './spectator';
import { designChanges, type ArenaContext } from './scouting';

export interface InterestSide {
  name: string; model: string;
  /** Its base's hit points at the end, as a share of what it started with (0: destroyed). */
  base: number;
  /** Its bots alive at the end, and lost during the match. */
  bots: number; lost: number;
  /** Its wake-ups, and of those the ones its model did not answer (skipped, or no model call made). */
  wakes: number; quiet: number;
  /** Enemy bots it took over by flashing them, and when it first did (null: never). Left out of older scores. */
  tookOver?: number; firstTakeover?: number | null;
}
export interface InterestSignals {
  ticks: number; tickCap: number;
  /** destroyed: a base fell; conceded: a side resigned; cap: it ran to the tick cap; stopped: it was ended early. */
  ending: 'destroyed' | 'conceded' | 'cap' | 'stopped';
  /** Times the lead (base hit points, then bots, together) clearly changed hands. */
  leadChanges: number;
  /** How far apart the first two were at the end, 0 (level) to 1 (one side has everything). */
  margin: number;
  /** Bots that died, all sides together. */
  deaths: number;
  /** Bots flashed (taken over), captured or seized; enemy wrecks the agents read. */
  flashes: number; captures: number; studied: number;
  /** The quietest side's share of wake-ups its model did not answer, 0 to 1. */
  absent: number;
  sides: InterestSide[];
  /** When a side clearly took the lead (the first time, then each change), by tick; when each side's base was first
   *  hit and when it fell (null: never). Left out of scores made before they were kept. */
  leads?: { tick: number; side: number }[];
  baseHit?: (number | null)[]; baseFell?: (number | null)[];
}

/** How often, in ticks, the standings are sampled for lead changes. */
const SAMPLE = 50;
/** A lead must be this clear (on the 0-1 strength scale) before it counts as held. */
const LEAD_MARGIN = 0.08;

/** Each side's strength at a tick: its base (most of it) and its share of the bots on the map. */
function strengths(units: number[][], factions: number, baseStart: number[]): number[] {
  const hp = Array.from({ length: factions }, () => 0), bots = Array.from({ length: factions }, () => 0);
  for (const u of units) {
    if (u[1] === 1) hp[u[2]] = u[5];
    else if (u[1] === 0) bots[u[2]]++;
  }
  const total = bots.reduce((a, b) => a + b, 0);
  return hp.map((h, f) => 0.6 * (baseStart[f] > 0 ? h / baseStart[f] : 0) + 0.4 * (total ? bots[f] / total : 1 / factions));
}

const top2 = (s: number[]): [number, number] => {
  const order = s.map((_, i) => i).sort((a, b) => s[b] - s[a]);
  return [order[0], order[1] ?? order[0]];
};

/** Whether a wake-up got an answer from its model. */
const answered = (w: WakeLine): boolean => !w.skipped && (w.usage?.calls ?? 0) > 0;

/** The signals of a finished match, from its replay. */
export function interestSignals(r: Replay): InterestSignals {
  const F = r.header.factions, n = F.length;
  const first = r.ticks[0], last = r.ticks[r.ticks.length - 1];
  const baseStart = Array.from({ length: n }, () => 0);
  for (const u of first?.units ?? []) if (u[1] === 1) baseStart[u[2]] = u[5];
  let leader = -1, leadChanges = 0, deaths = 0, flashes = 0, captures = 0, conceded = false;
  const lost = Array.from({ length: n }, () => 0), tookOver = Array.from({ length: n }, () => 0);
  const firstTakeover: (number | null)[] = Array.from({ length: n }, () => null);
  const leads: { tick: number; side: number }[] = [];
  const baseHit: (number | null)[] = Array.from({ length: n }, () => null), baseFell: (number | null)[] = Array.from({ length: n }, () => null);
  for (const t of r.ticks) {
    const standing = Array.from({ length: n }, () => false);
    for (const u of t.units) {
      if (u[1] !== 1 || u[2] >= n) continue;
      standing[u[2]] = true;
      if (baseHit[u[2]] === null && u[5] < baseStart[u[2]]) baseHit[u[2]] = t.t;
    }
    for (let f = 0; f < n; f++) if (baseStart[f] > 0 && !standing[f] && baseFell[f] === null) { baseFell[f] = t.t; baseHit[f] ??= t.t; }
    for (const e of t.ev) {
      if (e.type === 'died') { deaths++; if (e.faction !== undefined && e.faction < n) lost[e.faction]++; }
      else if (e.type === 'flashed') {
        flashes++;
        // A bot of another side's, now this one's: a takeover (a side reflashing its own bots is not one).
        const by = e.faction, from = (e as { from?: number }).from;
        if (by !== undefined && by < n && from !== undefined && from !== by) { tookOver[by]++; firstTakeover[by] ??= t.t; }
      }
      else if (e.type === 'captured' || e.type === 'seized') captures++;
      else if (e.type === 'conceded') conceded = true;
    }
    if (t.t % SAMPLE !== 0 || n < 2) continue;
    const s = strengths(t.units, n, baseStart), [a, b] = top2(s);
    if (s[a] - s[b] < LEAD_MARGIN) continue;
    if (leader >= 0 && a !== leader) leadChanges++;
    if (a !== leader) leads.push({ tick: t.t, side: a });
    leader = a;
  }
  const end = last ? strengths(last.units, n, baseStart) : Array.from({ length: n }, () => 0);
  const [a, b] = top2(end);
  const tickCap = r.header.rules.tickCap;
  const fell = !!last && last.units.filter((u) => u[1] === 1).length < n;
  const ending: InterestSignals['ending'] = conceded ? 'conceded' : fell ? 'destroyed' : r.end?.stopped && (r.end.tick < tickCap) ? 'stopped' : 'cap';
  const sides: InterestSide[] = F.map((f, i) => {
    const wakes = r.wakes.filter((w) => w.faction === i);
    const base = last?.units.find((u) => u[1] === 1 && u[2] === i);
    return {
      name: f.name, model: f.model,
      base: base && baseStart[i] > 0 ? Math.round((base[5] / baseStart[i]) * 100) / 100 : 0,
      bots: last ? last.units.filter((u) => u[1] === 0 && u[2] === i).length : 0, lost: lost[i],
      wakes: wakes.length, quiet: wakes.filter((w) => !answered(w)).length,
      tookOver: tookOver[i], firstTakeover: firstTakeover[i],
    };
  });
  // Scripted sides have no model to be quiet.
  const played = sides.filter((s) => s.model !== 'scripted' && s.wakes > 0);
  return {
    ticks: last?.t ?? 0, tickCap, ending, leadChanges,
    margin: n < 2 ? 0 : Math.round(Math.min(1, Math.max(0, end[a] - end[b])) * 100) / 100,
    deaths, flashes, captures, studied: r.wakes.reduce((k, w) => k + (w.studied?.length ?? 0), 0),
    absent: played.length ? Math.max(...played.map((s) => s.quiet / s.wakes)) : 0,
    sides, leads, baseHit, baseFell,
  };
}

/** The signals' own score, 0 to 100: a decisive end, lead changes, a close finish, fighting and tricks, all scaled
 *  down when a side's model was mostly absent (a match one side never played is rarely worth a commentary). */
export function signalScore(s: InterestSignals): number {
  const ending = s.ending === 'destroyed' || s.ending === 'conceded' ? 25 : s.ending === 'cap' ? 5 : 0;
  const lead = Math.min(25, 10 * s.leadChanges);
  const close = 15 * (1 - s.margin);
  const fight = Math.min(20, 0.6 * s.deaths);
  const tricks = Math.min(15, 0.5 * (s.flashes + s.captures) + 2 * s.studied);
  return Math.round(Math.min(100, (ending + lead + close + fight + tricks) * (1 - 0.8 * s.absent)));
}

/** The text of the last thing an agent said at a wake-up (not its reasoning), cut to `max` characters. */
function said(w: WakeLine, max: number): string {
  for (let i = w.transcript.length - 1; i >= 0; i--) {
    const m = w.transcript[i] as { role?: string; content?: unknown };
    if (m?.role !== 'assistant') continue;
    const parts = Array.isArray(m.content) ? m.content : typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : [];
    for (let j = parts.length - 1; j >= 0; j--) {
      const p = parts[j] as { type?: string; text?: string };
      if (p?.type === 'text' && p.text?.trim()) return p.text.trim().replace(/\s+/g, ' ').slice(0, max);
    }
  }
  return '';
}

/** What the model reads, in plain text: the facts, when the big things happened, then each side's words at up to
 *  `perSide` wake-ups, spread over the match. Times are match time (m:ss), never ticks, so the tagline and story it
 *  writes for spectators have no ticks to repeat. About 2-6K tokens. */
export function interestInput(r: Replay, s: InterestSignals, perSide = 30, chars = 260, names?: readonly string[]): string {
  const places = r.end ? placesOf(r.end) : null;
  // What the site calls each side (src/model-name.ts sideNames, from the players' labels), so the tagline and story
  // say "Claude Haiku 5.5" as the pages do and not the faction's own name; the faction's name when none is given.
  const name = (f: number) => names?.[f] || s.sides[f]?.name || `side ${f + 1}`;
  const story = [
    ...(s.leads ?? []).map((l, i) => ({ tick: l.tick, text: `${name(l.side)} ${i === 0 ? 'took' : 'took over'} the lead` })),
    ...(s.baseHit ?? []).flatMap((t, f) => (t === null || t === s.baseFell?.[f] ? [] : [{ tick: t, text: `${name(f)}'s base first took damage` }])),
    ...(s.baseFell ?? []).flatMap((t, f) => (t === null ? [] : [{ tick: t, text: `${name(f)}'s base was destroyed` }])),
    ...s.sides.flatMap((x, f) => (x.firstTakeover == null ? [] : [{ tick: x.firstTakeover, text: `${name(f)} first took over an enemy bot by flashing it` }])),
  ].sort((a, b) => a.tick - b.tick);
  const lines = [
    `Match: ${s.sides.map((x, i) => `${name(i)} (${x.model})`).join(' v ')}, map ${r.header.map.name ?? 'unknown'}.`,
    `It ran ${matchClock(s.ticks)} of at most ${matchClock(s.tickCap)} (match time) and ended: ${s.ending}${places ? `; places ${s.sides.map((_, i) => `${name(i)} ${places[i] + 1}`).join(', ')}` : ''}.`,
    `Lead changes ${s.leadChanges}; final margin ${s.margin} (0 level, 1 total); bots died ${s.deaths}; bots flashed ${s.flashes}; captured or seized ${s.captures}; enemy wrecks read ${s.studied}.`,
    ...s.sides.map((x, i) => `${name(i)}: base ${Math.round(x.base * 100)}% at the end, ${x.bots} bots left, ${x.lost} lost${x.tookOver ? `, ${x.tookOver} enemy ${x.tookOver === 1 ? 'bot' : 'bots'} taken over by flashing` : ''}; ${x.wakes} wake-ups, ${x.quiet} with no answer from its model.`),
  ];
  if (story.length) lines.push('', 'When:', ...story.map((e) => `${matchClock(e.tick)}: ${e.text}`));
  for (let f = 0; f < s.sides.length; f++) {
    const wakes = r.wakes.filter((w) => w.faction === f && said(w, 1));
    const step = Math.max(1, wakes.length / perSide);
    const picked: WakeLine[] = [];
    for (let i = 0; i < wakes.length && picked.length < perSide; i += step) picked.push(wakes[Math.floor(i)]);
    lines.push('', `What ${name(f)}'s agent said at its wake-ups:`, ...(picked.length ? picked.map((w) => `${matchClock(w.tick)}: ${said(w, chars)}`) : ['(nothing)']));
  }
  return lines.join('\n');
}

export const INTEREST_SYSTEM = `You help pick which finished matches of Ore Wars are worth a full commentary, and write a few words on each for the site. In Ore Wars, AI models write the programs of robot armies that mine, fight and signal by radio on a shared map, and are woken every so often to change them. A commentary costs a few dollars, so only the most watchable matches get one.

You get a finished match's facts and what each side's agent said as it played. First judge how much a viewer would enjoy watching it, as a score from 0 to 100: swings and comebacks, clever or surprising play (taking over enemy bots, forging radio, reading wrecks), a decisive or tense ending, both sides really playing. A long stand-off, a one-sided rout from the start, or a side that never played score low.

Then write for people browsing the site, who read it on the match's page when it has no commentary:
- a tagline: at most 8 words, a headline on what decided the match, with no times or numbers, like "Every enemy raider boarded and turned" or "A captured wreck hands over the radio key";
- a story: one paragraph of 50 to 110 words on how the match went and how it was won, in the past tense, from start to end. Lead with what decided it, above all any trick such as taking over enemy bots, forged radio or a captured wreck.
Use only the facts and words given here; never invent an event, a number or a reason that they do not show. Call the sides by their names. Say when things happened in match time ("at 3:12") or in plain words, never in ticks, and never use unit ids. Leave out the bookkeeping: no margins, lead-change counts, or counts of wake-ups.

Answer with JSON only, no other text: {"score": <0-100>, "tagline": "<the headline>", "story": "<the paragraph>"}`;

/** What the prompt adds when the model gets the arena coming in. */
export const INTEREST_ARENA = `

You also get the arena coming in: what recent matches were decided by and what each side has done before. Judge surprise against it. A trick a side has already won with in its recent matches is familiar: it still counts if it was well played, but it is not a surprise, so a match decided only by a side's usual trick scores lower than one with something new. In the tagline and story, lead with what was new in this match; when what decided it is a side's habit, say so in a few words rather than presenting it as a revelation. The tagline must not repeat or rephrase a headline in the arena list, nor open the way they do (not "Flashed enemy bots..." when the list has those): name what was different about this match, such as how the trick was set up, what the loser tried, or where it was decided. Never say anything about earlier matches that the arena section does not show.`;

/** The arena coming in, briefly: the latest films' winners and taglines, and each side's last results and which of
 *  its designs are new or changed since its last match. About 1-2K tokens. Empty when there is nothing to say. */
export function interestArenaText(c: ArenaContext, r: Replay): string {
  const out: string[] = [];
  if (c.digest.length) {
    out.push('## What recent matches were decided by, newest first');
    for (const d of c.digest) out.push(`- ${d.sides.join(' v ')}: ${d.winner ? `${d.winner} won` : 'a draw'}${d.tagline ? `. "${d.tagline}"` : ''}`);
  }
  for (const s of c.scouts) {
    const lines = [`## ${s.faction}`];
    for (const f of s.films) lines.push(`- ${f.result} against ${f.opponents.join(', ') || 'nobody'}${f.tagline ? `: "${f.tagline}"` : ''}`);
    if (!s.films.length) lines.push('- no earlier match with a commentary');
    const f = r.header.factions.findIndex((x) => x.model === s.model);
    if (s.last && f >= 0 && s.last.designs.length) {
      const ch = designChanges(r, f, s.last);
      const by = (k: string) => ch.filter((x) => x.status === k).map((x) => x.name).join(', ') || 'none';
      lines.push(`- its designs against its last match: new ${by('new')}; changed ${by('changed')}; unchanged ${by('unchanged')}`);
    }
    if (lines.length > 1 || out.length) out.push('', ...lines);
  }
  return out.join('\n').trim();
}

/** The system prompt and user message for the model, with the arena when there is one. */
export function interestPrompt(input: string, arena?: string): { system: string; user: string } {
  return arena ? { system: INTEREST_SYSTEM + INTEREST_ARENA, user: `# The arena coming in\n\n${arena}\n\n# This match\n\n${input}` } : { system: INTEREST_SYSTEM, user: input };
}

/** The model's answer: what the match was worth, and a tagline and story on what happened. */
export interface InterestAnswer { score: number; tagline?: string; story?: string }

/** One line of plain text from a model: spaces folded, quotes round it dropped, at most `max` characters. */
const line = (v: unknown, max: number): string => (typeof v === 'string' ? [...v.trim().replace(/\s+/g, ' ').replace(/^["']|["']$/g, '')].slice(0, max).join('') : '');

/** The model's answer, or null when it gave no score. The tagline and story are kept only when they read as
 *  spectator words (no ticks, no unit ids: commentary/spectator.ts), the tagline at most 10 words; either may be
 *  missing without losing the score. `ticks`: the match's length, to catch lengths of time it could not have had. */
export function readInterest(text: string, ticks?: number): InterestAnswer | null {
  const found = /\{[\s\S]*\}/.exec(text);
  if (!found) return null;
  let json: unknown;
  try { json = JSON.parse(found[0]); } catch { return null; }
  const o = json as { score?: unknown; tagline?: unknown; story?: unknown };
  if (typeof o.score !== 'number' || !Number.isFinite(o.score)) return null;
  const answer: InterestAnswer = { score: Math.round(Math.min(100, Math.max(0, o.score))) };
  const plain = (t: string): boolean => !!t && engineWords(t, new Set(), ticks).length === 0;
  const tagline = line(o.tagline, 80).replace(/[.]$/, ''), story = line(o.story, 1200);
  if (plain(tagline) && tagline.split(' ').length <= 10) answer.tagline = tagline; // asked for 8; a little over still reads as a headline
  if (plain(story) && story.split(' ').length >= 20) answer.story = story;
  return answer;
}

/** A match's interest as stored: the final score, the tagline and story, and how it was reached. */
export interface Interest {
  score: number;
  /** A headline and a paragraph on what happened, for a match page that has no commentary of its own. */
  tagline?: string; story?: string;
  signals: InterestSignals; signalScore: number;
  /** The model's own score and name, and what its call cost, when it answered. */
  modelScore?: number; model?: string; usd?: number | null;
}

/** The final score: the signals' and the model's, half each, or the signals' alone when the model gave none. */
export function combine(signals: InterestSignals, answer: InterestAnswer | null, model?: string, usd?: number | null): Interest {
  const own = signalScore(signals);
  if (!answer) return { score: own, signals, signalScore: own };
  return { score: Math.round((own + answer.score) / 2), ...(answer.tagline ? { tagline: answer.tagline } : {}), ...(answer.story ? { story: answer.story } : {}), signals, signalScore: own, modelScore: answer.score, ...(model ? { model } : {}), ...(usd !== undefined ? { usd } : {}) };
}
