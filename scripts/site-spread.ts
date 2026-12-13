// How much does the starting site matter on random maps? For each map, plays the scripted baseline from every site
// (every faction at every site, over several seeds) and reports each site's win rate and the standard deviation of
// those rates across the sites, beside the generator's own balance score for the map.
// The example raiders head for the point opposite their base, which on an asymmetric map lands nearer the enemy from
// some sites than others. With INFORMED=1 (the default) each faction's raiders are aimed at a real enemy site (a random
// one per game; TARGET=nearest for the nearest), so the games measure the ground; INFORMED=0 plays the examples unchanged.
// usage: npx tsx scripts/site-spread.ts <factions> <firstMap> <maps> [games=3] [ticks=4000] [style] [jobs=1] [out.jsonl]
//   A win counts 1, a first place shared by k factions 1/k each. With jobs > 1 the maps are split over child processes.
import { appendFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runMatch, rotation } from '../src/harness/match';
import { ScriptedAgent, defaultPolicy, oneShotPolicy, rushPolicy, type Policy } from '../src/harness/scripted';
import { walk } from '../src/sim/mapgen';
import type { MapFile } from '../src/sim/types';
import { generateMap, type MapGenOptions } from '../src/sim/mapgen';
import { measureBalance } from '../src/sim/mapgen-wild';

const [factionsArg, firstArg, mapsArg, gamesArg = '3', ticksArg = '4000', styleArg = '', jobsArg = '1', out = ''] = process.argv.slice(2);
const factions = Number(factionsArg) as 2 | 3 | 4, first = Number(firstArg), maps = Number(mapsArg);
const games = Number(gamesArg), ticks = Number(ticksArg), jobs = Number(jobsArg);
const style = (styleArg || undefined) as MapGenOptions['style'];

export interface MapSpread { name: string; style?: string; balance?: number; winRates: number[]; sd: number; draws: number; games: number; ms: number; features: Record<string, number>[] }

const sd = (v: number[]) => { const m = v.reduce((a, b) => a + b, 0) / v.length; return Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length); };

const informed = process.env.INFORMED !== '0';

// Each game's factions play one of these pairings (by game number), so a site is judged against several styles of
// play rather than one mirror match, where any edge, however small, decides every game. PLAYERS=default keeps the
// plain mirror.
const POLICIES: Record<string, Policy> = { default: defaultPolicy, foreman: oneShotPolicy, rush: rushPolicy };
const MIXES = (process.env.PLAYERS ?? 'default:default,foreman:foreman,default:foreman,rush:foreman,rush:default').split(',').map((m) => m.split(':'));

/** A policy with its raiders and fighters sent at the enemy site nearest on foot to `home`. */
function aimedPolicy(map: MapFile, home: number, game: number, inner: Policy = defaultPolicy): Policy {
  const W = map.width, H = map.height, blocked = new Set(map.deposits.map((d) => d.y * W + d.x));
  const s = map.sites[home];
  const d = walk(W, H, (j) => map.rows[Math.floor(j / W)][j % W] === '.' && !blocked.has(j), s.x, s.y);
  const enemies = map.sites.filter((_t, j) => j !== home).sort((a, b) => d[a.y * W + a.x] - d[b.y * W + b.x]);
  // With three or four factions, always going for the nearest enemy decides the game: the site nobody targets wins
  // (60% of games on 40 three-faction maps, against 6% for the site two target), and on an evenly spaced map which
  // site that is turns on a step or two. So by default each faction picks its target at random per game
  // (TARGET=nearest for the old way); the map is then judged on its ground, not on who happens to gang up on whom.
  const target = process.env.TARGET === 'nearest' ? enemies[0] : enemies[(Math.imul(game, 2654435761) + home * 40503 >>> 7) % enemies.length];
  return async (obs, tools, wake) => {
    if (wake === 0) {
      for (const name of ['raider', 'fighter']) {
        const r = await tools.call('edit_design', { name, edits: [{ old_string: 'let tx = mapW() - 1 - bx, ty = mapH() - 1 - by;', new_string: `let tx = ${target.x}, ty = ${target.y};` }] });
        if (r.isError) throw new Error(`could not aim the ${name}: ` + r.text);
      }
    }
    return inner(obs, tools, wake);
  };
}

