// The parts every map layout shares: noise, the grid and its symmetric copies, joining pockets, forest gates and
// groves, and the checks. A layout with no symmetry uses an orbit of one cell.
import { Rng } from './rng';

export const LAND = 0, ROCK = 1, WATER = 2, TREE = 3;
export const CHARS = ['.', '#', '~', '^'];
export const SMALL_POCKET = 16; // cut-off open ground smaller than this is filled in; larger is joined to the rest
export const MAX_BEHIND_TREES = 12; // open cells that forest may close off in all (a glade reached by felling)
/** Deposits between the sites (contested and neutral) hold this much: three times the old 2,000 ore and 1,200 crystal
 *  (Nick, 2026-12-14: the middle should last longer, the deposits near each base should not). */
export const MIDDLE = { ore: 6000, crystal: 3600, neutralScale: 3 } as const;

// ---------------------------------------------------------------- noise

export function hash(x: number, y: number, seed: number): number {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 2246822519)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export function valueNoise(x: number, y: number, seed: number): number {
  const xi = Math.floor(x), yi = Math.floor(y);
  const s = (t: number) => t * t * (3 - 2 * t);
  const u = s(x - xi), v = s(y - yi);
  const a = hash(xi, yi, seed), b = hash(xi + 1, yi, seed), c = hash(xi, yi + 1, seed), d = hash(xi + 1, yi + 1, seed);
  return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
}

/** Three octaves of value noise, roughly 0..1, with features about `scale` cells across. */
export function fbm(x: number, y: number, scale: number, seed: number): number {
  let sum = 0, amp = 1, total = 0, f = 1 / scale;
  for (let o = 0; o < 3; o++) {
    sum += amp * valueNoise(x * f, y * f, seed + o * 1013);
    total += amp; amp *= 0.5; f *= 2;
  }
  return sum / total;
}


export interface Ctx {
  W: number; H: number; factions: number; rng: Rng; seed: number;
  grid: Uint8Array;
  /** A cell and its symmetric copies, the cell itself first. Copy k belongs to site k when the cell belongs to site 0. */
  orbit(x: number, y: number): [number, number][];
}

/** Two passes of a cellular rule over one kind of cell: it stays where 4 or more of its 8 neighbours are the same
 *  and spreads to open ground with 5 or more. Clumps survive, specks and threads go. Symmetric rules keep the
 *  map symmetric. */
export function smooth(c: Ctx, kind: number) {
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
export function disc(c: Ctx, cx: number, cy: number, r: number, what: number) {
  for (let y = Math.floor(cy - r); y <= Math.ceil(cy + r); y++) for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++) {
    if ((x - cx) ** 2 + (y - cy) ** 2 > r * r) continue;
    for (const [px, py] of c.orbit(x, y)) if (px >= 0 && py >= 0 && px < c.W && py < c.H) c.grid[py * c.W + px] = what;
  }
}

