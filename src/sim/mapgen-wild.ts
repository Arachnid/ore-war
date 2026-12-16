// Asymmetric random maps: no two sites see the same ground, so a single match may favour one, and fairness comes
// from drawing sites at random over many matches. What this layout does is keep that advantage small.
//
// The approach follows search-based map generation for strategy games (Togelius et al., "Multiobjective exploration
// of the StarCraft map space", 2010): lay out terrain, then place sites and resources against balance measures
// (optionally generating several candidates and keeping the best). Terrain comes in four styles, so that maps differ in shape and not
// only in detail:
//   regions  Voronoi cells (as in PSMAGE and Red Blob Games' polygon maps), each open ground, a plateau, woods, a
//            lake or broken rock, with some borders walled by cliffs broken by passes
//   rivers   one to three rivers winding from edge to edge, crossed at fords, over rolling noise terrain
//   caves    cellular-automaton caverns (rock is the default; tunnels and chambers are carved out)
//   open     noise massifs and lakes on wide ground
// Where the bases start must not be guessable from one's own base. So a map lays out more candidate sites than it
// has factions (one to three more), scattered round the map rather than evenly round a ring, and the seed picks which
// of them the bases take: the enemy may be across the map or round the side. The rest are outposts: a clearing
// with an ore and crystal stash, worth taking, that looks from afar like any other site.
// Every site gets the same home package at as near the same walking distances as the ground allows (as Age of
// Empires' random maps give each player its own resources), rich deposits sit on the line where two neighbouring
// sites are equally far, and a few neutral deposits go where every site is about equally far. Sites are chosen so
// that their walking distances to their enemies, and their distances from the middle, are as even as the ground
// allows. With candidates > 1 the one kept has the least static imbalance (enemy distance, resources in reach,
// room); scripted games showed that score does not predict which site wins, so by default one candidate is made.
import { Rng } from './rng';
import { BIOMES, type Biome, type MapFile } from './types';
import {
  CHARS, LAND, MIDDLE, ROCK, WATER, addBelts, groundMasks, addForests, addGates, addGroves, checkMap, connect, disc, fbm, smooth, stepsTo, walk,
  type Ctx, type PlacedDeposit,
} from './mapgen-core';

export const STYLES = ['regions', 'rivers', 'caves', 'open'] as const;
export type MapStyle = typeof STYLES[number];

export interface WildOptions {
  seed: number; factions: number; biome?: Biome; style?: MapStyle; width?: number; height?: number;
  /** Candidate layouts to try; the one with the lowest balance score is kept. Default 1: in scripted games the score did not pick fairer maps (see docs/decisions.md). */
  candidates?: number;
}

const PROFILE: Record<Biome, { rock: number; lake: number; forest: number }> = {
  meadow: { rock: 0.08, lake: 0.04, forest: 0.08 },
  mesa: { rock: 0.15, lake: 0.01, forest: 0.03 },
  frost: { rock: 0.11, lake: 0.06, forest: 0.06 },
};
const SITE_CLEAR = 4.5;
/** Most spacingSpread a finished map may have (on foot, trees standing). */
const MAX_SPACING = 0.15;
/** Home package for every site: kind, amount, and the walking distance it is placed nearest to. */
const HOME: [PlacedDeposit['kind'], number, number][] = [['ore', 1500, 4], ['ore', 800, 6]];
/** What an outpost (a candidate site no base took) holds, as HOME. Its second deposit is crystal only if the outpost
 *  is contested (CONTESTED); one nearer a base holds ore there instead, so crystal is always fought over. */
const OUTPOST: [PlacedDeposit['kind'], number, number][] = [['ore', 900, 4], ['crystal', 600, 6]];
/** A spot is contested when its farthest base is at most this share further on foot than its nearest. */
const CONTESTED = 0.2;
/** Candidate sites beyond one per faction: at least the first, up to the first plus the second. */
const EXTRA_SITES: Record<number, [number, number]> = { 2: [2, 2], 3: [1, 1], 4: [1, 1] };
/** Steps by which trees may make a contested deposit further from one rival than from the other... */
const CONTEST_SLACK = 2;
/** ...or this share of the nearer rival's walk, if more (belts across the way between rivals seldom lengthen both
 *  sites' ways to every contested deposit alike; with 2 flat steps, 94% of belts were turned down). */
