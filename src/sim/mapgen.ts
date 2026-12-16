// Random maps: a seed in, a fair map out.
//
// Every map is symmetric: a half turn about the centre for two factions, a quarter turn for four, so each starting
// site has the same surroundings, the same deposits at the same walking distances, and the same trees. Terrain comes
// from noise: ridged noise makes mountain ridges (the viewer's cliffs), low noise makes lakes and a narrow band of
// another noise makes rivers. Pockets of open ground the rest cannot reach are filled in or joined up, so nothing is
// wasted and no one is walled in. Forests grow last, by rock and water, and never stand between a site and another
// site or a deposit: felling trees may open a shorter way, but there is always a way round.
import { Rng } from './rng';
import { CHARS, LAND, MIDDLE, ROCK, WATER, addForests, addGates, checkMap, connect, disc, fbm, smooth, stepsTo, walk, STEPS, type Ctx, type PlacedDeposit } from './mapgen-core';
export { walk } from './mapgen-core';
export type { PlacedDeposit } from './mapgen-core';
import { BIOMES, type Biome, type MapFile } from './types';
import { STYLES, generateWild, type MapStyle } from './mapgen-wild';

export interface MapGenOptions {
  seed: number;
  /** 2, 3 or 4. A mirror map takes 2 (half-turn symmetry, a wide map) or 4 (quarter-turn, a square map). Default 2. */
  factions?: 2 | 3 | 4;
  /** "mirror": symmetric, every site alike. Otherwise an asymmetric style (mapgen-wild.ts); default picked by the seed. */
  style?: MapStyle | 'mirror';
  /** Asymmetric maps: candidate layouts tried, the one with the lowest static balance score kept (default 1). Not part of the name: for measuring. */
  candidates?: number;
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

const SITE_CLEAR = 4.5; // open ground round each starting site

/** The name a generated map goes by: everything needed to make it again. */
export function randomMapName(o: MapGenOptions): string {
  return `random-${o.factions ?? 2}p-${o.seed}${o.biome ? '-' + o.biome : ''}${o.style ? '-' + o.style : ''}`;
}

const STYLE_NAMES: readonly string[] = [...STYLES, 'mirror'];

/** Reads a name made by `randomMapName` ("random-2p-17", "random-4p-9-frost", "random-3p-5-caves",
 *  "random-2p-8-mesa-mirror"); null if it is not one. */
export function parseRandomMapName(name: string): MapGenOptions | null {
  const m = /^random-([234])p-(\d{1,9})(?:-([a-z]+))?(?:-([a-z]+))?$/.exec(name);
  if (!m) return null;
  let biome: string | undefined = m[3], style: string | undefined = m[4];
  if (biome !== undefined && style === undefined && STYLE_NAMES.includes(biome)) { style = biome; biome = undefined; }
  if (biome !== undefined && !(BIOMES as readonly string[]).includes(biome)) return null;
  if (style !== undefined && !STYLE_NAMES.includes(style)) return null;
  const factions = Number(m[1]) as 2 | 3 | 4;
  if (style === 'mirror' && factions === 3) return null;
  return { factions, seed: Number(m[2]), ...(biome ? { biome: biome as Biome } : {}), ...(style ? { style: style as MapStyle | 'mirror' } : {}) };
}

/** Makes the map for these options. The same options always give the same map. */
export function generateMap(o: MapGenOptions): MapFile {
  const name = randomMapName(o);
  if (o.style !== 'mirror') {
    const factions = o.factions ?? 2;
    if (![2, 3, 4].includes(factions)) throw new Error('factions must be 2, 3 or 4');
    if ((o.width !== undefined && (o.width < 32 || o.width > 128)) || (o.height !== undefined && (o.height < 32 || o.height > 128))) throw new Error('width and height must be from 32 to 128');
    for (let attempt = 0; attempt < 20; attempt++) {
      const got = generateWild({ ...o, factions, seed: (o.seed + Math.imul(attempt, 0x9e3779b1)) >>> 0, style: o.style ?? STYLES[new Rng(o.seed ^ 0x51a7e).below(STYLES.length)], biome: o.biome ?? BIOMES[new Rng(o.seed).below(BIOMES.length)] });
      if (got) return { ...got.map, name };
    }
    /* c8 ignore next */
    throw new Error(`no valid map for seed ${o.seed}`);
  }
  // A layout that fails its checks (rare) is laid out again from a derived seed, so the answer is still fixed.
  for (let attempt = 0; attempt < 20; attempt++) {
    const map = attemptMap(o, attempt);
    if (map) return map;
  }
  /* c8 ignore next */
  throw new Error(`no valid map for seed ${o.seed}`);
}

// ---------------------------------------------------------------- the layout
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
    name: randomMapName(o),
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

/** Deposits for site 0, copied to every other site: home ore near the base (no crystal), more ore further out on its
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
    place('ore', 1100, (d0, o) => d0 >= apart * 0.25 && d0 <= apart * 0.45 && mine(6)(d0, o)),
    // Contested: as near site 0 as its neighbour (site 1), and nearer those two than any other site.
    place('ore', MIDDLE.ore, (d0, o) => d0 >= apart * 0.35 && Math.abs(o[0] - d0) <= 1 && o.slice(1).every((d) => d < 0 || d > d0)),
    place('crystal', MIDDLE.crystal, (d0, o) => d0 >= apart * 0.3 && Math.abs(o[0] - d0) <= 2 && o.slice(1).every((d) => d < 0 || d > d0)),
  ];
  // All are a must: there is no crystal at home, so the contested crystal is every site's.
  if (!ok.every(Boolean)) return null;
  return out;
}

/** Plants about `share` of the open ground with forest, in groves by rock and water, never cutting anything off. */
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
  // Corners a diagonal step cuts past: terrain only (a deposit does not stop one).
  const standingCorner = (j: number) => m.rows[Math.floor(j / W)][j % W] === '.';
  const felledCorner = (j: number) => '.^'.includes(m.rows[Math.floor(j / W)][j % W]);
  const toDeposit = (d: Float64Array, dep: { x: number; y: number }) => {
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
    const d = walk(W, H, standing, s.x, s.y, standingCorner);
    const dists = m.deposits.map((dep) => ({ dep, steps: toDeposit(d, dep) }));
    const nearest = (kind: string) => Math.min(...dists.filter((x) => x.dep.kind === kind && x.steps >= 0).map((x) => x.steps));
    return { nearestOre: nearest('ore'), nearestCrystal: nearest('crystal'), deposits: dists.map((x) => `${x.dep.kind}${x.dep.amount}:${x.steps}`).sort().join(' ') };
  });
  const fair = siteProfiles.every((p) => p.deposits === siteProfiles[0].deposits);
  const nearestKept = m.sites.every((s) => {
    const a = walk(W, H, standing, s.x, s.y, standingCorner), b = walk(W, H, felled, s.x, s.y, felledCorner);
    const near = m.deposits.map((dep) => ({ felled: toDeposit(b, dep), standing: toDeposit(a, dep) })).sort((x, y) => x.felled - y.felled).slice(0, 3);
    return near.every((n) => n.felled === n.standing);
  });

  const s0 = m.sites[0];
  const d = walk(W, H, standing, s0.x, s0.y, standingCorner), df = walk(W, H, felled, s0.x, s0.y, felledCorner);
  const others = m.sites.slice(1);
  const nearest = (dd: Float64Array) => Math.min(...others.map((s) => dd[s.y * W + s.x]).filter((v) => v >= 0));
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