export const STEPS: [number, number][] = [[1, 0], [-1, 0], [0, 1], [0, -1]];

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
export function connect(c: Ctx, sites: [number, number][]) {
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

// ---------------------------------------------------------------- gates: belts of forest across passes
//
// The rule the sample maps follow (scripts/forests.py add_gates), with the same numbers: nothing needs felling to
// play, but felling pays. A belt (up to GATE_WIDTH cells across a pass, in every symmetric copy) is planted where it
// lengthens a way between sites, or to a deposit the sites share, by GATE_GAIN or more steps; it never lengthens a
// site's way to its own deposits (or to its three nearest) or to another site's by less than nothing, and it keeps
// every way within GATE_DETOUR of its length with no trees at all. By symmetry the ways from site 0 stand for all.
const GATES = 3, GATE_WIDTH = 4, GATE_DETOUR = 0.6, GATE_GAIN = 6, HOME_RANGE = 16, GATE_CLEAR = 6;

interface Route { kind: 'site' | 'home' | 'shared'; from: number; target: number; deposit: boolean }

/** Steps from site 0 to each route's target over open ground, around deposits; -1 if it cannot get there. */
export function routeLengths(c: Ctx, sites: [number, number][], blocked: Set<number>, routes: Route[], parents?: Int32Array[]): number[] {
  const { W, H, grid } = c;
  const d = new Map<number, Int32Array>();
  for (const r of routes) if (!d.has(r.from)) {
    if (parents) parents[r.from] ??= new Int32Array(W * H);
    d.set(r.from, walkFrom(W, H, (j) => grid[j] === LAND && !blocked.has(j), sites[r.from][0], sites[r.from][1], parents?.[r.from]));
  }
  return routes.map((r) => (r.deposit ? stepsTo(W, H, d.get(r.from)!, r.target) : d.get(r.from)![r.target]));
}

/** Steps to a deposit's cell: to its nearest reachable side, plus one. */
export function stepsTo(W: number, H: number, d: Int32Array, target: number): number {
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
export function walkFrom(W: number, H: number, open: (i: number) => boolean, sx: number, sy: number, parent?: Int32Array): Int32Array {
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
export function gateRoutes(c: Ctx, sites: [number, number][], deposits: PlacedDeposit[]): Route[] {
  const { W, H, grid } = c;
  const blocked = new Set(deposits.map((d) => d.y * W + d.x));
  const dist = sites.map(([x, y]) => walk(W, H, (j) => grid[j] === LAND && !blocked.has(j), x, y));
  // On a symmetric map the ways from site 0 stand for every site's; otherwise each site's are its own.
  const froms = c.orbit(0, 0).length > 1 ? [0] : sites.map((_s, i) => i);
  const routes: Route[] = [];
  for (const f of froms) {
    sites.forEach(([x, y], j) => { if (j !== f && (froms.length === 1 || j > f)) routes.push({ kind: 'site', from: f, target: y * W + x, deposit: false }); });
    const mine = deposits.map((d) => stepsTo(W, H, dist[f], d.y * W + d.x));
    const nearest = new Set([...mine.keys()].filter((k) => mine[k] >= 0).sort((a, b) => mine[a] - mine[b]).slice(0, 3));
    deposits.forEach((d, k) => {
      const n = mine[k], others = dist.filter((_d, j) => j !== f).map((dd) => stepsTo(W, H, dd, d.y * W + d.x)).filter((v) => v >= 0);
      const home = nearest.has(k) || (n >= 0 && n <= HOME_RANGE && others.every((v) => n <= v));
      routes.push({ kind: home ? 'home' : 'shared', from: f, target: d.y * W + d.x, deposit: true });
    });
  }
  return routes;
}

/** Plants up to GATES belts; returns the cells planted. `keep`, if given, is asked with each belt in place and can
 *  turn it down (an asymmetric layout uses it to keep the sites evenly spaced on foot). */
export function addGates(c: Ctx, sites: [number, number][], deposits: PlacedDeposit[], keep?: () => boolean): number {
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
  const parents: Int32Array[] = [];
  for (let g = 0; g < GATES; g++) {
    const now = routeLengths(c, sites, blocked, routes, parents);
    // Passes on the present shortest ways: at each cell of a way, the line of open ground across it, if it is
    // closed at both ends within GATE_WIDTH cells.
    const candidates = new Map<string, number[]>();
    for (const r of routes) {
      if (r.kind === 'home') continue;
      const parent = parents[r.from];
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
      const turnedDown = keep !== undefined && !keep();
      for (const i of cells) grid[i] = LAND;
      if (shut || turnedDown || after.some((a) => a < 0)) continue; // cut something off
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

/** `bias` adds to a cell's score: a layout can ask for woods in some places and none in others. `keep`, as for
 *  addGates, can turn down a tree once it is in place. */
export function addForests(c: Ctx, sites: [number, number][], deposits: PlacedDeposit[], share: number, already = 0, bias?: (x: number, y: number) => number, keep?: () => boolean) {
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
    ranked.push({ score: n + (nearRough(kx, ky) ? 0.12 : 0) + (inGap(kx, ky) ? 0.3 : 0) + (bias ? bias(kx, ky) : 0), cells });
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
      && routeLengths(c, sites, blocked, routes).every((v, k) => v === home[k])
      && (keep === undefined || keep())) planted += cells.length;
    else for (const [x, y] of cells) grid[y * W + x] = LAND;
  }
}

/** How many cells site 0 can walk to, around deposits and trees; -1 if that leaves out another site or every side
 *  of a deposit. */
export function reachable(c: Ctx, sites: [number, number][], deposits: PlacedDeposit[]): number {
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

export function checkMap(c: Ctx, sites: [number, number][], deposits: PlacedDeposit[]): boolean {
  const { W, H, grid } = c;
  const roomy = sites.every(([sx, sy]) => {
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (grid[(sy + dy) * W + sx + dx] !== LAND) return false;
    return true;
  });
  return roomy && reachable(c, sites, deposits) >= 0;
}


// ---------------------------------------------------------------- PROTOTYPE: belts and groves (forest thread)

export interface BeltOptions { belts: number; maxLen: number; gain: number; detour: number; halves: number[] }

/** Like addGates, but a belt need not close a natural pass: it may be a hedge ending in open ground, so open maps
 *  get them too. Every route stays within `detour` of its length with no trees, home routes keep their length, and
 *  contested deposits stay as evenly far from the sites as they were (within 2 steps). */
export function addBelts(c: Ctx, sites: [number, number][], deposits: PlacedDeposit[], keep: (() => boolean) | undefined, o: BeltOptions): number {
  const { W, H, grid } = c;
  const blocked = new Set(deposits.map((d) => d.y * W + d.x));
  const routes = gateRoutes(c, sites, deposits);
  const before = routeLengths(c, sites, blocked, routes);
  const allowed = (i: number) => {
    const x = i % W, y = (i - x) / W;
    return grid[i] === LAND && !blocked.has(i)
      && sites.every(([sx, sy]) => Math.hypot(sx - x, sy - y) >= GATE_CLEAR)
      && deposits.every((d) => Math.max(Math.abs(d.x - x), Math.abs(d.y - y)) >= 2);
  };
  const openAt = (x: number, y: number) => x >= 0 && y >= 0 && x < W && y < H && grid[y * W + x] === LAND && !blocked.has(y * W + x);
  const depDist = () => {
    const d = sites.map(([x, y]) => walk(W, H, (j) => grid[j] === LAND && !blocked.has(j), x, y));
    return deposits.map((dep) => d.map((dd) => stepsTo(W, H, dd, dep.y * W + dep.x)));
  };
  const gap = (ds: number[]) => Math.max(...ds) - Math.min(...ds);
  const gap0 = depDist().map(gap);
  let open = 0, planted = 0;
  for (let i = 0; i < W * H; i++) if (grid[i] === LAND && !blocked.has(i)) open++;
  for (let g = 0; g < o.belts; g++) {
    const parents: Int32Array[] = [];
    const now = routeLengths(c, sites, blocked, routes, parents);
    const candidates = new Map<string, number[]>();
    for (const r of routes) {
      if (r.kind === 'home') continue;
      const parent = parents[r.from];
      let cell = r.target;
      if (r.deposit) {
        const x = cell % W, y = (cell - x) / W;
        const sides = STEPS.map(([dx, dy]) => [x + dx, y + dy]).filter(([nx, ny]) => openAt(nx, ny) && parent[ny * W + nx] >= 0);
        if (!sides.length) continue;
        cell = sides[0][1] * W + sides[0][0];
      }
      while (cell >= 0 && parent[cell] >= 0) {
        const p = parent[cell], x = cell % W, y = (cell - x) / W, px = p % W;
        const [ax, ay] = px !== x ? [0, 1] : [1, 0];
        for (const half of o.halves) {
          const line = [cell];
          for (const sign of [1, -1]) {
            let lx = x, ly = y;
            for (let k = 0; k < half; k++) {
              lx += sign * ax; ly += sign * ay;
              if (!openAt(lx, ly)) break;
              line.push(ly * W + lx);
            }
          }
          if (line.length > o.maxLen) continue;
          // Two deep (the row behind, toward the site), with ragged edges, so it reads as a belt of wood.
          const [bx, by] = [p % W - x, Math.floor(p / W) - y];
          const cells = new Set(line);
          for (const i of line) {
            const lx = i % W, ly = (i - lx) / W;
            if (openAt(lx + bx, ly + by)) cells.add((ly + by) * W + lx + bx);
            const h = hash(lx, ly, c.seed + 91);
            if (h < 0.3 && openAt(lx - bx, ly - by)) cells.add((ly - by) * W + lx - bx);
            else if (h > 0.75 && openAt(lx + 2 * bx, ly + 2 * by)) cells.add((ly + 2 * by) * W + lx + 2 * bx);
          }
          const all = [...cells].sort((a, b) => a - b);
          candidates.set(all.join(','), all);
        }
        cell = p;
      }
    }
    let best: { score: number; cells: number[] } | null = null;
    for (const cells of candidates.values()) {
      if (!cells.every(allowed)) continue;
      for (const i of cells) grid[i] = TREE;
      const after = routeLengths(c, sites, blocked, routes);
      let bad = after.some((a) => a < 0) || reachable(c, sites, deposits) < open - planted - cells.length - MAX_BEHIND_TREES;
      if (!bad && routes.some((r, k) => r.kind === 'home' && after[k] !== now[k])) bad = true;
      if (!bad && after.some((a, k) => a > before[k] * (1 + o.detour))) bad = true;
      if (!bad && Math.max(...after.map((a, k) => a - now[k])) < o.gain) bad = true;
      if (!bad && depDist().some((ds, k) => gap0[k] <= 6 && gap(ds) > gap0[k] + 2)) bad = true;
      if (!bad && keep && !keep()) bad = true;
      for (const i of cells) grid[i] = LAND;
      if (bad) continue;
      const score = after.reduce((sum, a, k) => sum + a - now[k], 0) / cells.length;
      if (!best || score > best.score) best = { score, cells };
    }
    if (!best) break;
    for (const i of best.cells) grid[i] = TREE;
    planted += best.cells.length;
  }
  return planted;
}

/** A grove round each contested deposit: a ring of trees, open where each site's shortest way comes in, so miners
 *  there are hidden and the ways in are few until someone fells a flank. */
export function addGroves(c: Ctx, sites: [number, number][], deposits: PlacedDeposit[], keep: (() => boolean) | undefined, inner = 2.2, outer = 3.4): number {
  const { W, H, grid } = c;
  const blocked = new Set(deposits.map((d) => d.y * W + d.x));
  const routes = gateRoutes(c, sites, deposits);
  const homeLen = routeLengths(c, sites, blocked, routes);
  let planted = 0;
  for (const dep of deposits) {
    if (dep.amount < MIDDLE.ore / 2) continue; // only the rich deposits between rivals
    const parents: Int32Array[] = sites.map(() => new Int32Array(W * H));
    const d = sites.map(([x, y], s) => walkFrom(W, H, (j) => grid[j] === LAND && !blocked.has(j), x, y, parents[s]));
    // Each site's way in: the cells of its shortest way within `outer` + 1 of the deposit, and their neighbours.
    const keepOpen = new Set<number>();
    sites.forEach((_s, s) => {
      let best = -1, bv = Infinity;
      for (const [dx, dy] of STEPS) { const j = (dep.y + dy) * W + dep.x + dx; if (d[s][j] >= 0 && d[s][j] < bv) { bv = d[s][j]; best = j; } }
      for (let cell = best; cell >= 0; cell = parents[s][cell]) {
        const x = cell % W, y = (cell - x) / W;
        if (Math.max(Math.abs(x - dep.x), Math.abs(y - dep.y)) > outer + 1) break;
        for (let oy = -1; oy <= 1; oy++) for (let ox = -1; ox <= 1; ox++) keepOpen.add((y + oy) * W + x + ox);
      }
    });
    const ring: number[] = [];
    for (let y = dep.y - 4; y <= dep.y + 4; y++) for (let x = dep.x - 4; x <= dep.x + 4; x++) {
      if (x < 0 || y < 0 || x >= W || y >= H) continue;
      const r = Math.hypot(x - dep.x, y - dep.y) + (hash(x, y, c.seed + 57) - 0.5) * 0.9, i = y * W + x;
      if (r < inner || r > outer + 0.6 || keepOpen.has(i) || grid[i] !== LAND || blocked.has(i)) continue;
      if (sites.some(([sx, sy]) => Math.hypot(sx - x, sy - y) < GATE_CLEAR)) continue;
      if (deposits.some((o) => o !== dep && Math.max(Math.abs(o.x - x), Math.abs(o.y - y)) < 2)) continue;
      ring.push(i);
    }
    for (const i of ring) grid[i] = TREE;
    const after = routeLengths(c, sites, blocked, routes);
    const ok = reachable(c, sites, deposits) >= 0 && routes.every((r, k) => after[k] >= 0 && (r.kind !== 'home' || after[k] === homeLen[k])) && (!keep || keep());
    if (ok) planted += ring.length; else for (const i of ring) grid[i] = LAND;
  }
  return planted;
}

/** A wood between each pair of rival sites: a blob of trees across the way between them, with one winding trail
 *  through, two cells wide. The way round or along the trail stays open; felling straightens it, and anyone on the
 *  trail is hidden from outside. */
export function addWoods(c: Ctx, sites: [number, number][], deposits: PlacedDeposit[], keep: (() => boolean) | undefined, radius = 7): number {
  const { W, H, grid, seed } = c;
  const blocked = new Set(deposits.map((d) => d.y * W + d.x));
  const routes = gateRoutes(c, sites, deposits);
  const before = routeLengths(c, sites, blocked, routes);
  const open = (j: number) => grid[j] === LAND && !blocked.has(j);
  const depGap = () => { const d = sites.map(([x, y]) => walk(W, H, open, x, y)); return deposits.map((dep) => { const v = d.map((dd) => stepsTo(W, H, dd, dep.y * W + dep.x)); return Math.max(...v) - Math.min(...v); }); };
  const gap0 = depGap();
  let planted = 0;
  for (let a = 0; a < sites.length; a++) for (let b = a + 1; b < sites.length; b++) {
    const par = new Int32Array(W * H);
    walkFrom(W, H, open, sites[a][0], sites[a][1], par);
    const way: number[] = [];
    for (let cell = sites[b][1] * W + sites[b][0]; cell >= 0; cell = par[cell]) way.push(cell);
    let done = false;
    for (const at of [0.5, 0.4, 0.6, 0.3, 0.7]) for (const r of [radius, radius - 2, radius - 3]) {
      if (done) break;
      const mid = way[Math.floor(way.length * at)], mx = mid % W, my = (mid - mx) / W;
      const blob: number[] = [];
      for (let y = my - r - 2; y <= my + r + 2; y++) for (let x = mx - r - 2; x <= mx + r + 2; x++) {
        if (x < 0 || y < 0 || x >= W || y >= H) continue;
        const i = y * W + x;
        if (Math.hypot(x - mx, y - my) / r + (fbm(x, y, 4, seed + 201) - 0.5) * 0.8 > 1) continue;
        if (grid[i] !== LAND || blocked.has(i)) continue;
        if (sites.some(([sx, sy]) => Math.hypot(sx - x, sy - y) < GATE_CLEAR + 1)) continue;
        if (deposits.some((d) => Math.max(Math.abs(d.x - x), Math.abs(d.y - y)) < 3)) continue;
        blob.push(i);
      }
      if (blob.length < 12) continue;
      const inBlob = new Set(blob);
      // The trail: cheapest way from a to b where each cell in the wood costs 1 plus a slow noise, so it winds.
      const cost = new Float64Array(W * H).fill(Infinity), from = new Int32Array(W * H).fill(-1);
      const s0 = sites[a][1] * W + sites[a][0], goal = sites[b][1] * W + sites[b][0];
      cost[s0] = 0;
      const heap: [number, number][] = [[0, s0]];
      const push = (v: [number, number]) => { heap.push(v); let k = heap.length - 1; while (k > 0) { const p = (k - 1) >> 1; if (heap[p][0] <= heap[k][0]) break; [heap[p], heap[k]] = [heap[k], heap[p]]; k = p; } };
      const pop = () => { const top = heap[0], last = heap.pop()!; if (heap.length) { heap[0] = last; let k = 0; for (;;) { const l = 2 * k + 1, rr = l + 1; let m = k; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (rr < heap.length && heap[rr][0] < heap[m][0]) m = rr; if (m === k) break; [heap[m], heap[k]] = [heap[k], heap[m]]; k = m; } } return top; };
      while (heap.length) {
        const [cst, i] = pop();
        if (cst > cost[i]) continue;
        if (i === goal) break;
        const x = i % W, y = (i - x) / W;
        for (const [dx, dy] of STEPS) {
          const nx = x + dx, ny = y + dy, j = ny * W + nx;
          if (nx < 0 || ny < 0 || nx >= W || ny >= H || !open(j)) continue;
          const step = inBlob.has(j) ? 1 + 5 * fbm(nx, ny, 3, seed + 303) : 1;
          if (cst + step < cost[j]) { cost[j] = cst + step; from[j] = i; push([cost[j], j]); }
        }
      }
      const trail = new Set<number>();
      for (let i = goal; i >= 0; i = from[i]) if (inBlob.has(i)) {
        trail.add(i);
        const x = i % W, y = (i - x) / W, f = from[i] >= 0 ? from[i] : i;
        // widen to two: the side cell across the way
        const [ax, ay] = f % W !== x ? [0, 1] : [1, 0];
        if (inBlob.has((y + ay) * W + x + ax)) trail.add((y + ay) * W + x + ax);
      }
      const cells = blob.filter((i) => !trail.has(i));
      for (const i of cells) grid[i] = TREE;
      const after = routeLengths(c, sites, blocked, routes);
      const ok = reachable(c, sites, deposits) >= 0
        && routes.every((rt, k) => after[k] >= 0 && after[k] <= before[k] * 1.6 && (rt.kind !== 'home' || after[k] === before[k]))
        && depGap().every((g, k) => gap0[k] > 6 || g <= gap0[k] + 2)
        && (!keep || keep());
      if (ok) { planted += cells.length; done = true; } else for (const i of cells) grid[i] = LAND;
    }
  }
  return planted;
}