const CONTEST_SHARE = 0.1;
/** A deposit that rivals should find about equally far: `rich` for the pair placed halfway between two rivals. */
interface Contest { deposit: number; sites: number[]; rich?: boolean }
/** Real sites must be at least this share of the map's diagonal apart, in a straight line. */
const MIN_APART = 0.32;
/** Steps nearer one base than the other at which an outpost counts wholly as that base's. */
const OUTPOST_LEAN = 16;
/** Candidate sites stand at least this far out from the middle, as a share of the way to the edge. */
const RIM = 0.35;

export interface Balance {
  /** Spread of each site's walking distance to its nearest enemy, (max - min) / mean. */
  enemy: number;
  /** Spread of resources in reach, each deposit weighted by exp(-steps / 25) and crystal counted 3.6 times. */
  access: number;
  /** Spread of open ground within 15 steps that is nearer that site than any other. */
  room: number;
  /** The score a candidate is judged by: enemy + access + room / 2. Lower is better. */
  score: number;
}

/** Lays out an asymmetric map. Same options, same map. Null if no candidate passed the checks. */
export function generateWild(o: WildOptions): { map: MapFile; balance: Balance; style: MapStyle } | null {
  const pick = new Rng(o.seed ^ 0x51a7e);
  const biome = o.biome ?? BIOMES[new Rng(o.seed).below(BIOMES.length)];
  const style = o.style ?? STYLES[pick.below(STYLES.length)];
  let best: { map: MapFile; balance: Balance } | null = null;
  const tries = o.candidates ?? 1;
  for (let k = 0, made = 0; k < tries * 4 && made < tries; k++) {
    const got = attempt(o, biome, style, (o.seed * 7919 + k * 104729) >>> 0);
    if (!got) continue;
    made++;
    if (!best || got.balance.score < best.balance.score) best = got;
  }
  return best && { ...best, style };
}

