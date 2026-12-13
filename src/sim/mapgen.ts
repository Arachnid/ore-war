// Random maps: a seed in, a fair map out.
//
// Every map is symmetric: a half turn about the centre for two factions, a quarter turn for four, so each starting
// site has the same surroundings, the same deposits at the same walking distances, and the same trees. Terrain comes
// from noise: ridged noise makes mountain ridges (the viewer's cliffs), low noise makes lakes and a narrow band of
// another noise makes rivers. Pockets of open ground the rest cannot reach are filled in or joined up, so nothing is
// wasted and no one is walled in. Forests grow last, by rock and water, and never stand between a site and another
// site or a deposit: felling trees may open a shorter way, but there is always a way round.
import { Rng } from './rng';
import { BIOMES, type Biome, type MapFile } from './types';

export interface MapGenOptions {
  seed: number;
  /** 2 (half-turn symmetry, a wide map) or 4 (quarter-turn symmetry, a square map). Default 2. */
  factions?: 2 | 4;
  /** Default: picked by the seed. */
  biome?: Biome;
  /** Default: picked by the seed. Two factions: width 56-80, height 40-56. Four: a square side of 48-80. Even sizes only. */
  width?: number;
  height?: number;
}

/** How each biome looks, as shares of the map. */
export const BIOME_PROFILE: Record<Biome, { rock: number; lake: number; river: number; forest: number }> = {
  meadow: { rock: 0.09, lake: 0.035, river: 0.6, forest: 0.075 },
  mesa: { rock: 0.16, lake: 0.01, river: 0.2, forest: 0.03 },
  frost: { rock: 0.12, lake: 0.06, river: 0.7, forest: 0.06 },
};

const LAND = 0, ROCK = 1, WATER = 2, TREE = 3;
const CHARS = ['.', '#', '~', '^'];
const SITE_CLEAR = 4.5; // open ground round each starting site
const SMALL_POCKET = 16;
const MAX_BEHIND_TREES = 12; // open cells that forest may close off in all (a glade reached by felling) // cut-off open ground smaller than this is filled in; larger is joined to the rest

/** The name a generated map goes by: everything needed to make it again. */
export function randomMapName(o: MapGenOptions): string {
  return `random-${o.factions ?? 2}p-${o.seed}${o.biome ? '-' + o.biome : ''}`;
}

/** Reads a name made by `randomMapName` ("random-2p-17", "random-4p-9-frost"); null if it is not one. */
export function parseRandomMapName(name: string): MapGenOptions | null {
  const m = /^random-([24])p-(\d{1,9})(?:-([a-z]+))?$/.exec(name);
  if (!m || (m[3] !== undefined && !(BIOMES as readonly string[]).includes(m[3]))) return null;
  return { factions: Number(m[1]) as 2 | 4, seed: Number(m[2]), ...(m[3] ? { biome: m[3] as Biome } : {}) };
}

/** Makes the map for these options. The same options always give the same map. */
export function generateMap(o: MapGenOptions): MapFile {
  // A layout that fails its checks (rare) is laid out again from a derived seed, so the answer is still fixed.
  for (let attempt = 0; attempt < 20; attempt++) {
    const map = attemptMap(o, attempt);
    if (map) return map;
  }
  /* c8 ignore next */
  throw new Error(`no valid map for seed ${o.seed}`);
}

// ---------------------------------------------------------------- noise

function hash(x: number, y: number, seed: number): number {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 2246822519)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function valueNoise(x: number, y: number, seed: number): number {
  const xi = Math.floor(x), yi = Math.floor(y);
  const s = (t: number) => t * t * (3 - 2 * t);
  const u = s(x - xi), v = s(y - yi);
  const a = hash(xi, yi, seed), b = hash(xi + 1, yi, seed), c = hash(xi, yi + 1, seed), d = hash(xi + 1, yi + 1, seed);
  return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
}

/** Three octaves of value noise, roughly 0..1, with features about `scale` cells across. */
function fbm(x: number, y: number, scale: number, seed: number): number {
  let sum = 0, amp = 1, total = 0, f = 1 / scale;
  for (let o = 0; o < 3; o++) {
    sum += amp * valueNoise(x * f, y * f, seed + o * 1013);
    total += amp; amp *= 0.5; f *= 2;
  }
  return sum / total;
}

// ---------------------------------------------------------------- the layout

interface Ctx {
  W: number; H: number; factions: 2 | 4; rng: Rng; seed: number;
  grid: Uint8Array;
  /** A cell and its symmetric copies, the cell itself first. Copy k belongs to site k when the cell belongs to site 0. */
  orbit(x: number, y: number): [number, number][];
}

