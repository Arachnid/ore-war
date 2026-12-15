// How worth watching a finished match is, worked out cheaply when it ends, so the admin can tell which matches to
// commentate (Nick, 2026-12-15), and a commentary can be started on its own above a threshold. Two parts:
//
// - Signals read from the replay alone, at no cost: how it ended, how often the lead changed hands, how close it
//   was, how much fighting there was, tricks (flashing, captures, wrecks read), and whether both models played.
// - A pitch from a cheap model: those signals and what each side's agent said at its wake-ups, a few thousand
//   tokens; it answers a score and one line on why the match is worth a look.
//
// The score and pitch are for choosing matches only. They are never shown to a commentator (its prompt, its form
// guide and its tools read none of them), so they cannot bias what it finds.
import type { Replay, WakeLine } from '../replay/format';
import { placesOf } from '../replay/format';

export interface InterestSide {
  name: string; model: string;
  /** Its base's hit points at the end, as a share of what it started with (0: destroyed). */
  base: number;
  /** Its bots alive at the end, and lost during the match. */
  bots: number; lost: number;
  /** Its wake-ups, and of those the ones its model did not answer (skipped, or no model call made). */
  wakes: number; quiet: number;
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
  const lost = Array.from({ length: n }, () => 0);
  for (const t of r.ticks) {
    for (const e of t.ev) {
      if (e.type === 'died') { deaths++; if (e.faction !== undefined && e.faction < n) lost[e.faction]++; }
      else if (e.type === 'flashed') flashes++;
      else if (e.type === 'captured' || e.type === 'seized') captures++;
      else if (e.type === 'conceded') conceded = true;
    }
    if (t.t % SAMPLE !== 0 || n < 2) continue;
    const s = strengths(t.units, n, baseStart), [a, b] = top2(s);
    if (s[a] - s[b] < LEAD_MARGIN) continue;
    if (leader >= 0 && a !== leader) leadChanges++;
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
    };
  });
  // Scripted sides have no model to be quiet.
  const played = sides.filter((s) => s.model !== 'scripted' && s.wakes > 0);
  return {
    ticks: last?.t ?? 0, tickCap, ending, leadChanges,
    margin: n < 2 ? 0 : Math.round(Math.min(1, Math.max(0, end[a] - end[b])) * 100) / 100,
    deaths, flashes, captures, studied: r.wakes.reduce((k, w) => k + (w.studied?.length ?? 0), 0),
    absent: played.length ? Math.max(...played.map((s) => s.quiet / s.wakes)) : 0,
    sides,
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

/** What the pitch model reads, in plain text: the facts, then each side's words at up to `perSide` wake-ups, spread
 *  over the match. About 2-6K tokens. */
export function pitchInput(r: Replay, s: InterestSignals, perSide = 30, chars = 260): string {
  const places = r.end ? placesOf(r.end) : null;
  const lines = [
    `Match: ${s.sides.map((x) => `${x.name} (${x.model})`).join(' v ')}, map ${r.header.map.name ?? 'unknown'}.`,
    `It ran ${s.ticks} of ${s.tickCap} ticks (10 ticks a second) and ended: ${s.ending}${places ? `; places ${s.sides.map((x, i) => `${x.name} ${places[i] + 1}`).join(', ')}` : ''}.`,
    `Lead changes ${s.leadChanges}; final margin ${s.margin} (0 level, 1 total); bots died ${s.deaths}; bots flashed ${s.flashes}; captured or seized ${s.captures}; enemy wrecks read ${s.studied}.`,
    ...s.sides.map((x) => `${x.name}: base ${Math.round(x.base * 100)}% at the end, ${x.bots} bots left, ${x.lost} lost; ${x.wakes} wake-ups, ${x.quiet} with no answer from its model.`),
  ];
  for (let f = 0; f < s.sides.length; f++) {
    const wakes = r.wakes.filter((w) => w.faction === f && said(w, 1));
    const step = Math.max(1, wakes.length / perSide);
    const picked: WakeLine[] = [];
    for (let i = 0; i < wakes.length && picked.length < perSide; i += step) picked.push(wakes[Math.floor(i)]);
    lines.push('', `What ${s.sides[f].name}'s agent said at its wake-ups:`, ...(picked.length ? picked.map((w) => `t${w.tick}: ${said(w, chars)}`) : ['(nothing)']));
  }
  return lines.join('\n');
}

export const PITCH_SYSTEM = `You help pick which finished matches of Ore Wars are worth a full commentary. In Ore Wars, AI models write the programs of robot armies that mine, fight and signal by radio on a shared map, and are woken every so often to change them. A commentary costs a few dollars, so only the most watchable matches get one.

You get a finished match's facts and what each side's agent said as it played. Judge how much a viewer would enjoy watching it: swings and comebacks, clever or surprising play (taking over enemy bots, forging radio, reading wrecks), a decisive or tense ending, both sides really playing. A long stand-off, a one-sided rout from the start, or a side that never played score low.

Answer with JSON only, no other text: {"score": <0-100>, "pitch": "<one line, at most 90 characters, that makes someone want to watch it, in plain words, without naming the winner>"}`;

/** The model's answer: its score (0-100, whole) and pitch line, or null when it gave neither. */
export function readPitch(text: string): { score: number; pitch: string } | null {
  const found = /\{[\s\S]*\}/.exec(text);
  if (!found) return null;
  let json: unknown;
  try { json = JSON.parse(found[0]); } catch { return null; }
  const o = json as { score?: unknown; pitch?: unknown };
  if (typeof o.score !== 'number' || !Number.isFinite(o.score) || typeof o.pitch !== 'string' || !o.pitch.trim()) return null;
  const pitch = o.pitch.trim().replace(/\s+/g, ' ').replace(/^["']|["']$/g, '');
  return { score: Math.round(Math.min(100, Math.max(0, o.score))), pitch: [...pitch].slice(0, 120).join('') };
}

/** A match's interest as stored: the final score, the pitch, and how it was reached. */
export interface Interest {
  score: number; pitch: string | null;
  signals: InterestSignals; signalScore: number;
  /** The pitch model's own score and name, and what its call cost, when it answered. */
  modelScore?: number; model?: string; usd?: number | null;
}

/** The final score: the signals' and the model's, half each, or the signals' alone when the model gave none. */
export function combine(signals: InterestSignals, answer: { score: number; pitch: string } | null, model?: string, usd?: number | null): Interest {
  const own = signalScore(signals);
  if (!answer) return { score: own, pitch: null, signals, signalScore: own };
  return { score: Math.round((own + answer.score) / 2), pitch: answer.pitch, signals, signalScore: own, modelScore: answer.score, ...(model ? { model } : {}), ...(usd !== undefined ? { usd } : {}) };
}
