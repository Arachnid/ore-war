// arena prep | run | view | verify | render
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { RenderError, render } from './commentary/render';
import { HARNESS, type Budgets, type Rules } from './config';
import { AnthropicAdapter } from './harness/adapters/anthropic';
import { OpenAiAdapter } from './harness/adapters/openai';
import type { EndpointConfig, ModelAdapter } from './harness/adapters/types';
import { LlmAgent } from './harness/agent';
import { readPrep, writePrep, type PrepFile } from './harness/library';
import { DEFAULT_BUDGETS, ONE_SHOT_BUDGETS, runMatch, runSeries, seriesPoints, type FactionSetup, type MatchResult } from './harness/match';
import { runPrep } from './harness/prep';
import { systemPrompt } from './harness/prompt';
import { PRICES, addUsage, describeUsage, noUsage, usd, type Price } from './harness/spend';
import { ScriptedAgent, oneShotPolicy } from './harness/scripted';
import { standingsText } from './replay/format';
import { parseReplay } from './replay/reader';
import { verifyReplay } from './replay/verify';
import { loadMap } from './sim/map';
import type { MapFile } from './sim/types';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
type Log = (line: string) => void;

export interface FactionConfig extends EndpointConfig {
  name: string;
  /** Prep file path, relative to the config. Default: <out>/prep-<name>.json */
  prep?: string;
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
  /** A map file for simulate_match in prep, relative to the config. Default: the built-in practice map, so that prep learns nothing of the match map. */
  practiceMap?: string;
}

const USAGE = `Usage:
  arena run <config.json> [--out <dir>] [--ticks <n>] [--seed <n>] [--one-shot true|false]
                                                                     play a match, or a series if the config says so;
                                                                     one-shot wakes each agent once, at tick 0
  arena prep <config.json> [faction] [--out <dir>]                    run the prep session for each model (or one)
  arena verify <replay.gz>                                           re-run a replay and check it matches
  arena view <replay.gz> [--port <n>]                                 open the viewer on a replay
  arena render <replay.gz> --shots <file> [--notes <file>] --out <file.webm> [--width 1280 --height 720]
               [--mp4 [file.mp4]] [--dist <dir>]                      record a cut of a match as a video, with its
                                                                     narration as <file.webm>.vtt beside it`;

class UserError extends Error {}

function loaded(path: string, flags: Record<string, string>) {
  if (!path) throw new UserError(USAGE);
  if (!existsSync(path)) throw new UserError(`no such config file: ${path}`);
  let cfg: ArenaConfig;
  try { cfg = JSON.parse(readFileSync(path, 'utf8')); } catch (e) { throw new UserError(`${path} is not valid JSON: ${(e as Error).message}`); }
  const dir = dirname(resolve(path));
  if (typeof cfg.map !== 'string') throw new UserError('config: "map" must be the path of a map file');
  const mapPath = resolve(dir, cfg.map);
  if (!existsSync(mapPath)) throw new UserError(`no such map file: ${mapPath}`);
  const map: MapFile = JSON.parse(readFileSync(mapPath, 'utf8'));
  if (!Array.isArray(cfg.factions) || cfg.factions.length < 2) throw new UserError('config: a match needs at least two factions');
  const names = new Set<string>();
  for (const f of cfg.factions) {
    if (!f || typeof f.name !== 'string' || !f.name) throw new UserError('config: every faction needs a name');
    if (names.has(f.name)) throw new UserError(`config: two factions are called "${f.name}"`);
    names.add(f.name);
    if (!['scripted', 'openai', 'anthropic'].includes(f.adapter)) throw new UserError(`config: faction "${f.name}": adapter must be "scripted", "openai" or "anthropic"`);
    if (f.adapter !== 'scripted' && !f.model) throw new UserError(`config: faction "${f.name}" needs a model`);
  }
  try { loadMap(map, cfg.factions.length); } catch (e) { throw new UserError(`map ${mapPath}: ${(e as Error).message}`); }
  const rules: Partial<Rules> = { ...cfg.rules, ...(flags.ticks ? { tickCap: int(flags.ticks, '--ticks') } : {}) };
  const out = resolve(flags.out ?? (cfg.out ? resolve(dir, cfg.out) : join(dir, 'out')));
  return { cfg, dir, map, rules, out, seed: flags.seed ? int(flags.seed, '--seed') : cfg.seed ?? 1 };
}
const int = (s: string, what: string): number => { const n = Number(s); if (!Number.isInteger(n) || n < 0) throw new UserError(`${what} must be a whole number`); return n; };