function attemptMap(o: MapGenOptions, attempt: number): MapFile | null {
  const factions = o.factions ?? 2;
  if (factions !== 2 && factions !== 4) throw new Error('factions must be 2 or 4');
  const seed = (o.seed + Math.imul(attempt, 0x9e3779b1)) >>> 0;
  const rng = new Rng(seed ^ 0x5eed);
  const pick = (lo: number, hi: number) => lo + rng.below(hi - lo + 1); // lo..hi inclusive
  const even = (n: number) => n - (n % 2);
  const biome = o.biome ?? BIOMES[new Rng(o.seed).below(BIOMES.length)];
  let W: number, H: number;
  if (factions === 2) { W = o.width ?? even(pick(56, 80)); H = o.height ?? even(pick(40, 56)); }
  else { W = o.width ?? o.height ?? even(pick(48, 80)); H = o.height ?? W; }
  if (W % 2 || H % 2 || W < 32 || H < 32 || W > 128 || H > 128) throw new Error('width and height must be even, from 32 to 128');
  if (factions === 4 && W !== H) throw new Error('a four-faction map must be square');

  const orbit = factions === 2
    ? (x: number, y: number): [number, number][] => [[x, y], [W - 1 - x, H - 1 - y]]
    : (x: number, y: number): [number, number][] => {
      const out: [number, number][] = [[x, y]];
      for (let k = 1; k < 4; k++) { const [px, py] = out[k - 1]; out.push([W - 1 - py, px]); }
      return out;
    };
  const c: Ctx = { W, H, factions, rng, seed, grid: new Uint8Array(W * H), orbit };
  const profile = BIOME_PROFILE[biome];

  // --- starting sites, far apart, one per copy
  let site: [number, number];
  if (factions === 2) site = [pick(6, Math.floor(W * 0.2)), pick(6, H - 7)];
  else site = [pick(6, Math.floor(W * 0.22)), pick(6, Math.floor(W * 0.3))];
  const sites = orbit(...site);

  // --- terrain from noise, each field made symmetric by taking the strongest of a cell's copies
  const field = (fn: (x: number, y: number) => number) => {
    const v = new Float32Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) v[y * W + x] = Math.max(...orbit(x, y).map(([px, py]) => fn(px, py)));
    return v;
  };
  // Mountains: broad massifs plus ridge lines; lakes: the low ground of another noise. Each takes a fixed share of the map, then a smoothing pass turns speckle into solid shapes.
  const mountain = field((x, y) => 0.55 * fbm(x, y, 9, seed) + 0.45 * (1 - Math.abs(2 * fbm(x, y, 20, seed + 31) - 1)));
  const lake = field((x, y) => 1 - fbm(x, y, 10, seed + 77));
  const hasRiver = rng.next() / 4294967296 < profile.river;
  const top = (v: Float32Array, share: number) => { const s = Array.from(v).sort((a, b) => b - a); return s[Math.min(s.length - 1, Math.floor(share * s.length))]; };
  const rockAt = top(mountain, profile.rock * 1.15), lakeAt = top(lake, profile.lake * 1.15);
  for (let i = 0; i < W * H; i++) {
    if (mountain[i] > rockAt) c.grid[i] = ROCK;
    if (lake[i] > lakeAt) c.grid[i] = WATER;
  }
  smooth(c, ROCK); smooth(c, WATER);
  if (hasRiver) paintRiver(c, rng);
  paintDivide(c, rng, sites);
  // Clear room round each site.
  for (const [sx, sy] of sites) disc(c, sx, sy, SITE_CLEAR, LAND);

  connect(c, sites);
  const deposits = placeDeposits(c, sites, pick);
  if (!deposits) return null;
  const gates = addGates(c, sites, deposits);
  addForests(c, sites, deposits, Math.max(0, profile.forest), gates);
  if (!checkMap(c, sites, deposits)) return null;

  const rows: string[] = [];
  for (let y = 0; y < H; y++) { let r = ''; for (let x = 0; x < W; x++) r += CHARS[c.grid[y * W + x]]; rows.push(r); }
  return {
    name: randomMapName({ seed: o.seed, factions, ...(o.biome ? { biome: o.biome } : {}) }),
    width: W, height: H, biome, rows,
    deposits: deposits.map((d) => ({ x: d.x, y: d.y, kind: d.kind, amount: d.amount })),
    sites: sites.map(([x, y]) => ({ x, y })),
  };
}

/** A river from a random point on the edge, winding to the middle of the map; its copies make the rest (straight
 *  across for two factions, four arms meeting at a lake for four). One ford on each arm; more crossings may be dug
 *  later if a bank is cut off. */
