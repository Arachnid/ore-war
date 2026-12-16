// arena prep | run | rate | revise | publish | view | verify | commentate | render | script | voice
import { freshMap } from './server/map-pick';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { basename, dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { COMMENTARY_BUDGETS, runCommentary } from './commentary/commentator';
import { RenderError, render } from './commentary/render';
import { validateShots, type ShotsFile } from './commentary/shots';
import { Previewer, type Moment } from './commentary/preview';
import { DEFAULT_CAST, cloudflareTts, voiceCut } from './commentary/voice';
import { writeLines } from './commentary/writers';
import { readForm } from './commentary/form';
import { isEmptyContext, readArenaContext, type ArenaContext } from './commentary/scouting';
import { parseNotes } from './commentary/notes';
import { HARNESS, oneShotRules, type Budgets, type CommentaryBudgets, type Rules } from './config';
import { MODEL_ID, gatewayFromEnv, makeAdapter, type GatewayConfig } from './harness/adapters/gateway';
import type { EndpointConfig, ModelAdapter } from './harness/adapters/types';
import { LlmAgent } from './harness/agent';
import { Library, readPrep, writePrep, type PrepFile } from './harness/library';
import { RepoError, prepFromRepo } from './harness/repo';
import { gitSnapshot, writeRepo } from './harness/repo-git';
import { DEFAULT_BUDGETS, ONE_SHOT_BUDGETS, runMatch, runSeries, scrubber, seriesPoints, type FactionSetup, type MatchResult } from './harness/match';
import { runPrep, runRevision } from './harness/prep';
import { revisionBrief } from './harness/revise';
import { SERIES, describeSeries, exampleEntry, playSeries, prepEntry, qualifies, type SeriesEntry } from './harness/rate';
import { ADMIN_SERIES_PATH, SERIES_LIMITS, parseSeries, seriesListPath, summaryOf, type CreateSeriesResponse } from './server/series';

/** Where `arena publish` finds the Cloudflare Access service token it signs in to a site with. */
export const ACCESS_ID_ENV = 'ORE_WAR_ACCESS_CLIENT_ID', ACCESS_SECRET_ENV = 'ORE_WAR_ACCESS_CLIENT_SECRET';
import { systemPrompt } from './harness/prompt';
import { PRICES, addUsage, describeUsage, noUsage, usd, type Price } from './harness/spend';
import { ScriptedAgent, oneShotPolicy } from './harness/scripted';
import { standingsText } from './replay/format';
import { parseReplay } from './replay/reader';
import { verifyReplay } from './replay/verify';
import { loadMap, spreadSites } from './sim/map';
import { generateMap, parseRandomMapName } from './sim/mapgen';
import type { MapFile } from './sim/types';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
type Log = (line: string) => void;

export interface FactionConfig extends EndpointConfig {
  name: string;
  /** Prep file path, relative to the config. Default: <out>/prep-<name>.json */
  prep?: string;
  /** A git repository holding the faction's setup (orewar.json), relative to the config. Used instead of a prep file. */
  repo?: string;
  /** The commit of `repo` to play: a branch, tag or commit id. Default HEAD. */
  ref?: string;
  /** Extra system-prompt text for this faction alone, in prep and in matches. For comparing prompt variants. */
  instructions?: string;
  /** US dollars per million tokens, for the spend report. Known models have a built-in price. */
  price?: Price;
}
export interface ArenaConfig {
  map: string; seed?: number; series?: boolean; out?: string;
  rules?: Partial<Rules>; budgets?: Partial<Budgets>; prep?: Partial<typeof HARNESS.prep>;
  recordImages?: boolean; factions: FactionConfig[];
  /** False: models get no example designs and write every bot themselves. Default true. */
  examples?: boolean;
  /** True: one-shot play. Each agent is woken once, at tick 0, and the match then runs with no model calls. Prep is told so. */
  oneShot?: boolean;
  /** A map file for simulate_match in prep, relative to the config. Default: a random two-faction map drawn from each practice game's seed, so that prep learns nothing of the match map. */
  practiceMap?: string;
}
/** What `arena commentate` reads: the commentator's model, named as a match config names a faction's. */
export interface CommentatorConfig {
  commentator: EndpointConfig & { price?: Price };
  budgets?: Partial<CommentaryBudgets>;
  /** Extra text for the commentator's prompt. --instructions adds to it. */
  instructions?: string;
  /** Let the commentator see its shots (look_at_shot), and review every one before it finishes. Needs Playwright,
   *  and a model that takes images. --look does the same. */
  look?: boolean;
}

/** What `arena rate` reads: setups to play against each other over a schedule of games, with no model called. */
export interface RateConfig {
  /** Map files, relative to the config. Two or more for a series whose verdicts can count towards ratings. */
  maps: string[];
  /** Seeds per map (default 8); each is played from both sites. */
  seeds?: number;
  /** The first seed (default 1). */
  seed?: number;
  /** Length of every game. Default: the rules' tick cap. */
  ticks?: number;
  rules?: Partial<Rules>; out?: string;
  /** True: a model's own preps also play each other. Such pairs show how much one model's preps differ; they never count towards a rating. */
  sameModel?: boolean;
  /** Each model with its prep files, relative to the config. The prep `"examples"` is the built-in example setup. */
  entries: { model: string; preps: string[] }[];
}

const USAGE = `Usage:
  arena run <config.json> [--out <dir>] [--ticks <n>] [--seed <n>] [--one-shot true|false]
                                                                     play a match, or a series if the config says so;
                                                                     one-shot wakes each agent once, at tick 0
  arena prep <config.json> [faction] [--out <dir>] [--count <n>]      run the prep session for each model (or one);
                                                                     --count n runs n independent sessions each,
                                                                     saved as prep-<name>-1.json … -n.json
  arena rate <series.json> [--out <dir>] [--seeds <n>] [--ticks <n>] [--same-model true|false]
                                                                     play prepared setups against each other over many
                                                                     seeds, both sites and every map, with no model
                                                                     calls; writes series.json and series.md
  arena revise <config.json> <faction> --series <series.json config> --entry <setup id> [--results <file>] [--out <file>]
                                                                     the revision round: the faction's model reads how
                                                                     that setup did in the played series, practises
                                                                     against the setups it met, and saves a new prep file
  arena publish <out/series.json> --to <https://site>               add a played series to a hosted site, where its
                                                                     pairs count towards the model ratings; signs in to
                                                                     the site's Cloudflare Access with the service token
                                                                     in ORE_WAR_ACCESS_CLIENT_ID and _SECRET
  arena repo-init <dir> [--from <prep.json>]                          write a setup (the examples, or a prep file's) into a
                                                                     git repository a faction can play with "repo" in
                                                                     its config, and commit it
  arena verify <replay.gz>                                           re-run a replay and check it matches
  arena view <replay.gz> [--port <n>]                                 open the viewer on a replay
  arena commentate <replay.gz> --config <file> [--out <dir>] [--instructions <text>] [--look] [--arena <arena.json>]
                                                                     have a model study a replay and write its notes
                                                                     and shots files beside it
  arena render <replay.gz> --shots <file> [--notes <file>] --out <file.webm> [--width 1280 --height 720] [--fps 60 [--parts 4]] [--voice <dir>]
  arena script <replay.gz> --notes <file> --shots <file> --config <commentator.json> --out <file> [--cast <cast.json>] [--form <form.json>] [--arena <arena.json>]
  arena voice <shots.json> --out <dir> [--cast <cast.json>]
               [--mp4 [file.mp4]] [--dist <dir>]                      record a cut of a match as a video, with its
                                                                     narration as <file.webm>.vtt beside it`;

class UserError extends Error {}

function loaded(path: string, flags: Record<string, string>) {
  if (!path) throw new UserError(USAGE);
  if (!existsSync(path)) throw new UserError(`no such config file: ${path}`);
  let cfg: ArenaConfig;
  try { cfg = JSON.parse(readFileSync(path, 'utf8')); } catch (e) { throw new UserError(`${path} is not valid JSON: ${(e as Error).message}`); }
  const dir = dirname(resolve(path));
  if (typeof cfg.map !== 'string') throw new UserError('config: "map" must be the path of a map file or a random map\'s name, such as "random-2p-17"');
  const mapPath = resolve(dir, cfg.map);
  const map = readMapRef(dir, cfg.map, 'map');
  if (!Array.isArray(cfg.factions) || cfg.factions.length < 2) throw new UserError('config: a match needs at least two factions');
  const names = new Set<string>();
  for (const f of cfg.factions) {
    if (!f || typeof f.name !== 'string' || !f.name) throw new UserError('config: every faction needs a name');
    if (names.has(f.name)) throw new UserError(`config: two factions are called "${f.name}"`);
    names.add(f.name);
    checkEndpoint(f, `faction "${f.name}"`, true);
  }
  try { loadMap(map, cfg.factions.length); } catch (e) { throw new UserError(`map ${mapPath}: ${(e as Error).message}`); }
  const rules: Partial<Rules> = { ...cfg.rules, ...(flags.ticks ? { tickCap: int(flags.ticks, '--ticks') } : {}) };
  const out = resolve(flags.out ?? (cfg.out ? resolve(dir, cfg.out) : join(dir, 'out')));
  return { cfg, dir, map, rules, out, seed: flags.seed ? int(flags.seed, '--seed') : cfg.seed ?? 1 };
}
const int = (s: string, what: string): number => { const n = Number(s); if (!Number.isInteger(n) || n < 0) throw new UserError(`${what} must be a whole number`); return n; };

/** What is wrong with a model named in a config, said so that the old adapter names explain themselves. */
function checkEndpoint(f: EndpointConfig, who: string, scriptedToo: boolean): void {
  const old = (f.adapter as string) === 'anthropic' || (f.adapter as string) === 'openai';
  if (f.adapter !== 'gateway' && !(scriptedToo && f.adapter === 'scripted')) {
    throw new UserError(`config: ${who}: adapter must be ${scriptedToo ? '"scripted" or ' : ''}"gateway"`
      + (old ? ` ("${f.adapter}" is gone: every model is now called through Cloudflare AI Gateway, by its catalogue name, such as "anthropic/claude-opus-5.5")` : ''));
  }
  if (f.adapter === 'scripted') return;
  if (!f.model || typeof f.model !== 'string') throw new UserError(`config: ${who} needs a model`);
  if (!f.baseUrl && !MODEL_ID.test(f.model)) throw new UserError(`config: ${who}: "${f.model}" is not a model name the gateway takes. Use the name in Cloudflare's catalogue, such as "anthropic/claude-opus-5.5", or "custom-{slug}/{model}" for a custom provider.`);
}
/** The gateway the environment names, if any. Read only when a model needs it: a scripted match must not fail
 *  because a Cloudflare token for something else is half-set in the environment. */
type GatewaySource = () => GatewayConfig | null;
function gatewayOf(): GatewaySource {
  let found: GatewayConfig | null | undefined;
  return () => {
    if (found === undefined) { try { found = gatewayFromEnv(process.env); } catch (e) { throw new UserError((e as Error).message); } }
    return found;
  };
}
/** One model's adapter. Anything secret is read from the environment here and goes nowhere but the adapter and
 *  `secrets`, the list of what must not be written or logged. */
function adapterFor(f: EndpointConfig, who: string, source: GatewaySource, secrets: string[]): ModelAdapter {
  let apiKey: string | undefined, gateway: GatewayConfig | null = null;
  if (f.baseUrl) {
    apiKey = f.apiKeyEnv ? process.env[f.apiKeyEnv] : undefined;
    if (f.apiKeyEnv && !apiKey) throw new UserError(`${who}: environment variable ${f.apiKeyEnv} is not set. It should hold the API key for ${f.model}.`);
    if (apiKey) secrets.push(apiKey);
  } else {
    gateway = source();
    if (!gateway) throw new UserError(`${who}: no AI Gateway is set to call ${f.model} through. Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN (a token with Workers AI Read), and AI_GATEWAY_ID if the gateway is not "default".`);
    if (gateway.token && !secrets.includes(gateway.token)) secrets.push(gateway.token);
  }
  return makeAdapter({ model: f.model!, baseUrl: f.baseUrl, apiKey, effort: f.effort, maxTokensParam: f.maxTokensParam, timeoutMs: f.timeoutMs, metadata: { app: 'ore-war-cli', who } }, gateway);
}
/** The most independent prep sessions `arena prep --count` runs per model. */
const MAX_PREPS = 9;
/** `prep-red.json` -> `prep-red-2.json`. */
const numbered = (path: string, k: number): string => { const ext = extname(path); return `${path.slice(0, path.length - ext.length)}-${k}${ext}`; };
const prepPath = (f: FactionConfig, dir: string, out: string) => (f.prep ? resolve(dir, f.prep) : join(out, `prep-${f.name}.json`));

/** A faction's setup read from a git repository; a repository the game cannot read is the user's error to fix. */
async function repoPrep(dir: string, ref: string | undefined, model: string): Promise<PrepFile> {
  try { return await prepFromRepo(gitSnapshot(dir, ref), model); } catch (e) {
    if (e instanceof RepoError) throw new UserError(e.message);
    throw e;
  }
}

/** `arena repo-init <dir> [--from prep.json]`: a git repository holding the example setup, or a prep file's. */
async function repoInit(args: string[], flags: Record<string, string>, log: Log): Promise<number> {
  if (!args[0]) throw new UserError('usage: arena repo-init <dir> [--from prep.json]');
  const file = flags.from ? readPrep(resolve(flags.from)) : (await Library.withExamples()).toFile('examples');
  mkdirSync(args[0], { recursive: true });
  const commit = writeRepo(args[0], file, flags.from ? `Setup from ${basename(flags.from)}` : 'Example setup');
  log(`wrote ${args[0]} at commit ${commit}`);
  return 0;
}

async function run(args: string[], flags: Record<string, string>, log: Log): Promise<number> {
  const { cfg, dir, map, rules, out, seed } = loaded(args[0], flags);
  const oneShot = flags['one-shot'] !== undefined ? flags['one-shot'] !== 'false' : !!cfg.oneShot;
  const budgets = { ...(oneShot ? ONE_SHOT_BUDGETS : DEFAULT_BUDGETS), ...cfg.budgets };
  const gateway = gatewayOf();
  const secrets: string[] = [];
  const factions: FactionSetup[] = cfg.factions.map((f) => {
    if (f.adapter === 'scripted') return { name: f.name, model: 'scripted', prep: null, examples: true, makeAgent: () => new ScriptedAgent(oneShot ? oneShotPolicy : undefined) };
    const adapter = adapterFor(f, `faction "${f.name}"`, gateway, secrets);
    const p = prepPath(f, dir, out);
    let prep: PrepFile | null = null;
    if (f.repo) { /* read below, once every faction is set up */ }
    else if (existsSync(p)) prep = readPrep(p);
    else log(`${f.name}: no prep file at ${p}; starting ${cfg.examples === false ? 'with an empty library' : 'from the example designs'}. Run "arena prep" first to give it one.`);
    return {
      name: f.name, model: f.model!, prep, vision: !!f.vision, instructions: f.instructions, ...(f.price ? { price: f.price } : {}),
      makeAgent: (system) => new LlmAgent(adapter, { system, model: f.model!, vision: !!f.vision, budgets }),
    };
  });
  for (const [i, f] of cfg.factions.entries()) {
    if (!f.repo || f.adapter === 'scripted') continue;
    factions[i].prep = await repoPrep(resolve(dir, f.repo), f.ref, f.model!);
    log(`${f.name}: playing commit ${factions[i].prep!.commit} of ${f.repo}`);
  }
  mkdirSync(out, { recursive: true });
  const names = factions.map((f) => f.name);
  const save = (k: number, r: MatchResult, sites: number[]) => {
    const path = join(out, `match-${k + 1}.replay.gz`);
    writeFileSync(path, r.replay);
    log(`match ${k + 1}: ${r.ticks} ticks, ${standingsText(r.places, (f) => names[f]).join(', ')}` +
      (r.skipped ? `, ${r.skipped} wake-up(s) skipped` : '') + `  ->  ${path}`);
    r.usage.forEach((u, i) => addUsage(used[i], u));
    // Places count from 1; factions that drew share one. Points are what this match adds to a series.
    const points = seriesPoints(r.places);
    const results = r.ranking.map((f) => ({ name: names[f], place: r.places[f] + 1, points: points[f] }));
    return { replay: path, ticks: r.ticks, sites, ranking: r.ranking.map((f) => names[f]), results, skippedWakeUps: r.skipped, usage: r.usage };
  };
  // What the games cost. A faction that called no model cost nothing; one with no known price is left out of the total.
  const used = factions.map(() => noUsage());
  const priceOf = (i: number) => cfg.factions[i].price ?? PRICES[cfg.factions[i].model ?? ''];
  const costOf = (u: ReturnType<typeof noUsage>, i: number) => (u.calls ? usd(u, priceOf(i)) : 0);
  const spend = () => {
    const rows = factions.map((f, i) => ({ name: f.name, model: f.model, usage: used[i], usd: costOf(used[i], i) }));
    const prep = factions.map((f, i) => ({ name: f.name, usage: f.prep?.usage ?? noUsage(), usd: costOf(f.prep?.usage ?? noUsage(), i) })).filter((p) => p.usage.calls);
    for (const row of rows) if (row.usage.calls) log(`spend: ${row.name} (${row.model}) ${describeUsage(row.usage, row.usd)}`);
    const total = rows.reduce((a, row) => a + (row.usd ?? 0), 0);
    const unpriced = rows.filter((row) => row.usd === null).map((row) => row.name);
    log(`spend: $${total.toFixed(2)} for ${cfg.series ? 'the series' : 'the match'}` + (prep.length ? `, plus $${prep.reduce((a, p) => a + (p.usd ?? 0), 0).toFixed(2)} spent once on prep` : '') + (unpriced.length ? ` (no price known for ${unpriced.join(', ')})` : ''));
    return { factions: rows, usd: total, prep, unpriced };
  };
  const common = { map, seed, factions, rules, budgets, secrets, recordImages: !!cfg.recordImages, examples: cfg.examples, oneShot };
  // A long match against live models is expensive to lose: keep the replay so far on disk.
  const partial = join(out, 'in-progress.replay.gz');
  const progress = (tick: number, snapshot: () => Uint8Array) => {
    if (!tick || tick % 500) return;
    writeFileSync(partial, snapshot());
    log(`  tick ${tick}`);
  };
  if (cfg.series) {
    const matches: ReturnType<typeof save>[] = [];
    const s = await runSeries({ ...common, onProgress: progress, onMatch: (k, r, sites) => matches.push(save(k, r, sites)) });
    const standings = names.map((name, i) => ({ name, points: s.points[i] })).sort((a, b) => b.points - a.points);
    log(`series: ${standings.map((x) => `${x.name} ${x.points}`).join(', ')}  ->  ${join(out, 'summary.json')}`);
    writeFileSync(join(out, 'summary.json'), JSON.stringify({ map: map.name, seed, ...(oneShot ? { oneShot } : {}), matches, standings, spend: spend() }, null, 1));
  } else {
    const sites = spreadSites(map, factions.length);
    const one = save(0, await runMatch({ ...common, sites, onProgress: progress }), sites);
    writeFileSync(join(out, 'summary.json'), JSON.stringify({ map: map.name, seed, ...(oneShot ? { oneShot } : {}), matches: [one], spend: spend() }, null, 1));
  }
  rmSync(partial, { force: true });
  return 0;
}

async function prep(args: string[], flags: Record<string, string>, log: Log): Promise<number> {
  const { cfg, dir, out } = loaded(args[0], flags);
  const P = { ...HARNESS.prep, ...cfg.prep };
  const budgets: Budgets = { toolCallsPerWake: P.toolCalls, outputTokensPerWake: P.outputTokens, maxTokensPerCall: cfg.budgets?.maxTokensPerCall ?? HARNESS.maxTokensPerCall, contextTokens: P.contextTokens };
  const todo = cfg.factions.filter((f) => f.adapter !== 'scripted' && (!args[1] || f.name === args[1]));
  if (!todo.length) throw new UserError(args[1] ? `no model faction called "${args[1]}" in the config` : 'the config has no model factions to prepare (scripted factions need no prep)');
  let practice: MapFile | undefined;
  if (cfg.practiceMap !== undefined) {
    const path = resolve(dir, String(cfg.practiceMap));
    practice = readMapRef(dir, String(cfg.practiceMap), 'practice map');
    try { loadMap(practice, 2); } catch (e) { throw new UserError(`practice map ${path}: ${(e as Error).message}`); }
  }
  mkdirSync(out, { recursive: true });
  // --count n: n independent sessions per model, saved as prep-<name>-1.json … -n.json. One prep is one sample of
  // what a model can do; a rated series (arena rate) takes several.
  const count = flags.count === undefined ? 1 : int(flags.count, '--count');
  if (count < 1 || count > MAX_PREPS) throw new UserError(`--count must be 1..${MAX_PREPS}`);
  let failed = 0;
  const gateway = gatewayOf();
  for (const f of todo) {
    for (let k = 1; k <= count; k++) {
      const who = count > 1 ? `${f.name} (prep ${k} of ${count})` : f.name;
      const secrets: string[] = [];
      // A fresh agent every time: sessions share nothing.
      const agent = new LlmAgent(adapterFor(f, `faction "${f.name}" prep`, gateway, secrets), { system: systemPrompt({ mode: 'prep', budgets, rules: cfg.rules, instructions: f.instructions, examples: cfg.examples, oneShot: !!cfg.oneShot }), model: f.model!, vision: !!f.vision, budgets });
      log(`${who}: prep with ${f.model} (${P.toolCalls} tool calls, ${P.outputTokens} output tokens)…`);
      let file = await runPrep(agent, f.model!, { examples: cfg.examples, practice: { map: practice, rules: cfg.oneShot ? oneShotRules(cfg.rules) : cfg.rules } });
      // An endpoint may echo the token or key in its error, and the transcript holds whatever the model and its tools said.
      if (secrets.length) file = JSON.parse(scrubber(secrets)(JSON.stringify(file))) as typeof file;
      const path = count > 1 ? numbered(prepPath(f, dir, out), k) : prepPath(f, dir, out);
      mkdirSync(dirname(path), { recursive: true });
      writePrep(path, file);
      if (file.skipped) { failed++; log(`${who}: prep did not finish: ${file.skipped}`); }
      log(`${who}: ${file.designs.length} design(s), ${file.tests.length} test(s), ${file.notes.length} characters of notes  ->  ${path}`);
      if (file.usage) log(`${who}: prep used ${describeUsage(file.usage, usd(file.usage, f.price ?? PRICES[f.model ?? '']))}`);
    }
  }
  return failed ? 1 : 0;
}

/** A map named in a config: the path of a map file, or a random map's name ("random-2p-17", "random-4p-9-frost")
 *  when no file of that name is there. Throws a UserError naming `what` if it is neither. */
function readMapRef(dir: string, ref: string, what: string): MapFile {
  const path = resolve(dir, ref);
  if (!existsSync(path)) {
    const random = parseRandomMapName(ref);
    if (random) return generateMap(random);
    throw new UserError(`no such ${what} file: ${path}`);
  }
  try { return JSON.parse(readFileSync(path, 'utf8')) as MapFile; } catch (e) { throw new UserError(`${what} ${path}: ${(e as Error).message}`); }
}

/** Reads a series config (`arena rate`, `arena revise`): its maps, and every setup with the prep file it came from. */
async function loadedSeries(path: string | undefined, flags: Record<string, string>, log: Log) {
  if (!path) throw new UserError(USAGE);
  if (!existsSync(path)) throw new UserError(`no such config file: ${path}`);
  let cfg: RateConfig;
  try { cfg = JSON.parse(readFileSync(path, 'utf8')); } catch (e) { throw new UserError(`${path} is not valid JSON: ${(e as Error).message}`); }
  const dir = dirname(resolve(path));
  if (!Array.isArray(cfg.maps) || !cfg.maps.length || cfg.maps.some((m) => typeof m !== 'string')) throw new UserError('config: "maps" must list at least one map file');
  // "random-2p" in the list: a random map with a seed of its own, new for each series.
  const maps = cfg.maps.map((m) => freshMap(m)).map((m) => {
    const file = resolve(dir, m), map = readMapRef(dir, m, 'map');
    try { loadMap(map, 2); return map; } catch (e) { throw new UserError(`map ${file}: ${(e as Error).message}`); }
  });
  if (new Set(maps.map((m) => m.name)).size !== maps.length) throw new UserError('config: two maps have the same name');
  const whole = (v: unknown, what: string, min: number): number | undefined => {
    if (v === undefined) return undefined;
    if (typeof v !== 'number' || !Number.isInteger(v) || v < min) throw new UserError(`config: ${what} must be a whole number, ${min} or more`);
    return v;
  };
  const seeds = flags.seeds ? int(flags.seeds, '--seeds') : whole(cfg.seeds, '"seeds"', 1) ?? SERIES.seeds;
  if (seeds < 1) throw new UserError('--seeds must be 1 or more');
  const ticks = flags.ticks ? int(flags.ticks, '--ticks') : whole(cfg.ticks, '"ticks"', 1);
  const firstSeed = whole(cfg.seed, '"seed"', 0) ?? 1;
  const sameModel = flags['same-model'] !== undefined ? flags['same-model'] !== 'false' : !!cfg.sameModel;
  if (!Array.isArray(cfg.entries) || !cfg.entries.length) throw new UserError('config: "entries" must list each model with its prep files: [{ "model": "...", "preps": ["prep-a.json"] }]');
  const entries: SeriesEntry[] = [];
  /** For each entry that came from a prep file: the file and the library read from it. */
  const preps = new Map<string, { file: string; lib: Library }>();
  const models = new Set<string>();
  for (const e of cfg.entries) {
    if (!e || typeof e.model !== 'string' || !e.model) throw new UserError('config: every entry needs a model');
    if (models.has(e.model)) throw new UserError(`config: two entries are for the model "${e.model}"; list all its preps in one`);
    models.add(e.model);
    if (!Array.isArray(e.preps) || !e.preps.length || e.preps.some((p) => typeof p !== 'string' || !p)) throw new UserError(`config: entry "${e.model}" needs "preps", a list of prep files`);
    for (const [k, p] of e.preps.entries()) {
      const id = `${e.model}#${k + 1}`;
      if (p === 'examples') { entries.push({ ...exampleEntry(await Library.withExamples(), id), model: e.model }); continue; }
      const file = resolve(dir, p);
      if (!existsSync(file)) throw new UserError(`no such prep file: ${file}`);
      const bytes = readFileSync(file);
      let lib: Library;
      try { lib = await Library.fromFile(JSON.parse(bytes.toString('utf8')) as PrepFile); } catch (err) { throw new UserError(`${file}: ${(err as Error).message}`); }
      if (!lib.baseProgram) log(`${id} (${basename(file)}) has no base program: its base will build nothing`);
      entries.push(prepEntry(lib, { id, model: e.model, prep: basename(file), hash: createHash('sha256').update(bytes).digest('hex') }));
      preps.set(id, { file, lib });
    }
  }
  const out = resolve(flags.out ?? (cfg.out ? resolve(dir, cfg.out) : join(dir, 'out')));
  return { cfg, maps, entries, preps, seeds, ticks, firstSeed, sameModel, out };
}

/** A rated series (src/harness/rate.ts): every pair of setups from different models, over the whole schedule. */
async function rate(args: string[], flags: Record<string, string>, log: Log): Promise<number> {
  const { cfg, maps, entries, seeds, ticks, firstSeed, sameModel, out } = await loadedSeries(args[0], flags, log);
  if (entries.length < 2) throw new UserError('config: a series needs at least two setups');
  const options = { maps, seeds, firstSeed, rules: oneShotRules(cfg.rules), ...(ticks === undefined ? {} : { ticks }), sameModel };
  const pct = (x: number) => `${Math.round(x * 100)}%`;
  let series;
  try {
    series = playSeries(entries, options, {
      onPair: (p, k, of) => log(`pair ${k + 1} of ${of}: ${p.a} v ${p.b}: ${p.wins}-${p.draws}-${p.losses}, win rate ${pct(p.score)} (${pct(p.interval.lo)} to ${pct(p.interval.hi)}), margin ${p.margin.mean} hp: ${p.verdict === 'ahead' ? `${p.a} ahead` : p.verdict === 'behind' ? `${p.b} ahead` : 'not separated'}`),
    });
  } catch (e) { throw new UserError((e as Error).message); }
  if (!series.pairs.length) throw new UserError('nothing to play: every setup is from the same model. Add another model, or set "sameModel": true to compare one model\'s preps.');
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'series.json'), JSON.stringify(series, null, 1));
  writeFileSync(join(out, 'series.md'), describeSeries(series));
  for (const m of series.models) log(`${m.a} v ${m.b}: ${m.wins}-${m.draws}-${m.losses} over ${m.n} games, win rate ${pct(m.score)} (${pct(m.interval.lo)} to ${pct(m.interval.hi)}); prep pairs ${m.series.ahead}-${m.series.even}-${m.series.behind}`);
  if (series.pairs.some((p) => !qualifies(p))) log(`note: too few games or maps for a rating: a pair needs ${SERIES.minGames} games over ${SERIES.minMaps} maps, each from both sites`);
  log(`series: ${series.pairs.length} pair(s), ${series.games} games each  ->  ${join(out, 'series.json')}, ${join(out, 'series.md')}`);
  return 0;
}

