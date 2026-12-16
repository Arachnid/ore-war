// How much do forests matter on random maps? For each map: how much shorter felling makes the way between bases and
// to the rich deposits between them, how many trees that takes, how much of the way between bases runs beside forest
// (cover), and whether every base and deposit is reachable with every tree standing.
// usage: npx tsx scripts/forest-survey.ts [count=60] [factions=2] [first=1] [sheet.png]
import { writeFileSync } from 'node:fs';
import { PNG } from 'pngjs';
import { generateMap } from '../src/sim/mapgen';
import { STEPS, walkFrom, walk8, MIDDLE } from '../src/sim/mapgen-core';

const DIAG = process.env.DIAG === '1';
/** Steps (8-way: octile, a diagonal 1.5) from a site; the walk's own numbers are halved when 8-way. */
const walkAny = (W: number, H: number, open: (j: number) => boolean, x: number, y: number, par: Int32Array) => {
  if (!DIAG) return walkFrom(W, H, open, x, y, par);
  const d = walk8(W, H, open, x, y, par), f = new Float64Array(d.length) as unknown as Int32Array;
  for (let i = 0; i < d.length; i++) (f as unknown as Float64Array)[i] = d[i] < 0 ? -1 : d[i] / 2;
  return f;
};
import type { MapFile } from '../src/sim/types';

const count = Number(process.argv[2] ?? 60), factions = Number(process.argv[3] ?? 2) as 2 | 3 | 4, first = Number(process.argv[4] ?? 1);
const sheet = process.argv[5];

export function forestStats(m: MapFile) {
  const W = m.width, H = m.height, blocked = new Set(m.deposits.map((d) => d.y * W + d.x));
  const ch = (j: number) => m.rows[Math.floor(j / W)][j % W];
  const standing = (j: number) => ch(j) === '.' && !blocked.has(j);
  const felled = (j: number) => (ch(j) === '.' || ch(j) === '^') && !blocked.has(j);
  const to = (d: Int32Array, x: number, y: number) => { let b = -1; for (const [dx, dy] of STEPS) { const nx = x + dx, ny = y + dy; if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue; const v = d[ny * W + nx]; if (v >= 0 && (b < 0 || v + 1 < b)) b = v + 1; } return b; };
  const ps = m.sites.map(() => new Int32Array(W * H));
  const ds = m.sites.map((s, i) => walkAny(W, H, standing, s.x, s.y, ps[i]));
  const pf = m.sites.map(() => new Int32Array(W * H));
  const df = m.sites.map((s, i) => walkAny(W, H, felled, s.x, s.y, pf[i]));
  let forest = 0; for (let j = 0; j < W * H; j++) if (ch(j) === '^') forest++;
  // Base to nearest base.
  const pair = m.sites.map((_s, i) => { let best = -1, bj = -1; m.sites.forEach((t, j) => { if (j !== i) { const v = ds[i][t.y * W + t.x]; if (v >= 0 && (best < 0 || v < best)) { best = v; bj = j; } } }); return { i, j: bj, standing: best, felled: df[i][m.sites[bj].y * W + m.sites[bj].x] }; })[0];
  // Trees on the felled shortest way (to cut through), and cover: share of the standing way within 2 cells of forest.
  const t = m.sites[pair.j];
  let trees = 0; for (let cell = t.y * W + t.x; cell >= 0; cell = pf[pair.i][cell]) if (ch(cell) === '^') trees++;
  const nearForest = (j: number) => { const x = j % W, y = (j - x) / W; for (let oy = -2; oy <= 2; oy++) for (let ox = -2; ox <= 2; ox++) { const nx = x + ox, ny = y + oy; if (nx >= 0 && ny >= 0 && nx < W && ny < H && ch(ny * W + nx) === '^') return true; } return false; };
  let way = 0, covered = 0; for (let cell = t.y * W + t.x; cell >= 0; cell = ps[pair.i][cell]) { way++; if (nearForest(cell)) covered++; }
  // Rich (middle) deposits: best gain any site gets from felling, and how uneven they are between sites standing / felled.
  const rich = m.deposits.filter((d) => d.amount >= MIDDLE.ore / 2);
  const richGain = rich.map((d) => Math.max(...m.sites.map((_s, i) => to(ds[i], d.x, d.y) - to(df[i], d.x, d.y))));
  const richGap = rich.map((d) => { const v = m.sites.map((_s, i) => to(ds[i], d.x, d.y)); return Math.max(...v) - Math.min(...v); });
  const richGapF = rich.map((d) => { const v = m.sites.map((_s, i) => to(df[i], d.x, d.y)); return Math.max(...v) - Math.min(...v); });
  const richGrove = rich.map((d) => { let n = 0; for (let oy = -3; oy <= 3; oy++) for (let ox = -3; ox <= 3; ox++) { const x = d.x + ox, y = d.y + oy; if (x >= 0 && y >= 0 && x < W && y < H && ch(y * W + x) === '^') n++; } return n; });
  const unreachable = m.sites.some((s) => ds[0][s.y * W + s.x] < 0) || m.deposits.some((d) => to(ds[0], d.x, d.y) < 0);
  return {
    forestPct: (100 * forest) / (W * H), baseStanding: pair.standing, baseFelled: pair.felled, baseGainPct: 100 * (1 - pair.felled / pair.standing), treesToCut: trees,
    coverPct: (100 * covered) / way, richGainMax: Math.max(0, ...richGain), richGainMean: richGain.reduce((a, b) => a + b, 0) / Math.max(1, richGain.length),
    richGapStanding: Math.max(0, ...richGap), richGapFelled: Math.max(0, ...richGapF), richTreesNear: richGrove.reduce((a, b) => a + b, 0) / Math.max(1, richGrove.length), unreachable: unreachable ? 1 : 0,
  };
}