function paintRiver(c: Ctx, rng: Rng) {
  const { W, H } = c;
  const r = () => rng.next() / 4294967296;
  const cx = (W - 1) / 2, cy = (H - 1) / 2;
  // Start on the top edge, away from the corners and from the middle (where the copy would land on it).
  const sx = c.factions === 2 ? W * (0.15 + 0.25 * r()) + (r() < 0.5 ? 0 : W * 0.45) : W * (0.3 + 0.4 * r());
  const pts: [number, number][] = [[sx, -1]];
  const n = 5;
  for (let k = 1; k < n; k++) {
    const t = k / n, wob = (r() - 0.5) * Math.min(W, H) * 0.22;
    const x = sx + (cx - sx) * t, y = -1 + (cy + 1) * t;
    const len = Math.hypot(cx - sx, cy + 1) || 1;
    pts.push([x + (wob * (cy + 1)) / len, y - (wob * (cx - sx)) / len]);
  }
  pts.push([cx, cy]);
  const width = 0.9 + r() * 0.6, cells: [number, number][] = [];
  for (let k = 0; k + 1 < pts.length; k++) {
    const [ax, ay] = pts[k], [bx, by] = pts[k + 1], steps = Math.ceil(Math.hypot(bx - ax, by - ay) * 2);
    for (let i = 0; i <= steps; i++) cells.push([ax + ((bx - ax) * i) / steps, ay + ((by - ay) * i) / steps]);
  }
  for (const [x, y] of cells) disc(c, x, y, width, WATER);
  if (c.factions === 4) disc(c, cx, cy, 2.5 + r() * 2, WATER);
  const [fx, fy] = cells[Math.floor(cells.length * (0.3 + 0.35 * r()))];
  disc(c, fx, fy, 2, LAND);
}

/** A ridge on the line where neighbouring sites are equally far, broken by a few passes up to three cells wide, so
 *  that the ways between bases go through passes (which gates of forest can close). One arm is painted, from the
 *  middle of the map outwards; its copies make the rest. */
function paintDivide(c: Ctx, rng: Rng, sites: [number, number][]) {
  const { W, H } = c;
  const r = () => rng.next() / 4294967296;
  const cx = (W - 1) / 2, cy = (H - 1) / 2;
  const [[ax, ay], [bx, by]] = sites;
  let ux: number, uy: number;
  if (c.factions === 2) { ux = -(by - ay); uy = bx - ax; } else { ux = (ax + bx) / 2 - cx; uy = (ay + by) / 2 - cy; }
  const len = Math.hypot(ux, uy); ux /= len; uy /= len;
  const reach = Math.hypot(W, H) / 2, start = c.factions === 4 ? 4 : 0;
  const phase = r() * 10, bend = 1 + r() * 2;
  const along: [number, number, number][] = [];
  for (let t = start; t < reach; t += 0.5) {
    const off = Math.sin(phase + t / (4 + bend)) * bend;
    along.push([cx + ux * t - uy * off, cy + uy * t + ux * off, t]);
  }
  for (const [x, y] of along) disc(c, x, y, 1.1, ROCK);
  // Passes: two or three on the arm (on a two-faction map the copy adds as many again), one near the middle.
  const passes = [start + 2 + r() * 4, reach * (0.35 + r() * 0.15), reach * (0.6 + r() * 0.2)].slice(0, 2 + rng.below(2));
  for (const t of passes) {
    const [x, y] = along[Math.min(along.length - 1, Math.max(0, Math.round((t - start) * 2)))];
    disc(c, x, y, 1.6, LAND);
  }
}

/** Two passes of a cellular rule over one kind of cell: it stays where 4 or more of its 8 neighbours are the same
 *  and spreads to open ground with 5 or more. Clumps survive, specks and threads go. Symmetric rules keep the
 *  map symmetric. */
function smooth(c: Ctx, kind: number) {
  const { W, H } = c;
  for (let pass = 0; pass < 2; pass++) {
    const g = c.grid.slice();
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      let n = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if ((dx || dy) && nx >= 0 && ny >= 0 && nx < W && ny < H && g[ny * W + nx] === kind) n++;
      }
      const i = y * W + x;
      if (g[i] === kind && n < 4) c.grid[i] = LAND;
      else if (g[i] === LAND && n >= 5) c.grid[i] = kind;
    }
  }
}

/** Sets every cell within r of (cx, cy), and its copies, to `what`. */
function disc(c: Ctx, cx: number, cy: number, r: number, what: number) {
  for (let y = Math.floor(cy - r); y <= Math.ceil(cy + r); y++) for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++) {
    if ((x - cx) ** 2 + (y - cy) ** 2 > r * r) continue;
    for (const [px, py] of c.orbit(x, y)) if (px >= 0 && py >= 0 && px < c.W && py < c.H) c.grid[py * c.W + px] = what;
  }
}

const STEPS: [number, number][] = [[1, 0], [-1, 0], [0, 1], [0, -1]];

/** Walking distance from (sx, sy) over cells `open` allows; -1 where it cannot go. */
export function walk(W: number, H: number, open: (i: number) => boolean, sx: number, sy: number): Int32Array {
  const d = new Int32Array(W * H).fill(-1), q = new Int32Array(W * H);
  let head = 0, tail = 0;
  d[sy * W + sx] = 0; q[tail++] = sy * W + sx;
  while (head < tail) {
    const i = q[head++], x = i % W, y = (i - x) / W;
    for (const [dx, dy] of STEPS) {
      const nx = x + dx, ny = y + dy, j = ny * W + nx;
      if (nx < 0 || ny < 0 || nx >= W || ny >= H || d[j] >= 0 || !open(j)) continue;
      d[j] = d[i] + 1; q[tail++] = j;
    }
  }
  return d;
}

