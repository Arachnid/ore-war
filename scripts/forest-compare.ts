// Before/after pictures of forest layouts: the same seeds drawn with each MAPGEN_FORESTS mode, with the way between
// bases with every tree standing (white) and with every tree felled (magenta).
// usage: npx tsx scripts/forest-compare.ts out.png modeA,modeB seed1,seed2,...
import { writeFileSync } from 'node:fs';
import { PNG } from 'pngjs';
import { generateMap } from '../src/sim/mapgen';
import { walkFrom, MIDDLE } from '../src/sim/mapgen-core';
import type { MapFile } from '../src/sim/types';

const [out, modesArg, seedsArg] = process.argv.slice(2);
const modes = modesArg.split(','), seeds = seedsArg.split(',').map(Number);
const S = 6, pad = 14;
const maps: MapFile[][] = seeds.map((seed) => modes.map((m) => { process.env.MAPGEN_FORESTS = m; return generateMap({ seed, factions: 2 }); }));
const cw = Math.max(...maps.flat().map((m) => m.width)) * S + pad, ch = Math.max(...maps.flat().map((m) => m.height)) * S + pad;
const png = new PNG({ width: modes.length * cw + pad, height: seeds.length * ch + pad });
png.data.fill(24);
const PAL: Record<string, Record<string, [number, number, number]>> = {
  meadow: { '.': [120, 168, 82], '#': [120, 110, 98], '~': [64, 128, 196], '^': [28, 78, 34] },
  mesa: { '.': [204, 156, 102], '#': [150, 80, 52], '~': [70, 140, 170], '^': [70, 96, 36] },
  frost: { '.': [222, 230, 238], '#': [110, 120, 140], '~': [80, 130, 190], '^': [30, 74, 66] },
};
maps.forEach((row, r) => row.forEach((m, k) => {
  const ox = pad + k * cw, oy = pad + r * ch, W = m.width, H = m.height;
  const fill = (x: number, y: number, c: [number, number, number], grow = 0, inset = 0) => {
    for (let py = y * S - grow + inset; py < (y + 1) * S + grow - inset; py++) for (let px = x * S - grow + inset; px < (x + 1) * S + grow - inset; px++) {
      const i = ((oy + py) * png.width + ox + px) * 4; png.data[i] = c[0]; png.data[i + 1] = c[1]; png.data[i + 2] = c[2]; png.data[i + 3] = 255;
    }
  };
  const pal = PAL[m.biome ?? 'meadow'];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) fill(x, y, pal[m.rows[y][x]]);
  const blocked = new Set(m.deposits.map((d) => d.y * W + d.x));
  const way = (ok: (c: string) => boolean, colour: [number, number, number], inset: number) => {
    const par = new Int32Array(W * H), a = m.sites[0], b = m.sites[1];
    walkFrom(W, H, (j) => ok(m.rows[Math.floor(j / W)][j % W]) && !blocked.has(j), a.x, a.y, par);
    for (let c = b.y * W + b.x; c >= 0; c = par[c]) fill(c % W, Math.floor(c / W), colour, 0, inset);
  };
  way((c) => c === '.' || c === '^', [230, 40, 200], 2);
  way((c) => c === '.', [255, 255, 255], 2);
  for (const d of m.deposits) fill(d.x, d.y, d.kind === 'crystal' ? [60, 230, 250] : d.amount >= MIDDLE.ore / 2 ? [255, 210, 0] : [240, 140, 40], d.amount >= MIDDLE.crystal ? 1 : 0);
  for (const s of m.sites) fill(s.x, s.y, [220, 30, 30], 3);
  for (const s of m.outposts ?? []) fill(s.x, s.y, [250, 250, 250], 1);
}));
writeFileSync(out, PNG.sync.write(png));