function attempt(o: WildOptions, biome: Biome, style: MapStyle, seed: number): { map: MapFile; balance: Balance } | null {
  const rng = new Rng(seed);
  const r = () => rng.next() / 4294967296;
  const n = o.factions;
  const even = (v: number) => v - (v % 2);
  const area = n === 2 ? 2600 + r() * 1400 : n === 3 ? 3400 + r() * 1600 : 4000 + r() * 2000;
  const aspect = 1 + r() * 0.5;
  const W = o.width ?? Math.min(96, even(Math.round(Math.sqrt(area * aspect))));
  const H = o.height ?? Math.min(96, even(Math.round(area / W)));
  const c: Ctx = { W, H, factions: n, rng, seed, grid: new Uint8Array(W * H), orbit: (x, y) => [[x, y]] };
  const profile = PROFILE[biome];
  const forestBias = terrain(c, style, profile, r);

  const placed = placeSites(c, n, r);
  // Three or four sites spaced far from evenly never come right with deposits and trees (they move the spread a few
  // hundredths), so give up on them before the costly part.
  if (!placed || placed.spread > 2 * MAX_SPACING) return null;
  const { sites, outposts } = placed;
  const all = [...sites, ...outposts];
  for (const [sx, sy] of all) disc(c, sx, sy, SITE_CLEAR, LAND);
  connect(c, all);
  const placedDeposits = placeDeposits(c, sites, outposts, r);
  if (!placedDeposits) return null;
  const { deposits, contested } = placedDeposits;
  // Trees lengthen some ways and not others, so each belt and grove must leave the sites evenly spaced on foot
  // (trees standing), or a little better spaced than they were. With two sites spacingSpread is always 0, so that
  // alone let trees put a contested deposit twice as far from one base as from the other (random-2p-878: middle
  // crystal 38 steps from one base, 18 from the other, 18 / 18 with the trees felled). So trees must also leave each
  // contested deposit (the rich pair between rivals, contested outpost crystal, neutral deposits) as evenly placed on
  // foot as it was, or within CONTEST_SLACK steps or CONTEST_SHARE of the nearer walk.
  const blocked = new Set(deposits.map((d) => d.y * W + d.x));
  const measure = () => {
    const gm = groundMasks(c, blocked);
    const steps = sites.map(([x, y]) => walk(W, H, gm.stand, x, y, gm.land));
    const spread = spacingSpread(sites.map((_a, i) => sites.map(([x, y]) => steps[i][y * W + x])));
    const gaps = contested.map(({ deposit, sites: who }) => {
      const d = deposits[deposit], v = who.map((s) => stepsTo(W, H, steps[s], d.y * W + d.x));
      return v.some((x) => x < 0) ? Infinity : Math.max(0, Math.max(...v) - Math.min(...v) - Math.floor(CONTEST_SHARE * Math.min(...v)));
    });
    return { spread, gaps };
  };
  const spacing = () => measure().spread;
  const start = measure();
  const allowedGap = start.gaps.map((g) => Math.max(CONTEST_SLACK, g));
  const keep = () => { const m = measure(); return m.spread <= Math.max(MAX_SPACING, start.spread) && m.gaps.every((g, k) => g <= allowedGap[k]); };
  // Forest that matters: with two sites, belts across the ways between them and to the rich deposits (they cannot
  // keep three or four sites evenly spaced, so those get gates across natural passes as before); groves round the
  // rich deposits on every map. Then scattered woods up to the biome's share.
  const richAt = contested.filter((k) => k.rich).map((k) => k.deposit);
  let gates = sites.length === 2
    ? addBelts(c, sites, deposits, new Set(richAt.map((k) => deposits[k].y * W + deposits[k].x)), keep)
    : addGates(c, sites, deposits, keep);
  gates += addGroves(c, sites, deposits, richAt, keep);
  addForests(c, all, deposits, profile.forest, gates, forestBias, keep);
  if (!checkMap(c, all, deposits)) return null;
  // Generate and test: the finished ground must space the sites evenly on foot.
  if (spacing() > MAX_SPACING) return null;
  const rows: string[] = [];
  for (let y = 0; y < H; y++) { let row = ''; for (let x = 0; x < W; x++) row += CHARS[c.grid[y * W + x]]; rows.push(row); }
  return {
    map: { name: '', width: W, height: H, biome, rows, deposits, sites: sites.map(([x, y]) => ({ x, y })), outposts: outposts.map(([x, y]) => ({ x, y })) },
    balance: measureBalance(c, sites, deposits),
  };
}

// ---------------------------------------------------------------- terrain styles