/** Joins every sizeable pocket of open ground to the ground round the first site, and fills in the small ones. */
function connect(c: Ctx, sites: [number, number][]) {
  const { W, H, grid } = c;
  for (let round = 0; round < 200; round++) {
    const comp = new Int32Array(W * H).fill(-1), sizes: number[] = [];
    for (let i = 0; i < W * H; i++) {
      if (grid[i] !== LAND || comp[i] >= 0) continue;
      const id = sizes.length, d = walk(W, H, (j) => grid[j] === LAND, i % W, Math.floor(i / W));
      let n = 0;
      for (let j = 0; j < W * H; j++) if (d[j] >= 0) { comp[j] = id; n++; }
      sizes.push(n);
    }
    const main = comp[sites[0][1] * W + sites[0][0]];
    const siteComps = new Set(sites.map(([x, y]) => comp[y * W + x]));
    const others = sizes.map((_n, id) => id).filter((id) => id !== main);
    if (others.length === 0) return;
    // Small pockets with no site in them become rock, all at once (their copies are pockets of the same size).
    const small = others.filter((id) => sizes[id] < SMALL_POCKET && !siteComps.has(id));
    if (small.length) { for (let i = 0; i < W * H; i++) if (small.includes(comp[i])) grid[i] = ROCK; continue; }
    // Otherwise dig the cheapest way from the largest other pocket to the main ground, three cells wide.
    const target = others.reduce((a, b) => (sizes[b] > sizes[a] ? b : a));
    // 0-1 breadth-first search from the pocket: stepping onto open ground is free, onto rock or water costs one.
    const cost = new Int32Array(W * H).fill(1 << 30), from = new Int32Array(W * H).fill(-1);
    const dq = new Int32Array(W * H * 4);
    let head = W * H * 2, tail = head, reached = -1;
    for (let i = 0; i < W * H; i++) if (comp[i] === target) { cost[i] = 0; dq[tail++] = i; }
    while (head < tail) {
      const i = dq[head++], x = i % W, y = (i - x) / W;
      if (comp[i] === main) { reached = i; break; }
      for (const [dx, dy] of STEPS) {
        const nx = x + dx, ny = y + dy, j = ny * W + nx;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        const step = grid[j] === LAND ? 0 : 1;
        if (cost[i] + step >= cost[j]) continue;
        cost[j] = cost[i] + step; from[j] = i;
        if (step === 0) dq[--head] = j; else dq[tail++] = j;
      }
    }
    /* c8 ignore next */
    if (reached < 0) return;
    for (let i = reached; i >= 0; i = from[i]) {
      if (grid[i] !== LAND) disc(c, i % W, Math.floor(i / W), 1, LAND);
    }
  }
}

export interface PlacedDeposit { x: number; y: number; kind: 'ore' | 'crystal'; amount: number }

/** Deposits for site 0, copied to every other site: home ore and crystal near the base, more ore further out on its
 *  own side, and rich ore and crystal on the line where neighbouring sites are equally far on foot. */
function placeDeposits(c: Ctx, sites: [number, number][], pick: (lo: number, hi: number) => number): PlacedDeposit[] | null {
  const { W, H, grid } = c;
  const dist = sites.map(([x, y]) => walk(W, H, (j) => grid[j] === LAND, x, y));
  const out: PlacedDeposit[] = [];
  const taken = new Set<number>();
  const roomy = (x: number, y: number) => {
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= W || ny >= H || grid[ny * W + nx] !== LAND) return false;
    }
    return true;
  };
  const near = (x: number, y: number, r: number) => [...taken].some((i) => Math.max(Math.abs(i % W - x), Math.abs(Math.floor(i / W) - y)) < r);
  const farFromSites = (x: number, y: number) => sites.every(([sx, sy]) => Math.max(Math.abs(sx - x), Math.abs(sy - y)) >= 3);
  /** Places one deposit for site 0 (and its copies) on a random cell that `ok` accepts, given walking distances. */
  const place = (kind: 'ore' | 'crystal', amount: number, ok: (d0: number, others: number[], x: number, y: number) => boolean) => {
    const cand: number[] = [];
    for (let i = 0; i < W * H; i++) {
      const x = i % W, y = (i - x) / W, d0 = dist[0][i];
      if (d0 < 0 || !roomy(x, y) || !farFromSites(x, y) || near(x, y, 3)) continue;
      const cells = c.orbit(x, y);
      if (new Set(cells.map(([px, py]) => py * W + px)).size !== cells.length) continue;
      if (cells.some(([px, py]) => near(px, py, 3))) continue;
      if (ok(d0, dist.slice(1).map((d) => d[i]), x, y)) cand.push(i);
    }
    if (!cand.length) return false;
    const i = cand[pick(0, cand.length - 1)];
    for (const [px, py] of c.orbit(i % W, Math.floor(i / W))) { taken.add(py * W + px); out.push({ x: px, y: py, kind, amount }); }
    return true;
  };
  const apart = dist[0][sites[1][1] * W + sites[1][0]]; // site 0 to its neighbour, on foot
  const mine = (margin: number) => (d0: number, others: number[]) => others.every((d) => d < 0 || d - d0 >= margin);
  const ok = [
    place('ore', 1500, (d0, o) => d0 >= 3 && d0 <= 6 && mine(4)(d0, o)),
    place('ore', 800, (d0, o) => d0 >= 4 && d0 <= 9 && mine(4)(d0, o)),
    place('crystal', 300, (d0, o) => d0 >= 5 && d0 <= 10 && mine(4)(d0, o)),
    place('crystal', 300, (d0, o) => d0 >= 6 && d0 <= 12 && mine(4)(d0, o)),
    place('ore', 1100, (d0, o) => d0 >= apart * 0.25 && d0 <= apart * 0.45 && mine(6)(d0, o)),
    // Contested: as near site 0 as its neighbour (site 1), and nearer those two than any other site.
    place('ore', 2000, (d0, o) => d0 >= apart * 0.35 && Math.abs(o[0] - d0) <= 1 && o.slice(1).every((d) => d < 0 || d > d0)),
    place('crystal', 1200, (d0, o) => d0 >= apart * 0.3 && Math.abs(o[0] - d0) <= 2 && o.slice(1).every((d) => d < 0 || d > d0)),
  ];
  // Home deposits are a must; the far ones are a bonus a cramped map may lack.
  if (!ok[0] || !ok[1] || !ok[2] || !ok[4] || !ok[5]) return null;
  return out;
}