/** `prep-red.json` -> `prep-red.r2.json` -> `prep-red.r3.json`: the file a revision of a prep is saved as. */
export function revisedPath(path: string): string {
  const ext = extname(path), stem = path.slice(0, path.length - ext.length);
  const round = /^(.*)\.r(\d+)$/.exec(stem);
  return round ? `${round[1]}.r${Number(round[2]) + 1}${ext}` : `${stem}.r2${ext}`;
}

/** The revision round (src/harness/revise.ts): one model reads how one of its setups did in a played series and
 *  saves a changed one. */
async function revise(args: string[], flags: Record<string, string>, log: Log): Promise<number> {
  if (!args[0] || !args[1] || !flags.series || !flags.entry) throw new UserError('usage: arena revise <config.json> <faction> --series <series-config.json> --entry <setup id> [--results <series.json>] [--out <prep file>]');
  const { cfg, dir } = loaded(args[0], {});
  const f = cfg.factions.find((x) => x.name === args[1]);
  if (!f || f.adapter === 'scripted') throw new UserError(`no model faction called "${args[1]}" in the config`);
  const quiet: Log = () => {};
  const s = await loadedSeries(flags.series, {}, quiet);
  const results = resolve(flags.results ?? join(s.out, 'series.json'));
  if (!existsSync(results)) throw new UserError(`no series results at ${results}. Play the series first: arena rate ${flags.series}`);
  let series;
  try { series = parseSeries(JSON.parse(readFileSync(results, 'utf8'))); } catch (e) { throw new UserError(`${results} is not a series file: ${(e as Error).message}`); }
  const mine = s.preps.get(flags.entry), entry = s.entries.find((e) => e.id === flags.entry);
  if (!mine || !entry) throw new UserError(`--entry must be a setup of the series that came from a prep file. It has: ${[...s.preps.keys()].join(', ') || 'none'}`);
  // The results must be of these very files: a prep changed since the series was played would be shown another setup's games.
  for (const e of series.entries) {
    const now = s.entries.find((x) => x.id === e.id);
    if (!now || now.hash !== e.hash) throw new UserError(`${results} was not played from the prep files the config lists now (setup "${e.id}" ${now ? 'has changed' : 'is not in the config'}). Play the series again first.`);
  }
  if (f.model !== entry.model) log(`note: "${flags.entry}" was prepared by ${entry.model}; it is being revised by ${f.model}`);
  let brief;
  try { brief = revisionBrief({ series, id: flags.entry, entries: new Map(s.entries.map((e) => [e.id, e])), maps: new Map(s.maps.map((m) => [m.name, m])), lib: mine.lib }); }
  catch (e) { throw new UserError((e as Error).message); }
  let practice: MapFile | undefined;
  if (cfg.practiceMap !== undefined) {
    const path = resolve(dir, String(cfg.practiceMap));
    practice = readMapRef(dir, String(cfg.practiceMap), 'practice map');
    try { loadMap(practice, 2); } catch (e) { throw new UserError(`practice map ${path}: ${(e as Error).message}`); }
  }
  const P = { ...HARNESS.prep, ...cfg.prep };
  const budgets: Budgets = { toolCallsPerWake: P.toolCalls, outputTokensPerWake: P.outputTokens, maxTokensPerCall: cfg.budgets?.maxTokensPerCall ?? HARNESS.maxTokensPerCall, contextTokens: P.contextTokens };
  const secrets: string[] = [];
  const agent = new LlmAgent(adapterFor(f, `faction "${f.name}" revision`, gatewayOf(), secrets), { system: systemPrompt({ mode: 'prep', budgets, rules: cfg.rules, instructions: f.instructions, examples: cfg.examples, oneShot: true }), model: f.model!, vision: !!f.vision, budgets });
  log(`${flags.entry}: revision with ${f.model} (${P.toolCalls} tool calls, ${P.outputTokens} output tokens), against ${brief.rivals.length} setup(s) it met…`);
  let file = await runRevision(agent, f.model!, mine.lib.toFile(entry.model), brief.text, { map: practice, rules: oneShotRules(cfg.rules), rivals: brief.rivals });
  // An endpoint may echo the token or key in its error, and the transcript holds whatever the model and its tools said.
  if (secrets.length) file = JSON.parse(scrubber(secrets)(JSON.stringify(file))) as typeof file;
  const path = resolve(flags.out ?? revisedPath(mine.file));
  mkdirSync(dirname(path), { recursive: true });
  writePrep(path, { ...file, model: f.model! });
  if (file.skipped) log(`${flags.entry}: the revision did not finish: ${file.skipped}`);
  log(`${flags.entry}: ${file.designs.length} design(s), base program ${file.baseProgram ?? 'none'}  ->  ${path}`);
  if (file.usage) log(`${flags.entry}: the revision used ${describeUsage(file.usage, usd(file.usage, f.price ?? PRICES[f.model ?? '']))}`);
  log(`To play the next round, list ${basename(path)} in place of ${basename(mine.file)} in a series config, with another "seed".`);
  return file.skipped ? 1 : 0;
}

