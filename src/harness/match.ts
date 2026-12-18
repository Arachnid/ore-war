import { HARNESS, RULES, oneShotRules, type Budgets, type Rules } from '../config';
import { loadMap, spreadSites } from '../sim/map';
import { Match } from '../sim/sim';
import type { Command, MapFile } from '../sim/types';
import { b64encode, type FactionRepo, type ReplayLine, type WakeLine } from '../replay/format';
import { MatchRecorder } from '../replay/record';
import { ReplayWriter } from '../replay/writer';
import { RESUME, type Agent, type WakeRecord } from './agent';
import { Library, type PrepFile } from './library';
import { WakeSchedule } from './wakes';
import { FactionView, observe, type Observation } from './observe';
import { systemPrompt } from './prompt';
import type { CapturedDesign } from './captured';
import { newest, type AgentActivity } from './live';
import { PRICES, addUsage, budgetTokens, noUsage, usd, type Price, type Usage } from './spend';
import { ToolExecutor } from './tools';

export interface FactionSetup {
  name: string; model: string; prep: PrepFile | null; vision?: boolean;
  /** Extra system-prompt text for this faction alone. Recorded in the replay. */
  instructions?: string;
  /** Its repository, when its setup came from one: recorded in the replay's header. */
  repo?: FactionRepo;
  /** simulate_match is offered during the match as well as in prep, within the same runs (HARNESS.simulate.runs) for
   *  the whole match. For agents that could play practice matches in their own box anyway: the dev boxes. */
  simulate?: boolean;
  /** List price of its model, for the match's hidden dollar ceiling. Default: the built-in table by model name. */
  price?: Price;
  /** Overrides the match's `examples` setting for this faction (the scripted baseline always needs them). */
  examples?: boolean;
  /** It takes no direct messages: a team that switched them off. Whoever sends one is told, and it is not delivered. */
  noDms?: boolean;
  /** A team playing from its own machine: what reaches it from another side is marked as strangers' text. */
  strangers?: boolean;
  /** A fresh agent for one match. Agents carry nothing between matches except their prep file. */
  makeAgent: (system: string) => Agent;
}
export interface MatchSetup {
  map: MapFile; seed: number; factions: FactionSetup[];
  /** Starting site of each faction. */
  sites: number[];
  rules?: Partial<Rules>; budgets?: Partial<Budgets>;
  /** Tokens each agent may spend in the match (HARNESS.matchTokens), counted by budgetTokens: uncached prompt tokens
   *  plus output. 0 for no budget. Not in a one-shot match. */
  matchTokens?: number;
  /** Hidden dollar ceiling per side (HARNESS.matchUsd), at its model's list price; 0 for none. Agents are not told of
   *  it. A model with no known price has none. Not in a one-shot match. */
  matchUsd?: number;
  /** Real time (ms) each agent may take over all its wake-ups in the match (HARNESS.matchMs), measured by `clock`; 0 for
   *  none. Spent, it is woken no more, as for the token budget. */
  matchMs?: number;
  /** Strings that must never reach the replay (API keys). */
  secrets?: string[];
  recordImages?: boolean;
  /** False: a faction with no prep file starts with an empty library, and prompts carry no example designs. */
  examples?: boolean;
  /** One-shot: every agent is woken once, at tick 0, and the match then runs to its end with no agent involved.
   *  The budgets default to ONE_SHOT_BUDGETS; a faction's base program has to do the rest. */
  oneShot?: boolean;
  /** Called at every wake-up (in a one-shot match, every wake interval all the same). `snapshot` returns the replay so far, for saving a long match as it goes. */
  onProgress?: (tick: number, snapshot: () => Uint8Array) => void;
  /** Told what each agent woken is doing while the match waits for it: once as it is woken, again whenever its
   *  harness shows something new, and once more (`done`) when its turn is over. For those watching a match live;
   *  nothing of it is in the replay, whose wake-up lines carry the whole of each turn. */
  onActivity?: (activity: AgentActivity) => void;
  /** Told of every replay line as it is written, in file order. For streaming a match as it runs. */
  onLine?: (line: ReplayLine) => void;
  /** Asked at every wake-up after the first. A reason ends the match there, before anyone is woken: the replay
   *  ends at that tick with the reason in its end line, and verifies like any other. */
  shouldStop?: () => string | false | undefined;
  /** Called after every tick. A promise is waited for, which lets a server answer requests during a long match. */
  onTick?: (tick: number) => void | Promise<void>;
  /** After each tick, once every side's view of the match has been brought up to it: the match, and each side's view
   *  by faction. Read what is needed at once; for a team's own viewer (src/replay/team-view.ts). */
  onTracked?: (match: Match, views: readonly FactionView[]) => void;
  /** End the match at tick 0, with `stopped` 'harness-failed', when any faction's first wake-up fails: a match one side
   *  never played is void, and going on would only spend the other side's money. */
  stopOnFailedStart?: boolean;
  /** The wall clock (ms since 1970), to stamp each wake-up line and the end line with when it was written (`at`), so
   *  that a commit an agent made can be placed in the match. Left out (as in tests and the arena), no stamps. */
  clock?: () => number;
  /** Pause for outages: a wake-up lost to what looks like an outage of the model's provider (WakeRecord.outage) is not
   *  counted as failed. The game holds at that tick, and after a wait (`backoffMs`, one per try, the last repeated)
   *  the side is woken again with the same report, until it answers or the game has been held `ms` in all over
   *  the match (all sides together). Then the match ends there, `stopped` 'provider-outage': void, before more is spent on it. Left out, or
   *  `ms` 0: a lost wake-up is counted as failed at once, as before. */
  pause?: OutagePause;
}
export interface OutagePause {
  ms: number; backoffMs: readonly number[];
  /** For tests. Default: setTimeout. */
  sleep?: (ms: number) => Promise<void>;
  /** For tests. Default: Date.now. */
  now?: () => number;
}