/** Paints the style's terrain; returns a bias for where forest should grow. */
function terrain(c: Ctx, style: MapStyle, p: { rock: number; lake: number; forest: number }, r: () => number): (x: number, y: number) => number {
  const { W, H, grid, seed } = c;
  const top = (v: Float32Array, share: number) => { const s = Array.from(v).sort((a, b) => b - a); return s[Math.min(s.length - 1, Math.floor(share * s.length))]; };
  const field = (fn: (x: number, y: number) => number) => { const v = new Float32Array(W * H); for (let i = 0; i < W * H; i++) v[i] = fn(i % W, Math.floor(i / W)); return v; };
  const noiseRock = (share: number, scale = 9) => {
    if (share <= 0) return;
    const m = field((x, y) => 0.55 * fbm(x, y, scale, seed) + 0.45 * (1 - Math.abs(2 * fbm(x, y, 20, seed + 31) - 1)));
    const at = top(m, share);
    for (let i = 0; i < W * H; i++) if (m[i] > at && grid[i] === LAND) grid[i] = ROCK;
  };
  const noiseLakes = (share: number) => {
    if (share <= 0) return;
    const m = field((x, y) => 1 - fbm(x, y, 10, seed + 77)), at = top(m, share);
    for (let i = 0; i < W * H; i++) if (m[i] > at && grid[i] === LAND) grid[i] = WATER;
  };
  const none = () => 0;

  if (style === 'open') {
    noiseRock(p.rock * 1.15); noiseLakes(p.lake * 1.15);
    smooth(c, ROCK); smooth(c, WATER);
    return none;
  }
  if (style === 'rivers') {
    noiseRock(p.rock * 0.8); smooth(c, ROCK);
    noiseLakes(p.lake * 0.6); smooth(c, WATER);
    const count = 1 + Math.floor(r() * 3);
    for (let k = 0; k < count; k++) river(c, r);
    return none;
  }
  if (style === 'caves') {
    // Rock first, then a cellular automaton (4-5 rule) opens caverns; connect() later joins them by tunnels.
    for (let i = 0; i < W * H; i++) grid[i] = r() < 0.47 ? ROCK : LAND;
    for (let pass = 0; pass < 5; pass++) {
      const g = grid.slice();
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        let k = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx, ny = y + dy;
          if ((dx || dy) && (nx < 0 || ny < 0 || nx >= W || ny >= H || g[ny * W + nx] === ROCK)) k++;
        }
        grid[y * W + x] = k >= 5 ? ROCK : k <= 3 ? LAND : g[y * W + x];
      }
    }
    // Wider halls where a slow noise says so, so not every way is a tunnel.
    const hall = field((x, y) => fbm(x, y, 12, seed + 5)), at = top(hall, 0.3);
    for (let i = 0; i < W * H; i++) if (hall[i] > at) grid[i] = LAND;
    noiseLakes(p.lake * 0.5);
    return none;
  }
  // regions: Voronoi cells with wobbly borders, each given a kind; some borders walled.
  const count = Math.max(8, Math.round((W * H) / 230));
  const seeds: { x: number; y: number; kind: number }[] = [];
  for (let k = 0; k < count; k++) {
    const t = r();
    seeds.push({ x: r() * W, y: r() * H, kind: t < 0.42 ? 0 : t < 0.58 ? 1 : t < 0.74 ? 2 : t < 0.86 ? 3 : 4 }); // open, plateau, woods, lake, broken
  }
  const owner = new Int32Array(W * H);
  for (let i = 0; i < W * H; i++) {
    const x = i % W, y = (i - x) / W;
    const jx = x + (fbm(x, y, 6, seed + 11) - 0.5) * 6, jy = y + (fbm(x, y, 6, seed + 13) - 0.5) * 6;
    let bi = 0, bd = Infinity;
    seeds.forEach((s, k) => { const d = (s.x - jx) ** 2 + (s.y - jy) ** 2; if (d < bd) { bd = d; bi = k; } });
    owner[i] = bi;
  }
  // Borders: a cliff along about half of them, broken by one or two passes three cells wide.
  const walled = new Map<string, boolean>();
  const wallOf = (a: number, b: number) => {
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    if (!walled.has(key)) walled.set(key, r() < 0.5 || seeds[a].kind === 1 || seeds[b].kind === 1);
    return walled.get(key)!;
  };
  const border: Map<string, number[]> = new Map();
  for (let i = 0; i < W * H; i++) {
    const x = i % W, y = (i - x) / W;
    for (const [dx, dy] of [[1, 0], [0, 1]]) {
      const nx = x + dx, ny = y + dy;
      if (nx >= W || ny >= H) continue;
      const a = owner[i], b = owner[ny * W + nx];
      if (a !== b && wallOf(a, b)) {
        const key = a < b ? `${a},${b}` : `${b},${a}`;
        if (!border.has(key)) border.set(key, []);
        border.get(key)!.push(i);
      }
    }
  }
  // A wall two cells thick; its passes are cut afterwards so that no wall paints over another's pass.
  const passes: number[] = [];
  for (const cells of border.values()) {
    for (const i of cells) disc(c, i % W + 0.5, Math.floor(i / W) + 0.5, 0.75, ROCK);
    const count = cells.length > 14 ? 2 : 1;
    for (let k = 0; k < count; k++) passes.push(cells[Math.floor(r() * cells.length)]);
  }
  for (const i of passes) disc(c, i % W + 0.5, Math.floor(i / W) + 0.5, 2.1, LAND);
  // Inside each region, by kind.
  const rough = field((x, y) => fbm(x, y, 5, seed + 21));
  for (let i = 0; i < W * H; i++) {
    if (grid[i] !== LAND) continue;
    const kind = seeds[owner[i]].kind;
    if (kind === 3) { const s = seeds[owner[i]], x = i % W, y = (i - x) / W; if (Math.hypot(s.x - x, s.y - y) < 3.5 + rough[i] * 3) grid[i] = WATER; }
    else if (kind === 4 && rough[i] > 0.62) grid[i] = ROCK;
  }
  smooth(c, WATER);
  return (x, y) => (seeds[owner[y * W + x]].kind === 2 ? 0.5 : seeds[owner[y * W + x]].kind === 0 ? -0.1 : 0);
}