/** Plants about `share` of the open ground with forest, in groves by rock and water, never cutting anything off. */
// ---------------------------------------------------------------- gates: belts of forest across passes
//
// The rule the sample maps follow (scripts/forests.py add_gates), with the same numbers: nothing needs felling to
// play, but felling pays. A belt (up to GATE_WIDTH cells across a pass, in every symmetric copy) is planted where it
// lengthens a way between sites, or to a deposit the sites share, by GATE_GAIN or more steps; it never lengthens a
// site's way to its own deposits (or to its three nearest) or to another site's by less than nothing, and it keeps
// every way within GATE_DETOUR of its length with no trees at all. By symmetry the ways from site 0 stand for all.
const GATES = 3, GATE_WIDTH = 4, GATE_DETOUR = 0.6, GATE_GAIN = 6, HOME_RANGE = 16, GATE_CLEAR = 6;

interface Route { kind: 'site' | 'home' | 'shared'; target: number; deposit: boolean }

/** Steps from site 0 to each route's target over open ground, around deposits; -1 if it cannot get there. */
function routeLengths(c: Ctx, sites: [number, number][], blocked: Set<number>, routes: Route[], parent?: Int32Array): number[] {
  const { W, H, grid } = c;
  const d = walkFrom(W, H, (j) => grid[j] === LAND && !blocked.has(j), sites[0][0], sites[0][1], parent);
  return routes.map((r) => (r.deposit ? stepsTo(W, H, d, r.target) : d[r.target]));
}

/** Steps to a deposit's cell: to its nearest reachable side, plus one. */
function stepsTo(W: number, H: number, d: Int32Array, target: number): number {
  const x = target % W, y = (target - x) / W;
  let best = -1;
  for (const [dx, dy] of STEPS) {
    const nx = x + dx, ny = y + dy;
    if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
    const v = d[ny * W + nx];
    if (v >= 0 && (best < 0 || v + 1 < best)) best = v + 1;
  }
  return best;
}

/** `walk`, also noting each cell's parent on a shortest way when asked. */
function walkFrom(W: number, H: number, open: (i: number) => boolean, sx: number, sy: number, parent?: Int32Array): Int32Array {
  const d = new Int32Array(W * H).fill(-1), q = new Int32Array(W * H);
  let head = 0, tail = 0;
  d[sy * W + sx] = 0; q[tail++] = sy * W + sx;
  if (parent) parent.fill(-1);
  while (head < tail) {
    const i = q[head++], x = i % W, y = (i - x) / W;
    for (const [dx, dy] of STEPS) {
      const nx = x + dx, ny = y + dy, j = ny * W + nx;
      if (nx < 0 || ny < 0 || nx >= W || ny >= H || d[j] >= 0 || !open(j)) continue;
      d[j] = d[i] + 1; q[tail++] = j;
      if (parent) parent[j] = i;
    }
  }
  return d;
}

/** The ways that matter, from site 0: to each other site, and to each deposit, which is its own ("home") when it is
 *  within HOME_RANGE steps and no other site is nearer, or is one of its three nearest; otherwise shared. */