export interface MatchResult {
  replay: Uint8Array;
  /** Faction numbers, best first; factions that drew are in faction order. */
  ranking: number[];
  /** Each faction's place, 0 best; factions that drew share a place. See Match.placings. */
  places: number[];
  ticks: number; skipped: number; /** tokens used, per faction */ usage: Usage[];
  /** Per faction: wake-ups it was given, and how many of them failed (the agent or its harness could not be used). */
  wakes: number[]; skippedBy: number[]; /** per faction: its first wake-up failed */ firstFailed: boolean[];
  /** Why the match was stopped early, if `shouldStop` ended it ('provider-outage': see MatchSetup.pause). */
  stopped?: string;
  /** Per faction: how long the game was held for its provider's outages (ms), and how many wake-ups were tried again. */
  pausedMs: number[]; retries: number[];
  /** The faction whose outage outlasted the pause, when that ended the match. */
  outage?: number;
  /** Bases destroyed by other factions' shots (not those that conceded): whose, when, by whom, and the base program
   *  they ran as they fell (null for none). For the debrief, which hands that program to whoever destroyed it. */
  fallen: FallenBase[] }
export interface FallenBase { faction: number; name: string; tick: number; by: number[]; program: CapturedDesign | null }

/**
 * Takes secrets (API keys) out of anything that is about to be written down: every string inside `v` has each
 * secret replaced by "[key]". Used for replay lines and for the commentator's files. A secret shorter than four
 * characters is ignored, as replacing it would shred ordinary text.
 */
export function scrubber(secrets: string[] = []): <T>(v: T) => T {
  const keys = secrets.filter((s) => s.length >= 4);
  return <T>(v: T): T => {
    if (!keys.length || v === undefined) return v;
    let text = JSON.stringify(v);
    for (const s of keys) text = text.split(JSON.stringify(s).slice(1, -1)).join('[key]');
    return JSON.parse(text) as T;
  };
}

export const DEFAULT_BUDGETS: Budgets = {
  toolCallsPerWake: HARNESS.toolCallsPerWake, outputTokensPerWake: HARNESS.outputTokensPerWake,
  maxTokensPerCall: HARNESS.maxTokensPerCall, contextTokens: HARNESS.contextTokens,
};

/** For the one wake-up of a one-shot match. */
export const ONE_SHOT_BUDGETS: Budgets = { ...DEFAULT_BUDGETS, toolCallsPerWake: HARNESS.oneShot.toolCalls, outputTokensPerWake: HARNESS.oneShot.outputTokens };