/** A river winding from one edge to another, about two cells wide, with a ford or two. */
function river(c: Ctx, r: () => number) {
  const { W, H } = c;
  const edge = (side: number): [number, number] => side === 0 ? [r() * W, -1] : side === 1 ? [W, r() * H] : side === 2 ? [r() * W, H] : [-1, r() * H];
  const s0 = Math.floor(r() * 4), s1 = (s0 + 1 + Math.floor(r() * 3)) % 4;
  const [ax, ay] = edge(s0), [bx, by] = edge(s1);
  const pts: [number, number][] = [[ax, ay]];
  for (let k = 1; k < 6; k++) {
    const t = k / 6, wob = (r() - 0.5) * Math.min(W, H) * 0.3;
    const len = Math.hypot(bx - ax, by - ay) || 1;
    pts.push([ax + (bx - ax) * t - (wob * (by - ay)) / len, ay + (by - ay) * t + (wob * (bx - ax)) / len]);
  }
  pts.push([bx, by]);
  const cells: [number, number][] = [];
  for (let k = 0; k + 1 < pts.length; k++) {
    const [px, py] = pts[k], [qx, qy] = pts[k + 1], steps = Math.ceil(Math.hypot(qx - px, qy - py) * 2);
    for (let i = 0; i <= steps; i++) cells.push([px + ((qx - px) * i) / steps, py + ((qy - py) * i) / steps]);
  }
  const width = 0.9 + r() * 0.5;
  for (const [x, y] of cells) disc(c, x, y, width, WATER);
  const fords = 1 + Math.floor(r() * 2);
  for (let k = 0; k < fords; k++) { const [x, y] = cells[Math.floor(cells.length * (0.15 + 0.7 * r()))]; disc(c, x, y, 2, LAND); }
}

// ---------------------------------------------------------------- sites

/** How uneven the sites' spacing is: for each site its distances to the others, nearest first; for each rank, the
 *  spread across sites ((max - min) / min), summed. With two sites it is 0. With three it is 0 only when all three
 *  are equally far apart: a site further from both others than they are from each other did far better in scripted
 *  games (its rivals fight each other first), even when every site's nearest enemy was equally far. */
export function spacingSpread(d: number[][]): number {
  const n = d.length, ranked = d.map((row, i) => row.filter((_v, j) => j !== i).sort((a, b) => a - b));
  let total = 0;
  for (let k = 0; k < n - 1; k++) {
    const col = ranked.map((r) => r[k]), lo = Math.min(...col);
    total += (Math.max(...col) - lo) / lo;
  }
  return total;
}