/** Send a series file to a hosted site (`POST /api/series`), where its rated pairs count towards the model ratings. */
async function publish(args: string[], flags: Record<string, string>, log: Log): Promise<number> {
  const path = args[0];
  if (!path || !flags.to) throw new UserError(USAGE);
  if (!existsSync(path)) throw new UserError(`no such series file: ${path}`);
  let site: URL;
  try { site = new URL(flags.to); } catch { throw new UserError(`--to must be the address of the site, for example https://ore.example: ${flags.to}`); }
  if (site.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(site.hostname)) throw new UserError('--to must be an https address: the owner\'s token goes with the request');
  const text = readFileSync(path, 'utf8');
  if (text.length > SERIES_LIMITS.bytes) throw new UserError(`${path} is larger than the ${SERIES_LIMITS.bytes} bytes a site takes`);
  let series;
  try { series = parseSeries(JSON.parse(text)); } catch (e) { throw new UserError(`${path} is not a series file: ${(e as Error).message}`); }
  const rated = summaryOf(series).pairs.filter((p) => p.rated).length;
  if (!rated) log(`note: no pair of this series counts towards the ratings (a pair needs ${SERIES.minGames} games over ${SERIES.minMaps} maps, each from both sites, between setups of different models)`);
  // The admin addresses are behind Cloudflare Access; a script signs in with a service token. A server on this
  // machine (npm run dev:hosted) has no Access in front of it and needs none.
  const local = ['localhost', '127.0.0.1'].includes(site.hostname);
  const id = process.env[ACCESS_ID_ENV], secret = process.env[ACCESS_SECRET_ENV];
  if (!local && (!id || !secret)) throw new UserError(`${ACCESS_ID_ENV} and ${ACCESS_SECRET_ENV} must hold a Cloudflare Access service token that the site's admin application allows (Zero Trust, Access, Service credentials)`);
  const access: Record<string, string> = id && secret ? { 'cf-access-client-id': id, 'cf-access-client-secret': secret } : {};
  let response: Response;
  try { response = await fetch(new URL(ADMIN_SERIES_PATH, site), { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/json', ...access }, body: JSON.stringify(series) }); }
  catch (e) { throw new UserError(`could not reach ${site.origin}: ${(e as Error).message}`); }
  // Access answers a request it does not let through with a redirect to its sign-in page.
  if (response.status >= 300 && response.status < 400) throw new UserError(`${site.origin}'s Cloudflare Access did not accept the service token in ${ACCESS_ID_ENV} and ${ACCESS_SECRET_ENV} (it sent the request to its sign-in page)`);
  const body = (await response.json().catch(() => ({}))) as Partial<CreateSeriesResponse> & { error?: string };
  const hide = (text: string) => (secret ? text.split(secret).join('[secret]') : text);
  if (response.status !== 201 || !body.id) throw new UserError(`${site.origin} refused the series (${response.status}): ${hide(String(body.error ?? 'no reason given'))}`);
  log(`published: ${series.pairs.length} pair(s), ${body.rated} counting towards the ratings  ->  ${new URL(body.url ?? seriesListPath, site).href}`);
  return 0;
}

async function verify(args: string[], log: Log): Promise<number> {
  if (!args[0] || !existsSync(args[0])) throw new UserError(`no such replay file: ${args[0] ?? ''}`);
  let replay;
  try { replay = parseReplay(new Uint8Array(readFileSync(args[0]))); } catch (e) { throw new UserError(`${args[0]} is not a replay: ${(e as Error).message}`); }
  const r = await verifyReplay(replay);
  if (r.ok) { log(`verified: re-running gave the same state at all ${r.checked} checkpoints over ${replay.end?.tick ?? replay.ticks.length} ticks`); return 0; }
  log(`NOT VERIFIED: ${r.reason ?? `re-running diverges from the replay by tick ${r.firstMismatchTick}`}`);
  return 1;
}

/** Have a model study one replay and write `<name>.notes.json`, `<name>.shots.json` and `<name>.commentary.json`. */
/** --arena: what the arena and the contestants did before the match (src/commentary/scouting.ts). */
function arenaFlag(flags: Record<string, string>): ArenaContext | undefined {
  if (!flags.arena) return undefined;
  if (!existsSync(flags.arena)) throw new UserError(`no such arena file: ${flags.arena}`);
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(flags.arena, 'utf8')); } catch (e) { throw new UserError(`${flags.arena} is not valid JSON: ${(e as Error).message}`); }
  const arena = readArenaContext(raw);
  if (isEmptyContext(arena)) throw new UserError(`${flags.arena}: nothing usable in it (an object with digest and scouts; see src/commentary/scouting.ts)`);
  return arena;
}

async function commentate(args: string[], flags: Record<string, string>, log: Log): Promise<number> {
  const [path] = args;
  if (!path || !flags.config) throw new UserError(USAGE);
  if (!existsSync(path)) throw new UserError(`no such replay file: ${path}`);
  if (!existsSync(flags.config)) throw new UserError(`no such config file: ${flags.config}`);
  let cfg: CommentatorConfig;
  try { cfg = JSON.parse(readFileSync(flags.config, 'utf8')); } catch (e) { throw new UserError(`${flags.config} is not valid JSON: ${(e as Error).message}`); }
  const c = cfg?.commentator;
  if (!c || typeof c !== 'object') throw new UserError('config: "commentator" must name the model: { "adapter": "gateway", "model": "anthropic/claude-opus-5.5" }');
  checkEndpoint(c, 'the commentator', false);
  if (c.vision) throw new UserError('config: commentator: vision must be false: to let the commentator see its shots, set "look": true (or --look)');
  const budgets: Partial<CommentaryBudgets> = {};
  for (const [k, v] of Object.entries(cfg.budgets ?? {})) {
    if (!(k in COMMENTARY_BUDGETS)) throw new UserError(`config: budgets: unknown budget "${k}". Budgets: ${Object.keys(COMMENTARY_BUDGETS).join(', ')}`);
    if (typeof v !== 'number' || !(v > 0)) throw new UserError(`config: budgets: ${k} must be a number above 0`);
    budgets[k as keyof CommentaryBudgets] = v;
  }
  const bytes = new Uint8Array(readFileSync(path));
  try { parseReplay(bytes); } catch (e) { throw new UserError(`${path} is not a replay: ${(e as Error).message}`); }
  const arena = arenaFlag(flags);
  // Anything secret goes to the adapter and to the scrubber. Everything written or logged from here on passes the scrubber.
  const secrets: string[] = [];
  const adapter = adapterFor(c, 'commentator', gatewayOf(), secrets);
  const scrub = scrubber(secrets);
  const say: Log = (line) => log(scrub(line));
  const B = { ...COMMENTARY_BUDGETS, ...budgets }, price = c.price ?? PRICES[c.model!];
  const instructions = [cfg.instructions, flags.instructions].filter((t) => typeof t === 'string' && t.trim()).join('\n\n');
  say(`commentary by ${c.model}: up to ${B.toolCalls} tool calls, ${B.outputTokens} output tokens` + (price ? `, $${B.maxUsd}` : ' (no price is known for this model, so there is no spending limit)') + '…');
  let previewer: Previewer | null = null;
  if (cfg.look || flags.look !== undefined) {
    say('commentary: the commentator can see its shots; building the viewer for it...');
    try { previewer = await Previewer.open(bytes, { dist: flags.dist || undefined }); } catch (e) { throw new UserError(`the commentator's eyes need Playwright and a viewer build: ${(e as Error).message.split('\n')[0]}`); }
  }
  const look = previewer ? (file: ShotsFile, shot: number, moment: Moment) => previewer!.still(file, shot, moment) : undefined;
  const r = await runCommentary({
    replay: bytes, adapter, model: c.model!, price, budgets, instructions, secrets, look, arena,
    onProgress: (p) => say(`  round ${p.round}: ${p.toolCalls} tool calls, ${p.notes} note(s), ${p.shots} shot(s)` + (p.usd === null ? '' : `, $${p.usd.toFixed(2)}`)),
  });
  await previewer?.close();
  const out = resolve(flags.out ?? dirname(path));
  mkdirSync(out, { recursive: true });
  // match-1.replay.gz -> match-1.notes.json, beside it or in --out
  const name = basename(path).replace(/\.gz$/, '').replace(/\.(replay|jsonl|json)$/, '') || 'match';
  const files: Record<string, string> = {};
  for (const kind of ['notes', 'shots'] as const) {
    if (!r[kind]) continue;
    files[kind] = `${name}.${kind}.json`;
    writeFileSync(join(out, files[kind]), JSON.stringify(r[kind], null, 1));
  }
  const { notes, shots, transcript, ...rest } = r;
  const report = join(out, `${name}.commentary.json`);
  writeFileSync(report, JSON.stringify(scrub({ replay: basename(path), ...rest, files, transcript }), null, 1));
  say(`commentary: ${describeUsage(r.usage, r.usd)}`);
  if (r.error) { say(`commentary: ${r.error}  ->  ${report}`); return 1; }
  say(`commentary: ${notes ? `${notes.notes.length} note(s)` : 'no notes'}, ${shots ? `${shots.shots.length} shot(s)` : 'no shots'}` + (r.finished ? '' : `, UNFINISHED (stopped: ${r.stoppedBecause}${r.detail ? `, ${r.detail}` : ''})`)
    + `  ->  ${[...Object.values(files), basename(report)].map((f) => join(out, f)).join(', ')}`);
  return r.finished ? 0 : 1;
}

const MIME: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json' };

/** Serve the built viewer with one replay. Local use only: binds to this machine. `dist`: a build to serve; left out, viewer/dist, built if missing. */
export function serveViewer(replayPath: string, port: number, dist = join(ROOT, 'viewer', 'dist')): Promise<http.Server> {
  if (!existsSync(join(dist, 'index.html'))) execFileSync('npx', ['vite', 'build', 'viewer'], { cwd: ROOT, stdio: 'inherit' });
  const server = http.createServer((req, res) => {
    const url = (req.url ?? '/').split('?')[0];
    if (url === '/replay.gz') { res.writeHead(200, { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' }); res.end(readFileSync(replayPath)); return; }
    const file = resolve(dist, '.' + (url === '/' ? '/index.html' : url));
    if (!file.startsWith(dist + sep) || !existsSync(file) || !statSync(file).isFile()) { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
    res.end(readFileSync(file));
  });
  return new Promise((ok, fail) => { server.once('error', fail); server.listen(port, '127.0.0.1', () => ok(server)); });
}

async function view(args: string[], flags: Record<string, string>, log: Log): Promise<number> {
  if (!args[0] || !existsSync(args[0])) throw new UserError(`no such replay file: ${args[0] ?? ''}`);
  const port = flags.port ? int(flags.port, '--port') : 5173;
  await serveViewer(resolve(args[0]), port);
  log(`viewer: http://127.0.0.1:${port}/   (Ctrl-C to stop)`);
  return new Promise<number>(() => {}); // until interrupted
}

/** Record a cut as a video (src/commentary/render.ts). */
async function renderCut(args: string[], flags: Record<string, string>, log: Log): Promise<number> {
  if (!args[0] || !flags.shots || !flags.out) throw new UserError('usage: arena render <replay.gz> --shots <file> [--notes <file>] --out <file.webm> [--width 1280 --height 720] [--fps 60 [--parts 4]] [--voice <dir>] [--sound false] [--mp4 [file.mp4]] [--dist <dir>]');
  const size = (name: string) => (flags[name] !== undefined ? int(flags[name], `--${name}`) : undefined);
  // --mp4 alone: beside the video, under the same name.
  const mp4 = flags.mp4 === undefined ? undefined : flags.mp4 || flags.out.replace(/\.webm$/i, '') + '.mp4';
  await render({ replay: args[0], shots: flags.shots, notes: flags.notes, out: flags.out, mp4, width: size('width'), height: size('height'), fps: size('fps'), parts: size('parts'), voice: flags.voice || undefined, sound: flags.sound !== 'false', dist: flags.dist }, log);
  return 0;
}

/** The writers' room (src/commentary/writers.ts): a model writes the cast's spoken lines over a finished cut. */
async function script(args: string[], flags: Record<string, string>, log: Log): Promise<number> {
  const [path] = args;
  const usage = 'usage: arena script <replay.gz> --notes <file> --shots <file> --config <commentator.json> --out <file> [--cast <cast.json>] [--form <form.json>] [--arena <arena.json>] [--instructions <text>]';
  if (!path || !flags.notes || !flags.shots || !flags.config || !flags.out) throw new UserError(usage);
  const read = (p: string, what: string) => { if (!existsSync(p)) throw new UserError(`no such ${what} file: ${p}`); return readFileSync(p); };
  const json = (p: string, what: string): unknown => { try { return JSON.parse(read(p, what).toString('utf8')); } catch (e) { if (e instanceof UserError) throw e; throw new UserError(`${p} is not valid JSON: ${(e as Error).message}`); } };
  let replay;
  try { replay = parseReplay(new Uint8Array(read(path, 'replay'))); } catch (e) { if (e instanceof UserError) throw e; throw new UserError(`${path} is not a replay: ${(e as Error).message}`); }
  const notes = parseNotes(read(flags.notes, 'notes').toString('utf8'));
  if (!notes.ok) throw new UserError([`${flags.notes}: these notes cannot be used:`, ...notes.errors.slice(0, 20).map((e) => `  ${e}`)].join('\n'));
  const cast = flags.cast ? json(flags.cast, 'cast') : DEFAULT_CAST;
  const shots = validateShots({ ...(json(flags.shots, 'shots') as object), cast }, { length: replay.ticks.length, factions: replay.header.factions.length });
  if (!shots.ok) throw new UserError([`${flags.shots}: this cut cannot be used:`, ...shots.errors.slice(0, 20).map((e) => `  ${e}`)].join('\n'));
  const cfg = json(flags.config, 'config') as CommentatorConfig, c = cfg?.commentator;
  if (!c || typeof c !== 'object') throw new UserError('config: "commentator" must name the model: { "adapter": "gateway", "model": "anthropic/claude-opus-5.5" }');
  checkEndpoint(c, 'the writers', false);
  const secrets: string[] = [];
  const adapter = adapterFor(c, 'writers', gatewayOf(), secrets), scrub = scrubber(secrets), say: Log = (line) => log(scrub(line));
  const instructions = [cfg.instructions, flags.instructions].filter((x) => typeof x === 'string' && x.trim()).join('\n\n');
  const form = flags.form ? readForm(json(flags.form, 'form')) : undefined;
  if (flags.form && !form!.length) throw new UserError(`${flags.form}: no usable form guide in it (a list of {faction, model, played, won, recent, meetings}; see src/commentary/form.ts)`);
  say(`writers' room: ${c.model} writes the lines for ${shots.file.cast!.map((m) => m.name).join(' and ')}…`);
  const r = await writeLines({ replay, notes: notes.file, shots: shots.file, adapter, model: c.model!, price: c.price, cast: shots.file.cast, instructions, form, arena: arenaFlag(flags) });
  for (const d of r.dropped) say(`  dropped: ${d}`);
  say(`writers' room: ${describeUsage(r.usage, r.usd)}`);
  writeFileSync(`${flags.out}.writers.json`, JSON.stringify(scrub({ model: c.model, usage: r.usage, usd: r.usd, dropped: r.dropped, error: r.error, transcript: r.transcript }), null, 1));
  if (!r.file) { say(`writers' room: ${r.error ?? 'no script'}  ->  ${flags.out}.writers.json`); return 1; }
  writeFileSync(flags.out, JSON.stringify(r.file, null, 1));
  const lines = r.file.shots.reduce((n, s) => n + (s.lines?.length ?? 0), 0), chars = r.file.shots.reduce((n, s) => n + (s.lines ?? []).reduce((m, l) => m + l.text.length, 0), 0);
  say(`writers' room: ${lines} line(s), ${chars} characters  ->  ${flags.out}`);
  return 0;
}

/** Voice a cut's lines (src/commentary/voice.ts): a clip for each line in `--out`, and the voiced shots file there. */
async function voice(args: string[], flags: Record<string, string>, log: Log): Promise<number> {
  const [path] = args;
  if (!path || !flags.out) throw new UserError('usage: arena voice <shots.json> --out <dir> [--cast <cast.json>]');
  if (!existsSync(path)) throw new UserError(`no such shots file: ${path}`);
  let json: Record<string, unknown>;
  try { json = JSON.parse(readFileSync(path, 'utf8')); } catch (e) { throw new UserError(`${path} is not valid JSON: ${(e as Error).message}`); }
  if (flags.cast) {
    if (!existsSync(flags.cast)) throw new UserError(`no such cast file: ${flags.cast}`);
    try { json = { ...json, cast: JSON.parse(readFileSync(flags.cast, 'utf8')) }; } catch (e) { throw new UserError(`${flags.cast} is not valid JSON: ${(e as Error).message}`); }
  } else if (json && typeof json === 'object' && json.cast === undefined) json = { ...json, cast: DEFAULT_CAST };
  const checked = validateShots(json);
  if (!checked.ok) throw new UserError([`${path}: this shots file cannot be voiced:`, ...checked.errors.slice(0, 20).map((e) => `  ${e}`)].join('\n'));
  if (!checked.file.shots.some((s) => s.lines?.length)) throw new UserError(`${path}: no shot has lines to speak`);
  let g: GatewayConfig | null;
  try { g = gatewayFromEnv(process.env); } catch (e) { throw new UserError((e as Error).message); }
  if (!g?.accountId || !g.token) throw new UserError('arena voice speaks through Cloudflare AI Gateway: set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN');
  const r = await voiceCut(checked.file, cloudflareTts(g), flags.out, { onLine: (p) => { if (p.made) log(`voice: shot ${p.shot + 1} line ${p.line + 1}`); } });
  const out = join(flags.out, 'shots.json');
  writeFileSync(out, JSON.stringify(r.file, null, 1));
  // ElevenLabs v3 through the gateway: $0.10 for 1,000 characters (list price, 2026-12-13).
  log(`voice: ${r.made} clip(s) made, ${r.kept} kept, ${r.characters} characters (about $${(r.characters / 10_000).toFixed(2)})  ->  ${out}`);
  return 0;
}

export async function main(argv: string[], log: Log = console.log): Promise<number> {
  const flags: Record<string, string> = {};
  const args: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    // A flag's value is the word after it; a flag with another flag after it (or nothing) has none.
    if (argv[i].startsWith('--')) flags[argv[i].slice(2)] = argv[i + 1] === undefined || argv[i + 1].startsWith('--') ? '' : argv[++i];
    else args.push(argv[i]);
  }
  const [cmd, ...rest] = args;
  try {
    if (cmd === 'run') return await run(rest, flags, log);
    if (cmd === 'prep') return await prep(rest, flags, log);
    if (cmd === 'repo-init') return await repoInit(rest, flags, log);
    if (cmd === 'rate') return await rate(rest, flags, log);
    if (cmd === 'publish') return await publish(rest, flags, log);
    if (cmd === 'revise') return await revise(rest, flags, log);
    if (cmd === 'verify') return await verify(rest, log);
    if (cmd === 'view') return await view(rest, flags, log);
    if (cmd === 'commentate') return await commentate(rest, flags, log);
    if (cmd === 'render') return await renderCut(rest, flags, log);
    if (cmd === 'voice') return await voice(rest, flags, log);
    if (cmd === 'script') return await script(rest, flags, log);
    log(USAGE);
    return 1;
  } catch (e) {
    if (e instanceof UserError || e instanceof RenderError) { log(e.message); return 1; }
    throw e;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2)).then((code) => process.exit(code));