export async function runMatch(setup: MatchSetup): Promise<MatchResult> {
  const n = setup.factions.length;
  const oneShot = !!setup.oneShot;
  const budgets = { ...(oneShot ? ONE_SHOT_BUDGETS : DEFAULT_BUDGETS), ...setup.budgets };
  const rules = oneShot ? oneShotRules(setup.rules) : setup.rules;
  const names = setup.factions.map((f) => f.name);
  const match = new Match({ map: loadMap(setup.map, n), seed: setup.seed, rules, factions: setup.factions.map((f, i) => ({ name: f.name, site: setup.sites[i] })) });
  const writer = new ReplayWriter(setup.onLine);
  const rec = new MatchRecorder(writer, match);
  const tokenBudget = oneShot ? 0 : setup.matchTokens ?? HARNESS.matchTokens;
  const timeBudget = oneShot ? 0 : setup.matchMs ?? HARNESS.matchMs;
  rec.header(setup.map, setup.seed, setup.factions.map((f, i) => ({ name: f.name, site: setup.sites[i], model: f.model, ...(f.instructions ? { instructions: f.instructions } : {}), ...(f.repo ? { repo: { ...f.repo } } : {}) })), oneShot,
    // Spectators see what each side has left (the viewer's faction cards); the hidden dollar ceiling is not told.
    oneShot ? undefined : { tokens: tokenBudget, ms: timeBudget });

  const scrub = scrubber(setup.secrets);

  // Commands reach the game as the agents call their tools, and the agents run side by side.
  // This is the order they were really applied in, which is the order a re-run must use.
  const applied: Command[] = [];
  const sides = await Promise.all(setup.factions.map(async (f, i) => {
    const examples = f.examples ?? setup.examples ?? true;
    const lib = f.prep ? await Library.fromFile(f.prep) : examples ? await Library.withExamples() : new Library();
    const system = systemPrompt({ mode: 'match', budgets, rules, map: setup.map, faction: i, names, site: setup.sites[i], vision: !!f.vision, instructions: f.instructions, examples, oneShot, ...(f.simulate ? { simulate: true } : {}), ...(f.repo ? { repo: true } : {}) });
    const view = new FactionView(i);
    view.strangers = !!f.strangers;
    return { setup: f, lib, view, tools: new ToolExecutor(lib, { match, faction: i, recorder: rec, applied, oneShot, ...(f.simulate ? { simulate: true } : {}), deaf: (to) => !!setup.factions[to]?.noDms }, { rules }), agent: f.makeAgent(system) };
  }));

  sides.forEach((s, i) => rec.style(i, s.lib.livery, s.lib.baseLook));

  let skipped = 0, started = false, stopped: string | undefined, outage: number | undefined;
  const pause = setup.pause && setup.pause.ms > 0 && !oneShot ? setup.pause : undefined;
  const pauseNow = pause?.now ?? Date.now;
  const sleep = pause?.sleep ?? ((ms: number) => new Promise<void>((ok) => setTimeout(ok, ms)));
  const pausedMs = setup.factions.map(() => 0), retries = setup.factions.map(() => 0);
  const usage = setup.factions.map(() => noUsage());
  const wakes = setup.factions.map(() => 0), skippedBy = setup.factions.map(() => 0), firstFailed = setup.factions.map(() => false);
  // When each faction is next woken: its own rhythm, set at the end of each of its turns (src/harness/wakes.ts).
  const schedules = sides.map((_s, i) => new WakeSchedule(i, match.rules.wakeInterval));
  const usdCeiling = oneShot ? 0 : setup.matchUsd ?? HARNESS.matchUsd;
  const now = () => (setup.clock ?? Date.now)();
  // Real time each side's wake-ups have taken so far.
  const took = setup.factions.map(() => 0);
  const prices = setup.factions.map((f) => f.price ?? PRICES[f.model]);
  const counted = (i: number) => budgetTokens(usage[i]);
  // What each side's last wake-up cost against the budget, shown in its next report.
  const lastWake: ({ tick: number; tokens: number; calls: number; ms: number; compacted?: boolean; context?: number } | undefined)[] = setup.factions.map(() => undefined);
  while (!match.finished()) {
    const tick = match.state.tick;
    // Every wake interval, whoever is watching hears of progress and may stop the match, whoever is woken.
    const beat = tick % match.rules.wakeInterval === 0;
    // Never at tick 0: a replay with no ticks has nothing to verify.
    if (beat) stopped = (tick > 0 && setup.shouldStop?.()) || undefined;
    if (stopped) break;
    // One-shot: nobody is woken after tick 0.
    // An agent whose budget is spent is woken no more: its side plays on by its programs.
    // The dollar ceiling is a hidden backstop for a model whose cache is dear or missing.
    const spent = (i: number) => (tokenBudget > 0 && counted(i) >= tokenBudget) || (timeBudget > 0 && took[i] >= timeBudget) || (usdCeiling > 0 && (usd(usage[i], prices[i]) ?? 0) >= usdCeiling);
    const due = sides.filter((_s, i) => match.state.factions[i].alive && (oneShot ? tick === 0 : schedules[i].due(tick) && !spent(i)));
    if (due.length) {
      applied.length = 0;
      const reports = await Promise.all(due.map(async (side) => {
        const fi = side.view.faction, sched = schedules[fi];
        side.tools.beginWake();
        side.tools.wakePlan = sched.plan;
        const woken = sched.reasons(tick);
        // Each match starts with the base program chosen in prep: installed before the first report, which would
        // otherwise say "program: none" (8 of 10 sides in the matches of 2026-12-14 installed it again, and one wrote
        // in its notes that its base starts with no program).
        if (!started && side.lib.baseProgram) await side.tools.call('set_base_program', { design: side.lib.baseProgram, blueprints: side.lib.blueprints.filter((n) => side.lib.designs.get(n)?.kind === 'bot') }, { unchecked: true });
        const since = now();
        let steps: AgentActivity['steps'] = [], logged = side.tools.log.length, held: string | undefined;
        const tell = (state: AgentActivity['state']) => setup.onActivity?.(scrub({ faction: fi, tick, state, since, at: (setup.clock ?? Date.now)(), commands: side.tools.log.length - logged, budget: budgets.toolCallsPerWake, steps, ...(held ? { paused: held } : {}) }));
        // `resume`: the same turn taken up again after its provider broke it off, with RESUME instead of a report.
        const wakeOnce = async (resume?: { first: Observation; error: string; tokens: number; ms: number }) => {
          const obs = resume ? { ...resume.first, text: RESUME(resume.error),
            ...(resume.first.tokensLeft !== undefined ? { tokensLeft: Math.max(0, resume.first.tokensLeft - resume.tokens) } : {}),
            ...(resume.first.msLeft !== undefined ? { msLeft: Math.max(0, resume.first.msLeft - resume.ms) } : {}) } : observe(match, side.view, side.lib, { image: !!side.setup.vision, oneShot, wake: { plan: sched.plan, woken }, ...(tokenBudget > 0 ? { budget: { used: counted(fi), total: tokenBudget, ...(lastWake[fi] ? { last: lastWake[fi] } : {}) } } : {}),
            ...(timeBudget > 0 ? { clock: { used: took[fi], total: timeBudget, ...(lastWake[fi] ? { last: { tick: lastWake[fi]!.tick, ms: lastWake[fi]!.ms } } : {}) } } : {}),
            program: (id) => side.tools.programLabel(id), studied: (pd) => side.tools.studiedParts.get(pd), ...(side.agent.keepsContext ? { notesOnce: true } : {}) });
          const notesBefore = side.lib.notes;
          let record: WakeRecord;
          tell('working');
          try { record = await side.agent.wake(obs, side.tools, setup.onActivity ? (s) => { steps = newest(s); tell('working'); } : undefined); }
          catch (e) { record = { transcript: [], skipped: `agent failed: ${String((e as Error)?.message ?? e).slice(0, 300)}`, calls: 0, tokens: { input: 0, output: 0 } }; }
          // Notes it wrote itself this wake-up are in its conversation already: the next report need not show them.
          if (side.agent.keepsContext && !record.skipped && side.lib.notes !== notesBefore) side.view.notesShown = { text: side.lib.notes, tick };
          return { obs, record };
        };
        const heldBefore = pausedMs[fi], triesBefore = retries[fi];
        let triedAt = pauseNow(), tryStart = since;
        let { obs, record } = await wakeOnce();
        // An outage: the game holds here and the side is woken again in a while, for as long as its pause lasts.
        for (let k = 0; pause && record.skipped && record.outage; k++) {
          pausedMs[fi] += pauseNow() - triedAt;
          const wait = pause.backoffMs[Math.min(k, pause.backoffMs.length - 1)] ?? 0;
          const why = setup.shouldStop?.();
          if (why || pausedMs.reduce((a, b) => a + b, 0) + wait >= pause.ms) { if (why) stopped ||= why; else if (outage === undefined) outage = fi; break; }
          side.view.undeliver();
          held = record.skipped; steps = []; tell('working');
          const slept = pauseNow();
          await sleep(wait);
          pausedMs[fi] += pauseNow() - slept;
          held = undefined;
          side.tools.beginWake(); logged = side.tools.log.length; retries[fi]++;
          triedAt = pauseNow(); tryStart = now();
          ({ obs, record } = await wakeOnce());
        }
        // Broken off by its provider after it had played: the game holds as for an outage, and the same turn is taken up
        // again where it stopped (not begun again: what it did stands). Past the pause it simply ends there.
        let playedMs = Math.max(0, now() - tryStart);
        triedAt = pauseNow(); // the try that played was not held
        for (let k = 0, error = pause && !record.skipped ? record.broken : undefined; error; k++) {
          pausedMs[fi] += pauseNow() - triedAt;
          const wait = pause!.backoffMs[Math.min(k, pause!.backoffMs.length - 1)] ?? 0;
          const why = setup.shouldStop?.();
          if (why || pausedMs.reduce((a, b) => a + b, 0) + wait >= pause!.ms) { if (why) stopped ||= why; break; }
          held = error; steps = []; tell('working');
          const slept = pauseNow();
          await sleep(wait);
          pausedMs[fi] += pauseNow() - slept;
          held = undefined; retries[fi]++;
          triedAt = pauseNow(); tryStart = now();
          const more = (await wakeOnce({ first: obs, error, tokens: record.usage ? budgetTokens(record.usage) : 0, ms: playedMs })).record;
          // A try lost before its model answered was held, not played: only one that played counts against its time.
          if (!(more.skipped && more.outage)) { playedMs += Math.max(0, now() - tryStart); triedAt = pauseNow(); }
          record = joinWakes(record, more, error);
          error = more.skipped ? (more.outage ? error : undefined) : more.broken;
        }
        tell('done');
        const tries = retries[fi] - triesBefore;
        // Only the tries that played count against its time budget: the game was held for the rest.
        return { side, obs, record, woken, ms: playedMs, ...(tries ? { paused: { ms: Math.round(pausedMs[fi] - heldBefore), tries } } : {}) };
      }));
      started = true;
      for (const { side, obs, record, woken, ms, paused } of reports) {
        const fi = side.view.faction;
        wakes[fi]++;
        schedules[fi].woke(tick, side.tools.wakePlan);
        if (record.skipped) { skipped++; skippedBy[fi]++; firstFailed[fi] ||= wakes[fi] === 1; side.view.undeliver(); side.view.failed.push(tick); } // what it was shown is shown again next time
        else side.view.failed = [];
        if (record.compacted) side.view.notesShown = undefined;
        for (const dm of side.tools.dms) if (!setup.factions[dm.to]?.noDms) sides[dm.to].view.inbox.push({ from: fi, text: dm.text, tick, ...(dm.parting ? { parting: true as const } : {}) });
        const line: WakeLine = {
          k: 'wake', tick, faction: fi,
          observation: { text: obs.text, ...(setup.recordImages && obs.png ? { image: b64encode(obs.png) } : {}) },
          transcript: record.transcript, commands: side.tools.commands, dms: side.tools.dms, notes: side.lib.notes,
          ...(side.tools.studied.length ? { studied: side.tools.studied } : {}),
          ...(record.skipped ? { skipped: record.skipped } : {}),
          ...(record.usage?.calls ? { usage: record.usage } : {}),
          ...(woken.length ? { woken } : {}),
          ...(paused ? { paused } : {}),
          ...(oneShot ? {} : { next: { every: side.tools.wakePlan.every } }),
          ...(setup.clock ? { at: setup.clock() } : {}),
          ms: Math.max(0, ms - (record.downMs ?? 0)),
        };
        addUsage(usage[fi], record.usage);
        took[fi] += line.ms!;
        lastWake[fi] = { tick, tokens: record.usage ? budgetTokens(record.usage) : 0, calls: record.usage?.calls ?? 0, ms, ...(record.compacted ? { compacted: true } : {}), ...(record.context ? { context: record.context } : {}) };
        writer.push(scrub(line));
      }
      if (applied.length) writer.push({ k: 'cmd', tick, commands: [...applied] });
    }
    if (beat || due.length) setup.onProgress?.(tick, () => writer.bytes());
    rec.tick(match.tick());
    for (const side of sides) side.view.track(match);
    setup.onTracked?.(match, sides.map((side) => side.view));
    if (!oneShot) for (const sched of schedules) sched.afterTick(match);
    const wait = setup.onTick?.(match.state.tick);
    if (wait) await wait;
    // After a tick, so that the replay has one to verify.
    if (outage !== undefined) { stopped = 'provider-outage'; break; }
    if (stopped) break; // asked to stop while a side was paused
    if (match.state.tick === 1 && setup.stopOnFailedStart && skippedBy.some((n) => n > 0)) { stopped = 'harness-failed'; break; }
  }
  rec.end(stopped, setup.clock?.());
  const fallen = match.state.factions.flatMap((f, i): FallenBase[] => {
    if (!f.fell?.by.length) return [];
    const d = match.designs[f.fell.designId];
    return [{ faction: i, name: f.name, tick: f.fell.tick, by: [...f.fell.by], program: d ? { name: d.name, kind: d.kind, parts: d.parts, source: d.source } : null }];
  });
  return { replay: writer.bytes(), ranking: match.ranking(), places: match.placings(), ticks: match.state.tick, skipped, usage, wakes, skippedBy, firstFailed, fallen, pausedMs, retries, ...(stopped ? { stopped } : {}), ...(outage !== undefined ? { outage } : {}) };
}