/** Picks n base sites and the outposts beside them: see the comment inside. */
function placeSites(c: Ctx, n: number, r: () => number): { sites: [number, number][]; outposts: [number, number][]; spread: number } | null {
  const { W, H, grid } = c;
  const margin = 6, cx = (W - 1) / 2, cy = (H - 1) / 2, diag = Math.hypot(W, H);
  const [lo, more] = EXTRA_SITES[n] ?? [1, 1];
  const count = n + lo + Math.floor(r() * (more + 1));
  const gap = 0.3 * Math.min(W, H), apart = (n === 2 ? MIN_APART : 0.32) * diag;
  // Candidate layouts: `count` spots scattered over the outer part of the map (not the middle, which is for fighting
  // over), well apart. Each is walked as the map will be (clearings cut and every candidate joined up), and every way of seating the
  // factions on them is judged: bases far enough apart in a straight line, and as evenly spaced on foot as the
  // ground allows. One of the good seatings is drawn at random, so that which candidates are bases follows from
  // nothing a player can see.
  const good: { all: [number, number][]; seats: number[]; score: number }[] = [];
  let best: { all: [number, number][]; seats: number[]; score: number } | null = null;
  for (let k = 0; k < 48 && good.length < 12; k++) {
    const all: [number, number][] = [];
    const ok = (x: number, y: number) => !all.some(([ax, ay]) => Math.hypot(ax - x, ay - y) < gap);
    if (n >= 3) {
      // Three or four bases must be evenly spaced on foot, or one does far better (see spacingSpread), and spots
      // scattered at random almost never are. So the bases go round a ring as before, but each turned and moved in
      // or out at random, and the outposts are scattered between.
      const turn = r() * 2 * Math.PI;
      for (let i = 0; i < n; i++) {
        const a = turn + (2 * Math.PI * (i + (r() - 0.5) * 0.3)) / n, size = 0.7 + 0.3 * r();
        const x = Math.round(cx + (W / 2 - margin) * size * Math.cos(a)), y = Math.round(cy + (H / 2 - margin) * size * Math.sin(a));
        all.push([Math.max(margin, Math.min(W - 1 - margin, x)), Math.max(margin, Math.min(H - 1 - margin, y))]);
      }
    }
    for (let t = 0; t < 400 && all.length < count; t++) {
      const x = margin + Math.floor(r() * (W - 2 * margin)), y = margin + Math.floor(r() * (H - 2 * margin));
      const u = (x - cx) / (W / 2 - margin), v = (y - cy) / (H / 2 - margin);
      if (Math.hypot(u, v) < RIM || !ok(x, y)) continue;
      all.push([x, y]);
    }
    if (all.length < count) continue;
    const g = grid.slice();
    for (const [sx, sy] of all) disc(c, sx, sy, SITE_CLEAR, LAND);
    connect(c, all);
    const land = groundMasks(c, new Set()).land;
    const dist = all.map(([x, y]) => walk(W, H, land, x, y));
    grid.set(g);
    const steps = (i: number, j: number) => dist[i][all[j][1] * W + all[j][0]];
    for (const seats of n >= 3 ? [[...Array(n).keys()]] : subsets(count, n)) {
      if (seats.some((i, a) => seats.some((j, b) => a < b && Math.hypot(all[i][0] - all[j][0], all[i][1] - all[j][1]) < apart))) continue;
      // Outposts are spoils: a base with more of them near it than its rival does far better (scripted games), so
      // with two bases they must split evenly, or the odd one lie about halfway.
      const lean = n === 2 ? Math.abs(all.reduce((sum, _p, o) => seats.includes(o) ? sum : sum + Math.max(-1, Math.min(1, (dist[seats[1]][all[o][1] * W + all[o][0]] - dist[seats[0]][all[o][1] * W + all[o][0]]) / OUTPOST_LEAN)), 0)) : 0;
      const score = spacingSpread(seats.map((i) => seats.map((j) => (i === j ? 0 : steps(i, j))))) + lean;
      const seating = { all, seats, score };
      if (!best || score < best.score) best = seating;
      if (score <= (n === 2 ? 0.5 : MAX_SPACING * 0.7)) good.push(seating);
    }
  }
  const chosen = n === 2 && good.length ? good[Math.floor(r() * good.length)] : best;
  if (!chosen) return null;
  // The bases in a random order, so that site 0 says nothing either.
  const seats = [...chosen.seats];
  for (let i = seats.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [seats[i], seats[j]] = [seats[j], seats[i]]; }
  return { sites: seats.map((i) => chosen.all[i]), outposts: chosen.all.filter((_p, i) => !seats.includes(i)), spread: n === 2 ? 0 : chosen.score };
}

/** Every way of choosing k of 0..n-1, each in increasing order. */
export function subsets(n: number, k: number): number[][] {
  if (k === 0) return [[]];
  const out: number[][] = [];
  for (let i = k - 1; i < n; i++) for (const rest of subsets(i, k - 1)) out.push([...rest, i]);
  return out;
}

