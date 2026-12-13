// Generates many random maps and measures them: terrain shares, walking distances from each site, whether every
// site and deposit can be reached without felling trees, and how much shorter felling trees makes the way between
// sites. Optionally draws a contact sheet of the first maps.
// usage: npx tsx scripts/mapgen-survey.ts [count=200] [factions=2|3|4|both|all] [sheet.png] [sheetCount=12] [style]
import { writeFileSync } from 'node:fs';
import { PNG } from 'pngjs';
import { generateMap, surveyMap, type MapGenOptions } from '../src/sim/mapgen';
import { loadMap } from '../src/sim/map';
import type { MapFile } from '../src/sim/types';

const count = Number(process.argv[2] ?? 200);
const which = process.argv[3] ?? 'both';
const sheet = process.argv[4];
const sheetCount = Number(process.argv[5] ?? 12);
const style = process.argv[6] as MapGenOptions['style'];
const factionsList = which === 'all' ? [2, 3, 4] as const : which === 'both' ? [2, 4] as const : [Number(which) as 2 | 3 | 4];

const pct = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
const fmt = (xs: number[], digits = 0) => `${pct(xs, 0).toFixed(digits)} / ${pct(xs, 0.5).toFixed(digits)} / ${pct(xs, 1).toFixed(digits)}`;

for (const factions of factionsList) {
  const rows: Record<string, number[]> = {};
  const add = (k: string, v: number) => (rows[k] ??= []).push(v);
  const biomes: Record<string, number> = {};
  let problems = 0;
  const maps: MapFile[] = [];
  for (let seed = 1; seed <= count; seed++) {
    const t = performance.now();
    const map = generateMap({ seed, factions, ...(style ? { style } : {}) });
    add('ms to make', performance.now() - t);
    loadMap(map, factions);
    const s = surveyMap(map);
    biomes[map.biome!] = (biomes[map.biome!] ?? 0) + 1;
    if ((style === 'mirror' && (!s.symmetric || !s.fair)) || !s.nearestKept || s.unreachableSites || s.unreachableDeposits || s.cutOffByTrees > 12) {
      problems++;
      console.log(`PROBLEM ${map.name}: ${JSON.stringify({ ...s, siteProfiles: undefined })}`);
    }
    add('size (cells)', map.width * map.height);
    add('rock %', s.share.rock * 100); add('water %', s.share.water * 100); add('forest %', s.share.forest * 100);
    add('site to nearest site, on foot', s.siteToSite);
    add('... with every tree felled', s.siteToSiteFelled);
    add('maps where felling shortens it 6+', s.siteToSite - s.siteToSiteFelled >= 6 ? 1 : 0);
    add('% shorter after felling', (1 - s.siteToSiteFelled / s.siteToSite) * 100);
    add('deposits 4+ steps nearer after felling', s.nearerFelled);
    add('open cells cut off by trees', s.cutOffByTrees);
    add('open cells cut off by rock/water', s.cutOffOpen);
    add('home ore, steps from base', s.siteProfiles[0].nearestOre);
    add('home crystal, steps from base', s.siteProfiles[0].nearestCrystal);
    add('deposits per site', map.deposits.length / map.sites.length);
    add('ore per site', s.orePerSite); add('crystal per site', s.crystalPerSite);
    if (maps.length < sheetCount) maps.push(map);
  }
  console.log(`\n${count} ${factions}-faction maps, ${problems} with problems. Biomes: ${JSON.stringify(biomes)}`);
  console.log('measure: min / median / max');
  console.log(`  maps where felling shortens the way between bases by 6+ steps: ${rows['maps where felling shortens it 6+'].filter(Boolean).length}`);
  delete rows['maps where felling shortens it 6+'];
  for (const [k, v] of Object.entries(rows)) console.log(`  ${k.padEnd(36)} ${fmt(v, k.includes('%') || k.startsWith('ms') ? 1 : 0)}`);
  if (sheet) drawSheet(maps, sheet.replace(/\.png$/, `-${factions}p.png`));
}

function drawSheet(maps: MapFile[], path: string) {
  const S = 4, cols = 4, pad = 8;
  const cw = Math.max(...maps.map((m) => m.width)) * S + pad, ch = Math.max(...maps.map((m) => m.height)) * S + pad;
  const rowsN = Math.ceil(maps.length / cols);
  const png = new PNG({ width: cols * cw + pad, height: rowsN * ch + pad });
  png.data.fill(30);
  const PAL: Record<string, Record<string, [number, number, number]>> = {
    meadow: { '.': [120, 168, 82], '#': [120, 110, 98], '~': [64, 128, 196], '^': [36, 92, 44] },
    mesa: { '.': [204, 156, 102], '#': [150, 80, 52], '~': [70, 140, 170], '^': [96, 112, 52] },
    frost: { '.': [222, 230, 238], '#': [110, 120, 140], '~': [80, 130, 190], '^': [40, 84, 76] },
  };
  maps.forEach((m, k) => {
    const ox = pad + (k % cols) * cw, oy = pad + Math.floor(k / cols) * ch;
    const fill = (x: number, y: number, c: [number, number, number], grow = 0) => {
      for (let py = y * S - grow; py < (y + 1) * S + grow; py++) for (let px = x * S - grow; px < (x + 1) * S + grow; px++) {
        const i = ((oy + py) * png.width + ox + px) * 4;
        png.data[i] = c[0]; png.data[i + 1] = c[1]; png.data[i + 2] = c[2]; png.data[i + 3] = 255;
      }
    };
    const pal = PAL[m.biome ?? 'meadow'];
    m.rows.forEach((row, y) => [...row].forEach((ch2, x) => fill(x, y, pal[ch2])));
    for (const d of m.deposits) fill(d.x, d.y, d.kind === 'ore' ? [240, 140, 40] : [60, 220, 240], 1);
    const team: [number, number, number][] = [[60, 110, 240], [230, 60, 60], [240, 200, 40], [170, 80, 220]];
    m.sites.forEach((s, i) => fill(s.x, s.y, team[i], 2));
  });
  writeFileSync(path, PNG.sync.write(png));
  console.log('wrote', path);
}
process.exit(0);