/** The key is read from the environment here and goes nowhere but the adapter and the scrub list. */
function keyOf(f: FactionConfig): string {
  const env = f.apiKeyEnv ?? (f.adapter === 'anthropic' ? 'ANTHROPIC_API_KEY' : 'OPENAI_API_KEY');
  const key = process.env[env];
  if (!key) throw new UserError(`faction "${f.name}": environment variable ${env} is not set. It should hold the API key for ${f.model}.`);
  return key;
}
function adapterFor(f: FactionConfig, key: string): ModelAdapter {
  return f.adapter === 'anthropic'
    ? new AnthropicAdapter({ model: f.model!, apiKey: key, baseUrl: f.baseUrl, effort: f.effort, thinking: f.thinking, refusalFallback: f.refusalFallback, timeoutMs: f.timeoutMs })
    : new OpenAiAdapter({ model: f.model!, apiKey: key, baseUrl: f.baseUrl ?? 'https://api.openai.com/v1', maxTokensParam: f.maxTokensParam, timeoutMs: f.timeoutMs });
}
const prepPath = (f: FactionConfig, dir: string, out: string) => (f.prep ? resolve(dir, f.prep) : join(out, `prep-${f.name}.json`));

async function run(args: string[], flags: Record<string, string>, log: Log): Promise<number> {
  const { cfg, dir, map, rules, out, seed } = loaded(args[0], flags);
  const oneShot = flags['one-shot'] !== undefined ? flags['one-shot'] !== 'false' : !!cfg.oneShot;
  const budgets = { ...(oneShot ? ONE_SHOT_BUDGETS : DEFAULT_BUDGETS), ...cfg.budgets };
  const secrets: string[] = [];
  const factions: FactionSetup[] = cfg.factions.map((f) => {
    if (f.adapter === 'scripted') return { name: f.name, model: 'scripted', prep: null, examples: true, makeAgent: () => new ScriptedAgent(oneShot ? oneShotPolicy : undefined) };
    const key = keyOf(f);
    secrets.push(key);
    const p = prepPath(f, dir, out);
    let prep: PrepFile | null = null;
    if (existsSync(p)) prep = readPrep(p);
    else log(`${f.name}: no prep file at ${p}; starting ${cfg.examples === false ? 'with an empty library' : 'from the example designs'}. Run "arena prep" first to give it one.`);
    return {
      name: f.name, model: f.model!, prep, vision: !!f.vision, instructions: f.instructions,
      makeAgent: (system) => new LlmAgent(adapterFor(f, key), { system, model: f.model!, vision: !!f.vision, budgets }),
    };
  });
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
    const sites = factions.map((_f, i) => i);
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
    if (!existsSync(path)) throw new UserError(`no such practice map file: ${path}`);
    try { practice = JSON.parse(readFileSync(path, 'utf8')) as MapFile; loadMap(practice, 2); } catch (e) { throw new UserError(`practice map ${path}: ${(e as Error).message}`); }
  }
  mkdirSync(out, { recursive: true });
  let failed = 0;
  for (const f of todo) {
    const key = keyOf(f);
    const agent = new LlmAgent(adapterFor(f, key), { system: systemPrompt({ mode: 'prep', budgets, rules: cfg.rules, instructions: f.instructions, examples: cfg.examples, oneShot: !!cfg.oneShot }), model: f.model!, vision: !!f.vision, budgets });
    log(`${f.name}: prep with ${f.model} (${P.toolCalls} tool calls, ${P.outputTokens} output tokens)…`);
    const file = await runPrep(agent, f.model!, { examples: cfg.examples, practice: { map: practice, rules: cfg.rules } });
    if (file.skipped && key) file.skipped = file.skipped.split(key).join('[key]'); // an endpoint may echo the key in its error
    const path = prepPath(f, dir, out);
    mkdirSync(dirname(path), { recursive: true });
    writePrep(path, file);
    if (file.skipped) { failed++; log(`${f.name}: prep did not finish: ${file.skipped}`); }
    log(`${f.name}: ${file.designs.length} design(s), ${file.tests.length} test(s), ${file.notes.length} characters of notes  ->  ${path}`);
    if (file.usage) log(`${f.name}: prep used ${describeUsage(file.usage, usd(file.usage, f.price ?? PRICES[f.model ?? '']))}`);
  }
  return failed ? 1 : 0;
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
  if (!args[0] || !flags.shots || !flags.out) throw new UserError('usage: arena render <replay.gz> --shots <file> [--notes <file>] --out <file.webm> [--width 1280 --height 720] [--mp4 [file.mp4]] [--dist <dir>]');
  const size = (name: string) => (flags[name] !== undefined ? int(flags[name], `--${name}`) : undefined);
  // --mp4 alone: beside the video, under the same name.
  const mp4 = flags.mp4 === undefined ? undefined : flags.mp4 || flags.out.replace(/\.webm$/i, '') + '.mp4';
  await render({ replay: args[0], shots: flags.shots, notes: flags.notes, out: flags.out, mp4, width: size('width'), height: size('height'), dist: flags.dist }, log);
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
    if (cmd === 'verify') return await verify(rest, log);
    if (cmd === 'view') return await view(rest, flags, log);
    if (cmd === 'render') return await renderCut(rest, flags, log);
    log(USAGE);
    return 1;
  } catch (e) {
    if (e instanceof UserError || e instanceof RenderError) { log(e.message); return 1; }
    throw e;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2)).then((code) => process.exit(code));