function gateRoutes(c: Ctx, sites: [number, number][], deposits: PlacedDeposit[]): Route[] {
  const { W, H, grid } = c;
  const blocked = new Set(deposits.map((d) => d.y * W + d.x));
  const dist = sites.map(([x, y]) => walk(W, H, (j) => grid[j] === LAND && !blocked.has(j), x, y));
  const routes: Route[] = sites.slice(1).map(([x, y]) => ({ kind: 'site' as const, target: y * W + x, deposit: false }));
  const mine = deposits.map((d) => stepsTo(W, H, dist[0], d.y * W + d.x));
  const nearest = new Set([...mine.keys()].sort((a, b) => mine[a] - mine[b]).slice(0, 3));
  deposits.forEach((d, k) => {
    const n = mine[k], others = dist.slice(1).map((dd) => stepsTo(W, H, dd, d.y * W + d.x)).filter((v) => v >= 0);
    const home = nearest.has(k) || (n >= 0 && n <= HOME_RANGE && others.every((v) => n <= v));
    routes.push({ kind: home ? 'home' : 'shared', target: d.y * W + d.x, deposit: true });
  });
  return routes;
}

/** Plants up to GATES belts; returns the cells planted. */
function addGates(c: Ctx, sites: [number, number][], deposits: PlacedDeposit[]): number {
  const { W, H, grid } = c;
  const blocked = new Set(deposits.map((d) => d.y * W + d.x));
  const routes = gateRoutes(c, sites, deposits);
  const before = routeLengths(c, sites, blocked, routes);
  const allowed = (x: number, y: number) => grid[y * W + x] === LAND && !blocked.has(y * W + x)
    && sites.every(([sx, sy]) => Math.hypot(sx - x, sy - y) >= GATE_CLEAR)
    && deposits.every((d) => Math.max(Math.abs(d.x - x), Math.abs(d.y - y)) >= 2);
  const openAt = (x: number, y: number) => x >= 0 && y >= 0 && x < W && y < H && grid[y * W + x] === LAND && !blocked.has(y * W + x);
  let planted = 0, open = 0;
  for (let i = 0; i < W * H; i++) if (grid[i] === LAND && !blocked.has(i)) open++;
  const parent = new Int32Array(W * H);
  for (let g = 0; g < GATES; g++) {
    const now = routeLengths(c, sites, blocked, routes, parent);
    // Passes on the present shortest ways: at each cell of a way, the line of open ground across it, if it is
    // closed at both ends within GATE_WIDTH cells.
    const candidates = new Map<string, number[]>();
    for (const r of routes) {
      if (r.kind === 'home') continue;
      let cell = r.target;
      if (r.deposit) { // start from the side the way arrives at
        const x = cell % W, y = (cell - x) / W;
        const sides = STEPS.map(([dx, dy]) => [x + dx, y + dy]).filter(([nx, ny]) => openAt(nx, ny) && (parent[ny * W + nx] >= 0));
        if (!sides.length) continue;
        cell = sides[0][1] * W + sides[0][0];
      }
      while (cell >= 0 && parent[cell] >= 0) {
        const p = parent[cell], x = cell % W, y = (cell - x) / W, px = p % W;
        const [ax, ay] = px !== x ? [0, 1] : [1, 0]; // across the way
        const line = [cell];
        for (const sign of [1, -1]) {
          let lx = x, ly = y;
          while (line.length <= GATE_WIDTH) {
            lx += sign * ax; ly += sign * ay;
            if (!openAt(lx, ly)) break;
            line.push(ly * W + lx);
          }
        }
        if (line.length <= GATE_WIDTH) {
          const cells = [...new Set(line.flatMap((i) => c.orbit(i % W, Math.floor(i / W)).map(([ox, oy]) => oy * W + ox)))].sort((a, b) => a - b);
          candidates.set(cells.join(','), cells);
        }
        cell = p;
      }
    }
    let best: { score: number; cells: number[] } | null = null;
    for (const cells of candidates.values()) {
      if (!cells.every((i) => allowed(i % W, Math.floor(i / W)))) continue;
      for (const i of cells) grid[i] = TREE;
      const after = routeLengths(c, sites, blocked, routes);
      const shut = reachable(c, sites, deposits) < open - planted - cells.length - MAX_BEHIND_TREES;
      for (const i of cells) grid[i] = LAND;
      if (shut || after.some((a) => a < 0)) continue; // cut something off
      if (routes.some((r, k) => r.kind === 'home' && after[k] !== now[k])) continue; // own deposits stay as near
      if (after.some((a, k) => a > before[k] * (1 + GATE_DETOUR))) continue; // going round costs too much
      if (routes.some((r, k) => r.kind === 'site' && after[k] < now[k])) continue;
      if (Math.max(...after.map((a, k) => a - now[k])) < GATE_GAIN) continue;
      const score = after.reduce((sum, a, k) => sum + a - now[k], 0) / cells.length;
      if (!best || score > best.score) best = { score, cells };
    }
    if (!best) break;
    for (const i of best.cells) grid[i] = TREE;
    planted += best.cells.length;
  }
  return planted;
}