// ---------------------------------------------------------------- deposits

function placeDeposits(c: Ctx, sites: [number, number][], outposts: [number, number][], r: () => number): { deposits: PlacedDeposit[]; contested: Contest[] } | null {
  const { W, H, grid } = c;
  const dist = sites.map(([x, y]) => walk(W, H, (j) => grid[j] === LAND, x, y));
  const out: PlacedDeposit[] = [];
  const contests: Contest[] = [];
  const taken = new Set<number>();
  const roomy = (i: number) => {
    const x = i % W, y = (i - x) / W;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= W || ny >= H || grid[ny * W + nx] !== LAND) return false;
    }
    return ![...sites, ...outposts].some(([sx, sy]) => Math.max(Math.abs(sx - x), Math.abs(sy - y)) < 3)
      && ![...taken].some((t) => Math.max(Math.abs(t % W - x), Math.abs(Math.floor(t / W) - y)) < 3);
  };
  const put = (i: number, kind: PlacedDeposit['kind'], amount: number) => { taken.add(i); out.push({ x: i % W, y: Math.floor(i / W), kind, amount }); };
  // Home package: each kind at the cell nearest its target distance that is clearly this site's (others 4+ further).
  for (const [kind, amount, target] of HOME) {
    for (let s = 0; s < sites.length; s++) {
      let bestI = -1, bestErr = Infinity;
      for (let i = 0; i < W * H; i++) {
        const d = dist[s][i];
        if (d < 3 || !roomy(i)) continue;
        if (!dist.every((o, j) => j === s || o[i] < 0 || o[i] - d >= 4)) continue;
        const err = Math.abs(d - target) + r() * 0.5;
        if (err < bestErr) { bestErr = err; bestI = i; }
      }
      if (bestI < 0 || bestErr > 3) return null;
      put(bestI, kind, amount);
    }
  }
  // Outposts: a stash each, at the cell nearest its target distance that no base is nearer to (by 3 or more).
  for (const [ox, oy] of outposts) {
    const d0 = walk(W, H, (j) => grid[j] === LAND, ox, oy);
    const toBases = dist.map((o) => o[oy * W + ox]).filter((v) => v >= 0);
    const contested = toBases.length === sites.length && Math.max(...toBases) <= (1 + CONTESTED) * Math.min(...toBases);
    for (const [deposit, amount, target] of OUTPOST) {
      const kind = deposit === 'crystal' && !contested ? 'ore' : deposit;
      let bestI = -1, bestErr = Infinity;
      for (let i = 0; i < W * H; i++) {
        const d = d0[i];
        if (d < 3 || !roomy(i) || !dist.every((o) => o[i] < 0 || o[i] - d >= 3)) continue;
        const err = Math.abs(d - target) + r() * 0.5;
        if (err < bestErr) { bestErr = err; bestI = i; }
      }
      if (bestI >= 0 && bestErr <= 4) { if (kind === 'crystal') contests.push({ deposit: out.length, sites: sites.map((_s, j) => j) }); put(bestI, kind, amount); }
    }
  }
  // Own-side ore, about a third of the way to the nearest enemy.
  for (let s = 0; s < sites.length; s++) {
    const enemy = Math.min(...sites.filter((_b, j) => j !== s).map(([x, y]) => dist[s][y * W + x]).filter((v) => v > 0));
    let bestI = -1, bestErr = Infinity;
    for (let i = 0; i < W * H; i++) {
      const d = dist[s][i];
      if (d < 0 || !roomy(i) || !dist.every((o, j) => j === s || o[i] < 0 || o[i] - d >= 6)) continue;
      const err = Math.abs(d - enemy * 0.33) + r();
      if (err < bestErr) { bestErr = err; bestI = i; }
    }
    if (bestI >= 0) put(bestI, 'ore', 1100);
  }
  // Contested: for each site and its nearest neighbour on foot, rich ore and crystal where the two are equally far
  // (within a step) and no third site is nearer, anywhere along that line.
  const pairs = new Set<string>();
  for (let s = 0; s < sites.length; s++) {
    const order = sites.map((_b, j) => j).filter((j) => j !== s).sort((a, b) => dist[s][sites[a][1] * W + sites[a][0]] - dist[s][sites[b][1] * W + sites[b][0]]);
    for (const j of order.slice(0, sites.length > 3 ? 2 : 1)) pairs.add(s < j ? `${s},${j}` : `${j},${s}`);
  }
  for (const key of pairs) {
    const [a, b] = key.split(',').map(Number);
    for (const [kind, amount] of [['ore', MIDDLE.ore], ['crystal', MIDDLE.crystal]] as const) {
      // Within a step of halfway if the ground allows, else as near halfway as it does: every pair of rivals gets
      // its rich ore and crystal, and there is no crystal at home.
      let near: number[] = [], gap = Infinity;
      for (let i = 0; i < W * H; i++) {
        const da = dist[a][i], db = dist[b][i];
        if (da < 8 || db < 8 || !roomy(i)) continue;
        if (!dist.every((o, j) => j === a || j === b || o[i] < 0 || o[i] > Math.max(da, db))) continue;
        const g = Math.max(1, Math.abs(da - db));
        if (g < gap) { gap = g; near = []; }
        if (g === gap) near.push(i);
      }
      if (near.length) { contests.push({ deposit: out.length, sites: [a, b], rich: true }); put(near[Math.floor(r() * near.length)], kind, amount); }
    }
  }
  // Neutral: a few more deposits 10+ steps from every site and about equally far from all of them (within 3 steps).
  const extra = 1 + Math.floor(r() * sites.length);
  for (let k = 0; k < extra; k++) {
    const cand: number[] = [];
    for (let i = 0; i < W * H; i++) {
      if (!roomy(i) || !dist.every((o) => o[i] >= 10)) continue;
      const ds = dist.map((o) => o[i]);
      if (Math.max(...ds) - Math.min(...ds) <= 3) cand.push(i);
    }
    if (!cand.length) break;
    contests.push({ deposit: out.length, sites: sites.map((_s, j) => j) });
    put(cand[Math.floor(r() * cand.length)], r() < 0.7 ? 'ore' : 'crystal', (600 + Math.floor(r() * 5) * 200) * MIDDLE.neutralScale);
  }
  return { deposits: out, contested: contests };
}