/** Per-site measures, to see which of them go with winning. */
function features(map: MapFile): Record<string, number>[] {
  const W = map.width, H = map.height, blocked = new Set(map.deposits.map((d) => d.y * W + d.x));
  const open = (j: number) => map.rows[Math.floor(j / W)][j % W] === '.' && !blocked.has(j);
  const dist = map.sites.map((s) => walk(W, H, open, s.x, s.y));
  const to = (d: Int32Array, x: number, y: number) => Math.min(...[[1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dy]) => {
    const nx = x + dx, ny = y + dy; return nx < 0 || ny < 0 || nx >= W || ny >= H || d[ny * W + nx] < 0 ? 1e9 : d[ny * W + nx] + 1;
  }));
  return map.sites.map((s, i) => {
    const d = dist[i];
    const enemy = Math.min(...map.sites.map((t, j) => (j === i ? 1e9 : d[t.y * W + t.x])));
    const deps = map.deposits.map((dep) => ({ dep, steps: to(d, dep.x, dep.y), theirs: Math.min(...dist.filter((_o, j) => j !== i).map((o) => to(o, dep.x, dep.y))) }));
    const nearest = (kind: string, k: number) => deps.filter((x) => x.dep.kind === kind).map((x) => x.steps).sort((a, b) => a - b)[k] ?? 1e9;
    const owned = (kind: string) => deps.filter((x) => x.dep.kind === kind && x.steps < x.theirs).reduce((a, x) => a + x.dep.amount, 0);
    let room10 = 0, ring = 0, mine = 0;
    for (let j = 0; j < W * H; j++) {
      if (d[j] >= 0 && d[j] <= 10) room10++;
      if (d[j] === 12) ring++;
      if (d[j] >= 0 && dist.every((o, k) => k === i || o[j] < 0 || o[j] > d[j])) mine++;
    }
    const cx = (W - 1) / 2, cy = (H - 1) / 2;
    return {
      enemy, ore1: nearest('ore', 0), ore2: nearest('ore', 1), crystal1: nearest('crystal', 0), crystal2: nearest('crystal', 1),
      ownedOre: owned('ore'), ownedCrystal: owned('crystal'), room10, ring12: ring, territory: mine,
      centre: Math.hypot(s.x - cx, s.y - cy), edge: Math.min(s.x, s.y, W - 1 - s.x, H - 1 - s.y),
    };
  });
}

async function one(seed: number): Promise<MapSpread> {
  const t0 = Date.now();
  const map = generateMap({ seed, factions, ...(style ? { style } : {}), ...(process.env.CANDIDATES ? { candidates: Number(process.env.CANDIDATES) } : {}) });
  const n = map.sites.length;
  const wins = Array(n).fill(0);
  let played = 0, draws = 0;
  for (let g = 1; g <= games; g++) for (let k = 0; k < n; k++) {
    const sites = rotation(n, k);
    const mix = MIXES[(g - 1) % MIXES.length];
    const play = (i: number) => POLICIES[mix[i % mix.length]];
    const r = await runMatch({ map, seed: g, sites, rules: { tickCap: ticks }, factions: sites.map((site, i) => ({ name: 'f' + i, model: 'scripted', prep: null, makeAgent: () => new ScriptedAgent(informed ? aimedPolicy(map, site, g * 8 + k, play(i)) : play(i)) })) });
    const firsts = r.places.map((p, f) => (p === 0 ? f : -1)).filter((f) => f >= 0);
    if (firsts.length > 1) draws++;
    for (const f of firsts) wins[sites[f]] += 1 / firsts.length;
    played++;
  }
  const winRates = wins.map((w) => w / played);
  let balance: number | undefined;
  if (style !== 'mirror') {
    const W = map.width, grid = new Uint8Array(W * map.height);
    map.rows.forEach((row, y) => [...row].forEach((ch, x) => { grid[y * W + x] = '.#~^'.indexOf(ch); }));
    balance = measureBalance({ W, H: map.height, grid }, map.sites.map((s) => [s.x, s.y]), map.deposits).score;
  }
  return { name: map.name, ...(style ? { style } : {}), ...(balance !== undefined ? { balance } : {}), winRates, sd: sd(winRates), draws, games: played, ms: Date.now() - t0, features: features(map) };
}

if (jobs > 1) {
  const per = Math.ceil(maps / jobs), kids: Promise<void>[] = [];
  for (let j = 0; j < jobs; j++) {
    const from = first + j * per, count = Math.min(per, first + maps - from);
    if (count <= 0) break;
    kids.push(new Promise((done) => {
      const kid = spawn(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url), factionsArg, String(from), String(count), gamesArg, ticksArg, styleArg, '1', out], { stdio: 'inherit' });
      kid.on('exit', () => done());
    }));
  }
  await Promise.all(kids);
} else {
  for (let seed = first; seed < first + maps; seed++) {
    const r = await one(seed);
    console.log(JSON.stringify(r));
    if (out) appendFileSync(out, JSON.stringify(r) + '\n');
  }
}
process.exit(0);