const rows: Record<string, number[]> = {};
const maps: MapFile[] = [];
for (let seed = first; seed < first + count; seed++) {
  const m = generateMap({ seed, factions });
  const s = forestStats(m);
  for (const [k, v] of Object.entries(s)) (rows[k] ??= []).push(v);
  if (maps.length < 12) maps.push(m);
}
const pct = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
console.log(`${count} ${factions}p maps${DIAG ? ' (8-way)' : ''}   p10 / median / p90 / mean`);
for (const [k, v] of Object.entries(rows)) console.log(`  ${k.padEnd(18)} ${[0.1, 0.5, 0.9].map((p) => pct(v, p).toFixed(1)).join(' / ')} / ${mean(v).toFixed(2)}`);
console.log(`  maps with base shortcut >= 15%: ${rows.baseGainPct.filter((v) => v >= 15).length}, rich shortcut >= 6: ${rows.richGainMax.filter((v) => v >= 6).length}`);

if (sheet) {
  const S = 4, cols = 4, pad = 8;
  const cw = Math.max(...maps.map((m) => m.width)) * S + pad, chh = Math.max(...maps.map((m) => m.height)) * S + pad;
  const png = new PNG({ width: cols * cw + pad, height: Math.ceil(maps.length / cols) * chh + pad });
  png.data.fill(30);
  const PAL: Record<string, [number, number, number]> = { '.': [150, 150, 140], '#': [70, 66, 62], '~': [64, 110, 170], '^': [30, 120, 40] };
  maps.forEach((m, k) => {
    const ox = pad + (k % cols) * cw, oy = pad + Math.floor(k / cols) * chh;
    const fill = (x: number, y: number, c: [number, number, number], grow = 0) => {
      for (let py = y * S - grow; py < (y + 1) * S + grow; py++) for (let px = x * S - grow; px < (x + 1) * S + grow; px++) {
        const i = ((oy + py) * png.width + ox + px) * 4; png.data[i] = c[0]; png.data[i + 1] = c[1]; png.data[i + 2] = c[2]; png.data[i + 3] = 255;
      }
    };
    for (let y = 0; y < m.height; y++) for (let x = 0; x < m.width; x++) fill(x, y, PAL[m.rows[y][x]]);
    for (const d of m.deposits) fill(d.x, d.y, d.kind === 'crystal' ? [90, 230, 250] : d.amount >= MIDDLE.ore / 2 ? [255, 200, 0] : [230, 130, 40], d.amount >= MIDDLE.crystal ? 1 : 0);
    for (const s of m.sites) fill(s.x, s.y, [230, 40, 40], 2);
    for (const s of m.outposts ?? []) fill(s.x, s.y, [240, 240, 240], 1);
  });
  writeFileSync(sheet, PNG.sync.write(png));
}