function addForests(c: Ctx, sites: [number, number][], deposits: PlacedDeposit[], share: number, already = 0) {
  const { W, H, grid, seed } = c;
  const allowed = (x: number, y: number) => grid[y * W + x] === LAND
    && sites.every(([sx, sy]) => Math.hypot(sx - x, sy - y) >= 5)
    && deposits.every((d) => Math.max(Math.abs(d.x - x), Math.abs(d.y - y)) >= 2);
  const nearRough = (x: number, y: number) => {
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const nx = x + dx, ny = y + dy;
      if (nx >= 0 && ny >= 0 && nx < W && ny < H && (grid[ny * W + nx] === ROCK || grid[ny * W + nx] === WATER)) return true;
    }
    return false;
  };
  // A gap: rough ground within 3 cells on both sides, across or up and down. Trees there close a pass, so the
  // way round is longer until someone fells them.
  const rough = (x: number, y: number) => x < 0 || y < 0 || x >= W || y >= H || grid[y * W + x] === ROCK || grid[y * W + x] === WATER;
  const side = (x: number, y: number, dx: number, dy: number) => [1, 2, 3].some((k) => rough(x + dx * k, y + dy * k));
  const edge = (x: number, y: number) => x < 1 || y < 1 || x >= W - 1 || y >= H - 1;
  const inGap = (x: number, y: number) => !edge(x, y) && ((side(x, y, 1, 0) && side(x, y, -1, 0)) || (side(x, y, 0, 1) && side(x, y, 0, -1)));
  const seen = new Set<number>(), ranked: { score: number; cells: [number, number][] }[] = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const cells = c.orbit(x, y), key = Math.min(...cells.map(([px, py]) => py * W + px));
    if (seen.has(key)) continue;
    seen.add(key);
    if (!cells.every(([px, py]) => allowed(px, py))) continue;
    const kx = key % W, ky = Math.floor(key / W);
    const n = valueNoise(kx / 4.5, ky / 4.5, seed + 3) * 0.75 + valueNoise(kx / 1.7, ky / 1.7, seed + 4) * 0.25;
    ranked.push({ score: n + (nearRough(kx, ky) ? 0.12 : 0) + (inGap(kx, ky) ? 0.3 : 0), cells });
  }
  ranked.sort((a, b) => b.score - a.score);
  let open = 0;
  for (let i = 0; i < W * H; i++) if (grid[i] === LAND) open++;
  let planted = already;
  const walkable = open - deposits.length + already;
  const blocked = new Set(deposits.map((d) => d.y * W + d.x));
  const routes = gateRoutes(c, sites, deposits).filter((r) => r.kind === 'home');
  const home = routeLengths(c, sites, blocked, routes);
  for (const { cells } of ranked) {
    if (planted >= share * open) break;
    for (const [x, y] of cells) grid[y * W + x] = TREE;
    // Keep every site and deposit in reach, and shut no more than a few cells of open ground behind trees.
    // and leave a site's own deposits as near as they were.
    if (reachable(c, sites, deposits) >= walkable - planted - cells.length - MAX_BEHIND_TREES
      && routeLengths(c, sites, blocked, routes).every((v, k) => v === home[k])) planted += cells.length;
    else for (const [x, y] of cells) grid[y * W + x] = LAND;
  }
}

/** How many cells site 0 can walk to, around deposits and trees; -1 if that leaves out another site or every side
 *  of a deposit. */
function reachable(c: Ctx, sites: [number, number][], deposits: PlacedDeposit[]): number {
  const { W, H, grid } = c;
  const blocked = new Set(deposits.map((d) => d.y * W + d.x));
  const d = walk(W, H, (j) => grid[j] === LAND && !blocked.has(j), sites[0][0], sites[0][1]);
  if (!sites.every(([x, y]) => d[y * W + x] >= 0)) return -1;
  const ok = deposits.every((dep) => STEPS.some(([dx, dy]) => {
    const x = dep.x + dx, y = dep.y + dy;
    return x >= 0 && y >= 0 && x < W && y < H && d[y * W + x] >= 0;
  }));
  let n = 0;
  for (let i = 0; i < W * H; i++) if (d[i] >= 0) n++;
  return ok ? n : -1;
}

function checkMap(c: Ctx, sites: [number, number][], deposits: PlacedDeposit[]): boolean {
  const { W, H, grid } = c;
  const roomy = sites.every(([sx, sy]) => {
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (grid[(sy + dy) * W + sx + dx] !== LAND) return false;
    return true;
  });
  return roomy && reachable(c, sites, deposits) >= 0;
}

// ---------------------------------------------------------------- measuring a map

export interface MapSurvey {
  /** Terrain, deposits and sites are the same after the map's turn (a half turn for two sites, a quarter for four). */
  symmetric: boolean;
  /** Every site sees the same deposits (kind and amount) at the same walking distances. */
  fair: boolean;
  /** Sites the first site cannot walk to without felling trees, and deposits it cannot walk up to. */
  unreachableSites: number; unreachableDeposits: number;
  /** Steps from the first site to the nearest other site, with trees standing and with every tree felled. */
  siteToSite: number; siteToSiteFelled: number;
  /** Open cells the first site can reach only by felling trees, and open cells it cannot reach at all. */
  cutOffByTrees: number; cutOffOpen: number;
  /** Each site's three nearest deposits (with every tree felled) are as near with the trees standing. */
  nearestKept: boolean;
  /** Deposits that felling every tree brings 4 or more steps nearer the first site. */
  nearerFelled: number;
  share: { rock: number; water: number; forest: number };
  orePerSite: number; crystalPerSite: number;
  siteProfiles: { nearestOre: number; nearestCrystal: number; deposits: string }[];
}

