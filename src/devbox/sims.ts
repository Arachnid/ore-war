// Practice matches kept in the dev box, and the questions an agent can ask of them: `orewar sim ...`.
//
// A practice match used to answer with one long report (up to ~60,000 characters) and then be gone, so agents played
// it again to look at another slice: 20 of 138 runs in 16 matches were the same run again with no code changed, one
// agent ran seed 7 against rush ten times to grep it differently, and Fable spent its last debrief minutes awk-ing
// tables to learn why its army never found the enemy base. So every `orewar simulate_match` is saved here (the tick
// record with each unit's last action, and the wake-up reports), answers with a short summary, and these commands read
// it. With --match they read the real match in the debrief, from the game, which keeps its fog rules: the same
// commands for both, so agents learn one set (the debrief's match_record, unit_history and match_events were used 2
// to 13 times in 32 debriefs).
//
//   orewar sim list | report [--at T] | events [--type a,b] [--unit N] [--design D] [--from T] [--to T] |
//              unit <id> [--from T] [--to T] | record | map [--at T] [--truth] | find <text>
//   each with [--sim <name>] [--row N] [--json] [--match]
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { stopText, trapText } from '../bot/srcmap';
import { designStats, type Parts } from '../config';
import type { Ev } from '../commentary/analyst';
import { MatchRecord } from '../harness/record';
import { MAP_KEY } from '../harness/observe';
import { resultLine, type SimReport } from '../harness/simulate';
import type { Replay, TickLine } from '../replay/format';
import { actText, OUTCOME } from '../sim/acts';

type Out = (text: string) => void;
/** A game command, for --match: its answer. */
export type GameCall = (name: string, input: Record<string, unknown>) => Promise<{ text: string; isError?: boolean }>;

/** Where practice matches are kept, under the top of the repository; git is told to ignore `.orewar/`. */
export const SIMS = '.orewar/sims';
/** How many are kept: the oldest go first. A 4000-tick match is about a megabyte. */
export const KEEP = 50;
/** Rows of a page of a list, and its characters. */
const ROWS = 40, CHARS = 6000;

/** The setup a practice match played: what to tell runs apart by. */
export interface SimSetup { head?: string; dirty?: boolean; base: string | null; blueprints: string[]; designs: { name: string; kind: string; file?: string; blob?: string }[] }
export interface SavedSim {
  name: string; when: number; secs: number; against: string;
  /** What it was asked to play (seed, site, opponent, ticks...). */
  args: Record<string, unknown>;
  setup: SimSetup;
  result: Omit<SimReport, 'updates' | 'kept'>;
  /** The whole wake-up report at each wake interval, and the map as known then (other sides' units where last seen). */
  reports: { tick: number; text: string; map: string[] }[];
  replay: Replay;
}
/** What `sim list` shows of one, kept beside it so that listing reads no match. */
interface SimMeta { name: string; when: number; against: string; result: string; ticks: number; head?: string; dirty?: boolean }

// Columns of a tick record's unit row.
const ID = 0, KIND = 1, FACTION = 2, X = 3, Y = 4, HP = 5, ORE = 7, PARTS = 13;

/** Text written for the game's tools, said as the box has it: practice cannot call radio_log or read_map. */
export function boxText(text: string): string {
  return text.replace(/See radio_log\./g, '`orewar sim events --type radio` lists what was sent.')
    .replace(/, which radio_log does not show: no unit hears its own/g, ': no unit hears its own')
    .replace(/It is too large to show here: read_map shows it, whole or in part\./g, '`orewar sim map --at <tick>` shows it.');
}