export interface SeriesSetup extends Omit<MatchSetup, 'sites'> { matches?: number; onMatch?: (index: number, result: MatchResult, sites: number[]) => void }
export interface SeriesResult { matches: (MatchResult & { sites: number[] })[]; points: number[] }

/** Site of each faction in match k: a cyclic shift, so over N matches every faction starts once at every site. */
export const rotation = (n: number, k: number): number[] => Array.from({ length: n }, (_x, i) => (i + k) % n);

/** Points for one match: one for each faction placed strictly below. Untied, last place gets 0 and each place above
 *  it one more; factions that draw score the same, so a two-faction draw is 0 each. */
export const seriesPoints = (places: number[]): number[] => places.map((p) => places.filter((q) => q > p).length);

/** N factions, N matches, starting sites rotated. Points per match from seriesPoints. */
export async function runSeries(setup: SeriesSetup): Promise<SeriesResult> {
  const n = setup.factions.length;
  const out: SeriesResult = { matches: [], points: new Array(n).fill(0) };
  const used = spreadSites(setup.map, n);
  for (let k = 0; k < (setup.matches ?? n); k++) {
    const sites = rotation(n, k).map((i) => used[i]);
    const r = await runMatch({ ...setup, sites, seed: setup.seed + k });
    seriesPoints(r.places).forEach((pts, faction) => (out.points[faction] += pts));
    out.matches.push({ ...r, sites });
    setup.onMatch?.(k, r, sites);
  }
  return out;
}
export { RULES };

/** A wake-up broken off by its provider (`error`) and the try that took it up again, as one wake-up. */
export function joinWakes(a: WakeRecord, b: WakeRecord, error: string): WakeRecord {
  const usage = a.usage || b.usage ? addUsage(addUsage(noUsage(), a.usage), b.usage) : undefined;
  return {
    transcript: [...a.transcript, { role: 'system', content: [{ type: 'text', text: `the model's provider failed (${error.slice(0, 200)}); the game was held and the turn taken up again` }] }, ...b.transcript],
    ...(b.skipped && b.outage ? { broken: error } : b.broken ? { broken: b.broken } : {}),
    calls: a.calls + b.calls,
    tokens: { input: a.tokens.input + b.tokens.input, output: a.tokens.output + b.tokens.output },
    ...(usage ? { usage } : {}),
    ...(a.compacted || b.compacted ? { compacted: true } : {}),
    ...(b.context ?? a.context ? { context: b.context ?? a.context } : {}),
    ...((a.downMs ?? 0) + (b.downMs ?? 0) ? { downMs: (a.downMs ?? 0) + (b.downMs ?? 0) } : {}),
  };
}