/** Measures any map file: how symmetric and fair it is and what can be reached on foot. Walking never crosses a
 *  deposit; trees count as standing unless said otherwise. */
export function surveyMap(m: MapFile): MapSurvey {
  const W = m.width, H = m.height, n = m.sites.length;
  const cell = (x: number, y: number) => m.rows[y][x];
  const turn = n === 4 && W === H ? (x: number, y: number) => [W - 1 - y, x] : (x: number, y: number) => [W - 1 - x, H - 1 - y];
  let symmetric = true;
  for (let y = 0; y < H && symmetric; y++) for (let x = 0; x < W; x++) { const [tx, ty] = turn(x, y); if (cell(tx, ty) !== cell(x, y)) { symmetric = false; break; } }
  const dkey = (d: { x: number; y: number; kind: string; amount: number }) => `${d.kind}${d.amount}@${d.x},${d.y}`;
  const keys = new Set(m.deposits.map(dkey));
  if (!m.deposits.every((d) => { const [x, y] = turn(d.x, d.y); return keys.has(dkey({ ...d, x, y })); })) symmetric = false;
  m.sites.forEach((s, i) => { const [x, y] = turn(s.x, s.y); const t = m.sites[(i + 1) % n]; if (t.x !== x || t.y !== y) symmetric = false; });

  const blocked = new Set(m.deposits.map((d) => d.y * W + d.x));
  const standing = (j: number) => m.rows[Math.floor(j / W)][j % W] === '.' && !blocked.has(j);
  const felled = (j: number) => '.^'.includes(m.rows[Math.floor(j / W)][j % W]) && !blocked.has(j);
  const toDeposit = (d: Int32Array, dep: { x: number; y: number }) => {
    let best = -1;
    for (const [dx, dy] of STEPS) {
      const x = dep.x + dx, y = dep.y + dy;
      if (x < 0 || y < 0 || x >= W || y >= H) continue;
      const v = d[y * W + x];
      if (v >= 0 && (best < 0 || v + 1 < best)) best = v + 1;
    }
    return best;
  };
  const siteProfiles = m.sites.map((s) => {
    const d = walk(W, H, standing, s.x, s.y);
    const dists = m.deposits.map((dep) => ({ dep, steps: toDeposit(d, dep) }));
    const nearest = (kind: string) => Math.min(...dists.filter((x) => x.dep.kind === kind && x.steps >= 0).map((x) => x.steps));
    return { nearestOre: nearest('ore'), nearestCrystal: nearest('crystal'), deposits: dists.map((x) => `${x.dep.kind}${x.dep.amount}:${x.steps}`).sort().join(' ') };
  });
  const fair = siteProfiles.every((p) => p.deposits === siteProfiles[0].deposits);
  const nearestKept = m.sites.every((s) => {
    const a = walk(W, H, standing, s.x, s.y), b = walk(W, H, felled, s.x, s.y);
    const near = m.deposits.map((dep) => ({ felled: toDeposit(b, dep), standing: toDeposit(a, dep) })).sort((x, y) => x.felled - y.felled).slice(0, 3);
    return near.every((n) => n.felled === n.standing);
  });

  const s0 = m.sites[0];
  const d = walk(W, H, standing, s0.x, s0.y), df = walk(W, H, felled, s0.x, s0.y);
  const others = m.sites.slice(1);
  const nearest = (dd: Int32Array) => Math.min(...others.map((s) => dd[s.y * W + s.x]).filter((v) => v >= 0));
  let cutOffByTrees = 0, cutOffOpen = 0, rock = 0, water = 0, forest = 0;
  for (let j = 0; j < W * H; j++) {
    const c = m.rows[Math.floor(j / W)][j % W];
    if (c === '#') rock++; else if (c === '~') water++; else if (c === '^') forest++;
    else if (!blocked.has(j)) { if (d[j] < 0 && df[j] >= 0) cutOffByTrees++; else if (df[j] < 0) cutOffOpen++; }
  }
  const total = (kind: string) => m.deposits.filter((x) => x.kind === kind).reduce((a, x) => a + x.amount, 0) / n;
  return {
    symmetric, fair,
    unreachableSites: others.filter((s) => d[s.y * W + s.x] < 0).length,
    unreachableDeposits: m.deposits.filter((dep) => toDeposit(d, dep) < 0).length,
    siteToSite: nearest(d), siteToSiteFelled: nearest(df),
    cutOffByTrees, cutOffOpen, nearestKept,
    nearerFelled: m.deposits.filter((dep) => { const a = toDeposit(d, dep), b = toDeposit(df, dep); return a >= 0 && b >= 0 && a - b >= 4; }).length,
    share: { rock: rock / (W * H), water: water / (W * H), forest: forest / (W * H) },
    orePerSite: total('ore'), crystalPerSite: total('crystal'),
    siteProfiles,
  };
}