/** Tells git to leave `.orewar/` alone (practice matches, and other state of the box's own), once. */
export function ignoreOrewar(top: string): void {
  let file: string;
  try { file = resolve(top, execFileSync('git', ['rev-parse', '--git-path', 'info/exclude'], { cwd: top, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()); } catch { return; }
  const had = existsSync(file) ? readFileSync(file, 'utf8') : '';
  if (had.split('\n').some((l) => l.trim() === '.orewar/' || l.trim() === '/.orewar/')) return;
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${had && !had.endsWith('\n') ? '\n' : ''}.orewar/\n`);
}

const slug = (s: unknown): string => String(s).replace(/[^\w.-]+/g, '_').slice(0, 40) || 'x';

/** A name for a new practice match: seed, opponent, site, and a number when that is taken. */
function freshName(dir: string, args: Record<string, unknown>, label?: string): string {
  const opp = args.opponent_base !== undefined ? `base-${slug(args.opponent_base)}` : slug(args.opponent ?? 'examples');
  const base = `${args.seed ?? 1}-${opp}-${args.site ?? 0}${label ? `-${slug(label)}` : ''}`;
  for (let n = 1; ; n++) { const name = n === 1 ? base : `${base}-${n}`; if (!existsSync(join(dir, `${name}.jsonl.gz`))) return name; }
}

/** Saves a practice match under `top`, keeping the last KEEP. Answers its name, which ends in `label` if given. */
export function saveSim(top: string, sim: Omit<SavedSim, 'name'>, label?: string): string {
  const dir = join(top, SIMS);
  mkdirSync(dir, { recursive: true });
  ignoreOrewar(top);
  const name = freshName(dir, sim.args, label);
  const { ticks, ...rest } = sim.replay;
  // One line for everything but the ticks, then one per tick: gzip of JSON lines, as replays are kept.
  const lines = [JSON.stringify({ ...sim, name, replay: rest }), ...ticks.map((t) => JSON.stringify(t))];
  writeFileSync(join(dir, `${name}.jsonl.gz`), gzipSync(lines.join('\n'), { level: 1 }));
  const meta: SimMeta = { name, when: sim.when, against: sim.against, result: resultLine(sim.result), ticks: sim.result.ticks, ...(sim.setup.head ? { head: sim.setup.head } : {}), ...(sim.setup.dirty ? { dirty: true } : {}) };
  writeFileSync(join(dir, `${name}.json`), JSON.stringify(meta));
  for (const old of listed(dir).slice(KEEP)) for (const ext of ['.jsonl.gz', '.json']) { try { unlinkSync(join(dir, old.name + ext)); } catch { /* gone */ } }
  return name;
}

/** The saved matches, newest first. */
function listed(dir: string): { name: string; at: number }[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith('.jsonl.gz')).map((f) => ({ name: f.slice(0, -'.jsonl.gz'.length), at: statSync(join(dir, f)).mtimeMs }))
    .sort((a, b) => b.at - a.at || b.name.localeCompare(a.name));
}

/** A saved practice match by name (left out: the newest), or what is wrong. */
export function loadSim(top: string, name?: string): SavedSim | string {
  const dir = join(top, SIMS), all = listed(dir);
  if (!all.length) return 'no practice match is saved here yet: `orewar simulate_match` plays one and saves it';
  const pick = name === undefined ? all[0] : all.find((s) => s.name === name);
  if (!pick) return `no saved practice match "${name}". \`orewar sim list\` lists them; the newest is ${all[0].name}`;
  const [head, ...ticks] = gunzipSync(readFileSync(join(dir, `${pick.name}.jsonl.gz`))).toString('utf8').split('\n');
  const sim = JSON.parse(head) as SavedSim;
  sim.replay.ticks = ticks.map((t) => JSON.parse(t) as TickLine);
  return sim;
}

const plural = (n: number, one: string, many = one + 's'): string => `${n} ${n === 1 ? one : many}`;
const num = (n: number): string => n.toLocaleString('en-GB');

/** Units by id: their side, kind and the design they were built as, from their first row. */
function unitsOf(rp: Replay): Map<number, { faction: number; base: boolean; design: number; first: number }> {
  const out = new Map<number, { faction: number; base: boolean; design: number; first: number }>();
  rp.ticks.forEach((t, i) => { for (const r of t.units) if (!out.has(r[ID])) out.set(r[ID], { faction: r[FACTION], base: r[KIND] === 1, design: r[PARTS], first: i }); });
  return out;
}
const designName = (rp: Replay, id: number): string => rp.designs.find((d) => d.id === id)?.name ?? '?';

/**
 * The short answer of a practice match: the result first, both sides over time, your fleet by design with its shots
 * and why they missed, your programs' trouble by source line and the most steps they used, the biggest events, and
 * how to ask more. About 20 to 40 lines, where the whole report ran to thousands.
 */
export function simSummary(s: SavedSim): string {
  const rp = s.replay, r = s.result, [me, them] = r.factions, n = rp.ticks.length, units = unitsOf(rp);
  const out = [`RESULT: ${resultLine(r)}`];
  // Both sides at a few points.
  if (n) {
    const at = [...new Set([0, Math.round(n / 4), Math.round(n / 2), Math.round((3 * n) / 4), n - 1].map((t) => Math.min(n - 1, t)))];
    const side = (t: number, f: number) => {
      const rows = rp.ticks[t].units, b = rows.find((u) => u[KIND] === 1 && u[FACTION] === f);
      return b ? `${rows.filter((u) => u[KIND] === 0 && u[FACTION] === f).length} bots, ${b[ORE]} ore, base ${b[HP]} hp` : 'base gone';
    };
    out.push(`Over time (you | ${them.name}):`);
    for (const t of at) out.push(`  tick ${String(rp.ticks[t].t).padEnd(5)} ${side(t, 0)} | ${side(t, 1)}`);
  }
  // Your fleet by design: built, lost, kills, shots landed and why the others missed (the last-action record).
  type Row = { built: number; lost: number; kills: number; hit: number; miss: Map<number, number> };
  const fleet = new Map<string, Row>(), row = (k: string) => { let x = fleet.get(k); if (!x) fleet.set(k, (x = { built: 0, lost: 0, kills: 0, hit: 0, miss: new Map() })); return x; };
  const mine = (id: number) => units.get(id)?.faction === 0;
  const nameOf = (id: number) => { const u = units.get(id); return !u ? '?' : u.base ? 'base gun' : designName(rp, u.design); };
  const deaths: { t: number; f: number; x: number; y: number }[] = [];
  for (const t of rp.ticks) {
    for (const e of t.ev) {
      if (e.type === 'built' && e.faction === 0) row(designName(rp, e.designId ?? -1)).built++;
      if (e.type === 'died' && e.id !== undefined) {
        const u = units.get(e.id);
        if (u && !u.base) deaths.push({ t: t.t, f: u.faction, x: e.x ?? 0, y: e.y ?? 0 });
        if (mine(e.id)) row(nameOf(e.id)).lost++;
        else { const by = t.shots.filter((x) => x[1] === e.id && mine(x[0])); if (by.length) row(nameOf(by[by.length - 1][0])).kills++; }
      }
    }
    for (const [id, code] of t.acts ?? []) {
      if (!mine(id) || Math.floor(code / 10) !== 2) continue;
      const x = row(nameOf(id));
      if (code === 20) x.hit++; else x.miss.set(code, (x.miss.get(code) ?? 0) + 1);
    }
  }
  out.push('Your fleet by design:');
  if (!fleet.size) out.push('  none: you built nothing and fired no shot.');
  for (const [d, x] of [...fleet].sort((a, b) => b[1].built - a[1].built)) {
    const missed = [...x.miss.values()].reduce((a, b) => a + b, 0);
    const why = [...x.miss].sort((a, b) => b[1] - a[1]).map(([c, k]) => `${k} ${OUTCOME[c].replace(/^missed: /, '')}`).join(', ');
    out.push(`  ${d}: ${d === 'base gun' ? '' : `built ${x.built}, lost ${x.lost}, `}kills ${x.kills}${x.hit || missed ? `; shots landed ${x.hit}, missed ${missed}${missed ? ` (${why})` : ''}` : ''}`);
  }
  out.push(`Opponent (${them.name}): built ${Object.entries(them.built).map(([k, v]) => `${v} ${k}`).join(', ') || 'nothing'}; lost ${them.lost}; base ${them.baseHp} hp at the end${them.baseDamage ? `, first hit at tick ${them.firstHit}` : ', never hit'}.`);
  // Program trouble, by design and line, and the most steps a run used against what its cpu allows.
  const trouble = Object.entries(me.traps).sort((a, b) => b[1] - a[1]);
  out.push(trouble.length ? `Program trouble (runs cut short, by design and line): ${trouble.slice(0, 5).map(([k, v]) => `${v}x ${k}`).join('; ')}${trouble.length > 5 ? `; and ${trouble.length - 5} more (orewar sim events --type trap)` : ''}.` : 'Program trouble: none; no run trapped or ran out of steps.');
  for (const t of me.stopped) out.push(`  never ran again: ${t}`);
  const budget = (d: string): number | undefined => {
    if (d === 'base') return rp.header.rules.base.steps;
    const parts = rp.designs.find((x) => x.faction === 0 && x.name === d)?.parts;
    return parts ? designStats(parts as Parts).steps : undefined;
  };
  const steps = Object.entries(me.maxSteps).map(([d, k]) => { const of = budget(d); return `${d} ${num(k)}${of ? ` of ${num(of)}${k >= of ? ' (all of it)' : ''}` : ''}`; });
  if (steps.length) out.push(`Most steps one run used, of its budget: ${steps.join('; ')}.`);
  if (me.logs.length) out.push(`Your bots wrote log lines out of radio contact, which no report shows: \`orewar sim events --type log\`.`);
  // The biggest events, in order.
  const big: [number, string][] = [];
  const rec = new MatchRecord(rp, 0, { truth: true });
  try { for (const e of rec.analysis.eventList({ type: 'contact' }).rows.slice(0, 1)) big.push([e.t, 'first contact: your side and theirs first in sight of each other']); } catch { /* no ticks */ }
  for (const [i, f] of r.factions.entries()) {
    if (f.firstHit >= 0) big.push([f.firstHit, `${i ? 'their' : 'your'} base first hit`]);
    if (f.eliminatedAt >= 0) big.push([f.eliminatedAt, `${i ? 'their' : 'your'} base fell`]);
  }
  for (const f of [0, 1]) { const d = deaths.find((x) => x.f === f); if (d) big.push([d.t, `first ${f ? 'enemy bot destroyed' : 'bot of yours lost'}, at (${d.x},${d.y})`]); }
  for (const t of rp.ticks) { const e = t.ev.find((x) => x.type === 'flashed' && x.from !== undefined && x.from !== x.faction); if (e) { big.push([t.t, `first bot flashed: ${e.from === 0 ? 'yours' : 'theirs'}, #${e.id}`]); break; } }
  // Bots lost in a burst: three or more of one side within 30 ticks of each other.
  for (const f of [0, 1]) {
    const ds = deaths.filter((x) => x.f === f);
    for (let i = 0; i < ds.length;) {
      let j = i;
      while (j + 1 < ds.length && ds[j + 1].t - ds[j].t <= 30) j++;
      if (j - i >= 2) big.push([ds[i].t, `${f ? 'they' : 'you'} lost ${j - i + 1} bots in ticks ${ds[i].t}-${ds[j].t}, near (${ds[i].x},${ds[i].y})`]);
      i = j + 1;
    }
  }
  big.sort((a, b) => a[0] - b[0]);
  if (big.length) out.push('Events:', ...big.slice(0, 10).map(([t, e]) => `  tick ${t}: ${e}`), ...(big.length > 10 ? [`  and ${big.length - 10} more`] : []));
  out.push(`Saved as sim ${s.name}. Ask it more, each answer short: \`orewar sim events\` (--type died,trap,log,radio,... --unit <id> --design <name> --from <tick> --to <tick>), \`sim unit <id>\`, \`sim report --at <tick>\`, \`sim map --at <tick>\`, \`sim record\`, \`sim find <text>\`; \`orewar help sim\`. --full prints the whole report.`);
  return out.join('\n');
}

/** One page of rows: a head, rows from `row` (counted from 1), and how to get the next. */
function page(head: string, rows: string[], row = 1, none = 'None.'): string {
  if (!rows.length) return `${head}\n${none}`;
  if (row > rows.length) return `error: --row ${row} is past the end: there are ${plural(rows.length, 'row')}`;
  const shown: string[] = [];
  let used = head.length;
  for (let i = row - 1; i < rows.length && shown.length < ROWS; i++) {
    const r = rows[i].length > 240 ? rows[i].slice(0, 239) + '…' : rows[i];
    if (shown.length && used + r.length + 1 > CHARS) break;
    shown.push(r); used += r.length + 1;
  }
  const end = row - 1 + shown.length;
  return `${head}\n${shown.join('\n')}` + (row === 1 && end === rows.length ? '' : `\n… rows ${row}-${end} of ${rows.length}.${end < rows.length ? ` For more, add --row ${end + 1}.` : ' That is the end.'}`);
}

/** The game's answers, in this command's words: its paging and tick arguments are named as here. */
const cliWords = (text: string): string => text.replace(/call again with from = (\d+)\./g, 'add --row $1.').replace(/\bfrom is past the end/g, '--row is past the end')
  .replace(/\bfrom_tick\b/g, '--from').replace(/\bto_tick\b/g, '--to');

/** One unit's life tick by tick: what it asked for and what came of it, hits it took, its logs and traps, its fate.
 *  Ticks that read the same in a row are one line, and so is a walk (steps taken and steps under way, any way). */
function timeline(rp: Replay, id: number, from: number, to: number): { from: number; to: number; at: [number, number]; until: [number, number]; text: string }[] {
  const units = unitsOf(rp), out: { from: number; to: number; at: [number, number]; until: [number, number]; text: string; steps: number }[] = [];
  const who = (x: number) => { const u = units.get(x); return !u ? `#${x}` : `#${x} (${u.faction ? 'theirs' : 'yours'}, ${u.base ? 'base' : designName(rp, u.design)})`; };
  for (let t = from; t <= to && t < rp.ticks.length; t++) {
    const rec = rp.ticks[t], r = rec.units.find((u) => u[ID] === id);
    const items: string[] = [];
    const traps = rec.traps.filter((x) => x[0] === id), acts = (rec.acts ?? []).filter((x) => x[0] === id);
    const walk = acts.length > 0 && acts.every((x) => x[1] === 10 || x[1] === 15);
    if (!walk) for (const [, code, arg, detail] of acts) if (!(Math.floor(code / 10) === 9 && traps.length)) items.push(actText(code, arg, detail));
    for (const [, why, line, inCall] of traps) {
      const file = rp.designs.find((d) => d.id === r?.[12])?.origin?.path;
      items.push(why === 'budget' ? `ran out of steps${line ? ` ${stopText({ line, inCall: !!inCall }, file)}` : ''}` : trapText(why, line ? { line, inCall: !!inCall } : undefined, file));
    }
    for (const [s, x, dmg] of rec.shots) if (x === id) items.push(`hit by ${who(s)} for ${dmg}${r ? `, ${r[HP]} hp left` : ''}`);
    for (const [u, text] of rec.logs) if (u === id) items.push(`log "${text}"`);
    for (const e of rec.ev) if (e.id === id && e.type !== 'built') items.push(e.type === 'died' ? 'destroyed' : e.type === 'flashed' ? `flashed, now ${e.faction === 0 ? 'yours' : 'theirs'}` : e.type);
    if (!r && !items.length && !walk) continue;
    const steps = walk ? acts.filter((x) => x[1] === 10).length : 0;
    const text = walk && !items.length ? 'walking' : [...(walk ? ['walking'] : []), ...items].join('; ') || 'asked for nothing';
    const pos: [number, number] = r ? [r[X], r[Y]] : out.at(-1)?.until ?? [-1, -1];
    const last = out.at(-1);
    if (last && last.text === text && last.to === t - 1) { last.to = t; last.until = pos; last.steps += steps; } else out.push({ from: t, to: t, at: pos, until: pos, text, steps });
  }
  return out.map(({ steps, ...x }) => (x.text.startsWith('walking') ? { ...x, text: x.text.replace('walking', `walking: ${plural(steps, 'step')} taken`) } : x));
}

/** The map at a tick as it truly was: terrain, deposits, wrecks and every unit. */
function truthMap(rp: Replay, t: number): string[] {
  const map = rp.header.map, g = map.rows.map((row) => [...row]);
  const deps = new Map(map.deposits.map((d) => [`${d.x},${d.y}`, d]));
  const amount = new Map<string, number>();
  for (let i = 0; i <= t; i++) {
    for (const [x, y, a] of rp.ticks[i].deposits) amount.set(`${x},${y}`, a);
    for (const [x, y, hp] of rp.ticks[i].trees ?? []) if (hp <= 0 && g[y]) g[y][x] = '.';
  }
  for (const [k, d] of deps) if ((amount.get(k) ?? d.amount) > 0 && g[d.y]) g[d.y][d.x] = d.kind === 'ore' ? '$' : '%';
  for (const w of rp.ticks[t].wrecks) if (g[w[2]]) g[w[2]][w[1]] = 'x';
  for (const u of rp.ticks[t].units) if (g[u[Y]]) g[u[Y]][u[X]] = u[FACTION] === 0 ? (u[KIND] ? 'B' : 'b') : (u[KIND] ? 'E' : 'e');
  return g.map((row, y) => `${String(y).padStart(3)} ${row.join('')}`);
}

interface Flags { [k: string]: string | true | undefined }
const BOOL = new Set(['json', 'match', 'truth', 'help']);
function parse(argv: string[]): { bare: string[]; f: Flags } | string {
  const bare: string[] = [], f: Flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { bare.push(a); continue; }
    const eq = a.indexOf('='), key = a.slice(2, eq < 0 ? undefined : eq);
    if (BOOL.has(key)) { f[key] = true; continue; }
    const v = eq >= 0 ? a.slice(eq + 1) : argv[++i];
    if (v === undefined) return `--${key} needs a value`;
    f[key] = v;
  }
  return { bare, f };
}
const int = (f: Flags, k: string): number | undefined | string => {
  const v = f[k];
  if (v === undefined) return undefined;
  return typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : `--${k} must be a whole number, 0 or more`;
};

/** What `orewar help sim` says. */
export const SIM_HELP = [
  'orewar sim <query> [--sim <name>] [--match] [--json]',
  '',
  'Questions about a practice match that `orewar simulate_match` saved (the newest unless --sim names another), each answer short. In your debrief, --match asks the same of the match you just played, as your side may see it.',
  '',
  '  list                         the saved practice matches (the last 50 are kept)',
  '  report [--at <tick>]         the wake-up report a woken agent would have read then (default: the last)',
  '  events [--type a,b] [--unit <id>] [--design <name>] [--from <tick>] [--to <tick>]',
  '                               what happened, oldest first. Types: built, died, eliminated, flashed, delivered, scrapped,',
  '                               shot, trap, log, radio, contact (and in --match: studied, command, wake). Without --type,',
  '                               all but log, shot and radio',
  '  unit <id> [--from <tick>] [--to <tick>]',
  '                               one unit\'s life: path, battery, damage given and taken, and tick by tick what it asked',
  '                               for and what came of it (practice only), its hits, logs and traps with their lines',
  '  record                       the match in figures: each side over time, your fleet, who shot whom, radio, traps',
  '  map [--at <tick>] [--truth]  the map as your side knew it then; --truth: as it was (practice only)',
  '  find <text>                  every event and log line that says it',
  '',
  'A long answer comes a page at a time: --row <n> for the next. --json prints the data whole, for a script.',
].join('\n');

/** `orewar sim ...`. `game`: the game's commands, for --match. Exit 0 answered, 1 refused, 2 bad arguments. */
export async function simCommand(argv: string[], top: string, out: Out, game?: GameCall): Promise<number> {
  const p = parse(argv);
  if (typeof p === 'string') { out(`${p}\n\n${SIM_HELP}`); return 2; }
  const { bare: [what, ...bare], f } = p;
  if (!what || f.help || what === 'help') { out(SIM_HELP); return 0; }
  const nums: Record<string, number | undefined> = {};
  for (const k of ['at', 'from', 'to', 'row']) { const v = int(f, k); if (typeof v === 'string') { out(v); return 2; } nums[k] = v; }
  const row = nums.row ?? 1;
  const json = !!f.json;
  const say = (text: string): number => {
    const bad = text.startsWith('error: ');
    out(json ? JSON.stringify({ text: bad ? text.slice(7) : text, ...(bad ? { error: true } : {}) }) : bad ? text.slice(7) : text);
    return bad ? 1 : 0;
  };
  const unitArg = (): number | string => { const v = bare[0] ?? f.unit; return typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : 'name the unit: orewar sim unit <id> (ids are the numbers in reports and events)'; };
  const types = typeof f.type === 'string' ? f.type.split(',').map((t) => t.trim()).filter(Boolean) : undefined;

  if (f.match) {
    if (!game) { out('--match needs the game, which cannot be reached'); return 2; }
    const ask = async (name: string, input: Record<string, unknown>): Promise<{ text: string; isError?: boolean } | null> => {
      const r = await game(name, input);
      // Outside a debrief the game has no such command.
      if (r.isError && /unknown tool|only available in a debrief|no command/.test(r.text)) { out('--match reads the match you played, in your debrief once it is over: there is none to read now. Without --match these read your practice matches.'); return null; }
      return r;
    };
    const tickArgs = { ...(nums.from !== undefined ? { from_tick: nums.from } : {}), ...(nums.to !== undefined ? { to_tick: nums.to } : {}) };
    let r: { text: string; isError?: boolean } | null;
    if (what === 'record') r = await ask('match_record', {});
    else if (what === 'unit') { const u = unitArg(); if (typeof u === 'string') { out(u); return 2; } r = await ask('unit_history', { unit: u, ...tickArgs }); }
    else if (what === 'events' || what === 'find') {
      if (f.design !== undefined) { out('--design reads practice matches only: in the real match other sides\' designs are known only from wrecks you studied. Use --unit.'); return 2; }
      if (what === 'find' && !bare.length) { out('say what to find: orewar sim find <text> --match'); return 2; }
      r = await ask('match_events', { ...tickArgs, ...(types ? { type: types } : {}), ...(typeof f.unit === 'string' ? { unit: Number(f.unit) } : {}), ...(what === 'find' ? { text: bare.join(' ') } : {}), ...(row > 1 ? { from: row } : {}) });
    } else if (what === 'report' || what === 'map') {
      if (f.truth) { out('--truth is not for the real match: you see it as your side saw it. --truth reads practice matches only.'); return 1; }
      r = await ask('match_report', nums.at !== undefined ? { at: nums.at } : {});
      if (r && !r.isError && what === 'map') {
        const head = /^Your wake-up report at tick (\d+)/.exec(r.text), part = r.text.split('\n\n').find((x) => x.startsWith('Map:'));
        r = { text: part ? `The map as your report at tick ${head?.[1] ?? '?'} showed it:\n${part}` : `Your report at tick ${head?.[1] ?? '?'} showed no map${/too large to show/.test(r.text) ? ' (it was too large to show)' : ''}, and the record keeps no other.` };
      }
    } else if (what === 'list') { out('--match reads the one match you played; `orewar sim list` lists practice matches.'); return 2; }
    else { out(`no query "${what}".\n\n${SIM_HELP}`); return 2; }
    if (!r) return 1;
    const text = cliWords(r.text);
    out(json ? JSON.stringify({ text, ...(r.isError ? { error: true } : {}) }) : text);
    return r.isError ? 1 : 0;
  }

  if (what === 'list') {
    const dir = join(top, SIMS), all = listed(dir).map((s) => { try { return JSON.parse(readFileSync(join(dir, `${s.name}.json`), 'utf8')) as SimMeta; } catch { return { name: s.name, when: s.at, against: '?', result: '?', ticks: 0 }; } });
    if (json) { out(JSON.stringify(all)); return 0; }
    const ago = (ms: number) => { const m = Math.round((Date.now() - ms) / 60_000); return m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`; };
    return say(page(`Saved practice matches, newest first (${all.length}; the last ${KEEP} are kept). --sim <name> reads one:`,
      all.map((s) => `${s.name}: ${ago(s.when)}, ${s.against}; ${s.result}${s.head ? ` (at ${s.head.slice(0, 7)}${s.dirty ? ' with uncommitted changes' : ''})` : ''}`), row, 'None yet: `orewar simulate_match` plays one and saves it.'));
  }
  if (f.sim === true) { out('--sim needs a name'); return 2; }
  const sim = loadSim(top, typeof f.sim === 'string' ? f.sim : undefined);
  if (typeof sim === 'string') { out(sim); return 1; }
  const rp = sim.replay, rec = new MatchRecord(rp, 0, { truth: true }), last = rp.ticks.length - 1;
  const of = `Practice match ${sim.name} (${sim.against})`;

  if (what === 'record') return say(json ? rec.summary() : `${of}:\n${rec.summary()}`);
  if (what === 'report' || what === 'map') {
    if (!sim.reports.length) return say('error: this practice match kept no reports');
    const at = nums.at ?? Infinity, rep = [...sim.reports].reverse().find((x) => x.tick <= at) ?? sim.reports[0];
    if (what === 'map') {
      if (f.truth) {
        const t = Math.min(nums.at ?? last, last), rows = truthMap(rp, t);
        if (json) { out(JSON.stringify({ tick: t, rows })); return 0; }
        return say(`${of}, the map at tick ${t} as it was (practice: the whole truth). Columns x 0..${rp.header.map.width - 1} left to right, y on the left; '.' open, '#' mountain, '~' water, '^' forest, '$' ore, '%' crystal, 'x' wreck; 'B' your base, 'b' your bots, 'E' their base, 'e' their bots:\n${rows.join('\n')}`);
      }
      if (json) { out(JSON.stringify({ tick: rep.tick, rows: rep.map })); return 0; }
      return say(`${of}, the map as your side knew it at tick ${rep.tick} (reports come every ${sim.result.wakeInterval} ticks; --truth shows it as it was). Columns x 0..${rp.header.map.width - 1} left to right, y on the left; ${MAP_KEY}:\n${rep.map.join('\n')}`);
    }
    if (json) { out(JSON.stringify({ tick: rep.tick, text: boxText(rep.text), ticks: sim.reports.map((x) => x.tick) })); return 0; }
    return say(`${of}: the wake-up report an agent woken at tick ${rep.tick} would have read (there is one every ${sim.result.wakeInterval} ticks, and one at the end, tick ${sim.reports.at(-1)!.tick}):\n${boxText(rep.text)}`);
  }
  if (what === 'events' || what === 'find') {
    if (what === 'find' && !bare.length) { out('say what to find: orewar sim find <text>'); return 2; }
    let only: Set<number> | undefined;
    if (typeof f.design === 'string') {
      only = new Set([...unitsOf(rp)].filter(([, u]) => !u.base && designName(rp, u.design) === f.design).map(([id]) => id));
      if (!only.size) return say(`error: no unit was built as "${f.design}" in this match. Built: ${[...new Set([...unitsOf(rp).values()].filter((u) => !u.base).map((u) => designName(rp, u.design)))].join(', ') || 'none'}`);
    }
    let list: { rows: Ev[]; from: number; to: number; given?: string[] };
    try {
      list = rec.analysis.eventList({ ...(nums.from !== undefined ? { from_tick: nums.from } : {}), ...(nums.to !== undefined ? { to_tick: nums.to } : {}), ...(types ? { type: types } : {}), ...(typeof f.unit === 'string' ? { unit: f.unit } : {}), ...(what === 'find' ? { text: bare.join(' ') } : {}) }, only);
    } catch (e) { return say(`error: ${cliWords((e as Error).message)}`); }
    if (json) { out(JSON.stringify(list.rows.map((e) => ({ tick: e.t, type: e.type, units: e.units, text: e.text })))); return 0; }
    const which = what === 'find' ? `saying "${bare.join(' ')}"` : list.given ? `of type ${list.given.join(', ')}` : 'of every type but log, shot and radio (--type log,shot,radio for those)';
    return say(page(`${of}: events in ticks ${list.from} to ${list.to}${typeof f.unit === 'string' ? ` involving #${f.unit}` : ''}${f.design ? ` involving bots built as ${f.design}` : ''}, ${which}: ${list.rows.length}.`, list.rows.map((e) => `tick ${e.t} [${e.type}] ${e.text}`), row));
  }
  if (what === 'unit') {
    const u = unitArg();
    if (typeof u === 'string') { out(u); return 2; }
    const life = rec.analysis.unitLife({ unit: u, ...(nums.from !== undefined ? { from_tick: nums.from } : {}), ...(nums.to !== undefined ? { to_tick: nums.to } : {}) });
    if (life.startsWith('error: ')) return say(cliWords(life));
    const lo = nums.from ?? 0, hi = Math.min(nums.to ?? last, last), rows = timeline(rp, u, lo, hi);
    if (json) { out(JSON.stringify({ life, ticks: rows })); return 0; }
    const pos = (p: [number, number]) => `(${p[0]},${p[1]})`;
    // The life once, on the first page: later pages are the ticks alone.
    return say(page(`${of}, unit ${u}:\n${row === 1 ? `${life}\n` : ''}Tick by tick (where it was; what it asked for and what came of it; hits taken, logs, traps):`,
      rows.map((x) => x.from === x.to ? `tick ${x.from} ${pos(x.at)}: ${x.text}` : `ticks ${x.from}-${x.to} ${pos(x.at)}${x.until[0] !== x.at[0] || x.until[1] !== x.at[1] ? ` to ${pos(x.until)}` : ''}: ${x.text}`), row));
  }
  out(`no query "${what}".\n\n${SIM_HELP}`);
  return 2;
}