// ---------------------------------------------------------------- balance

/** How evenly the ground treats the sites: see `Balance`. Walking goes round deposits and standing trees. */
export function measureBalance(c: { W: number; H: number; grid: Uint8Array }, sites: [number, number][], deposits: PlacedDeposit[]): Balance {
  const { W, H, grid } = c;
  const blocked = new Set(deposits.map((d) => d.y * W + d.x));
  const gm = groundMasks(c, blocked);
  const dist = sites.map(([x, y]) => walk(W, H, gm.stand, x, y, gm.land));
  const spread = (v: number[]) => { const mean = v.reduce((a, b) => a + b, 0) / v.length; return mean > 0 ? (Math.max(...v) - Math.min(...v)) / mean : 0; };
  const enemy = sites.map((_a, i) => Math.min(...sites.map(([x, y], j) => (j === i ? Infinity : dist[i][y * W + x] < 0 ? Infinity : dist[i][y * W + x]))));
  const access = sites.map((_a, i) => deposits.reduce((sum, d) => {
    const steps = stepsTo(W, H, dist[i], d.y * W + d.x);
    return steps < 0 ? sum : sum + d.amount * (d.kind === 'crystal' ? 3.6 : 1) * Math.exp(-steps / 25);
  }, 0));
  const room = sites.map((_a, i) => {
    let n = 0;
    for (let j = 0; j < W * H; j++) { const d = dist[i][j]; if (d >= 0 && d <= 15 && dist.every((o, k) => k === i || o[j] < 0 || o[j] > d)) n++; }
    return n;
  });
  const b = { enemy: spread(enemy), access: spread(access), room: spread(room) };
  return { ...b, score: b.enemy + b.access + b.room / 2 };
}

