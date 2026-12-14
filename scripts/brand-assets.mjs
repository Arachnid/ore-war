// Makes the site's logo files and icons from the brand kit in docs/brand (the designer's SVGs, kept as given).
// Run from the repository root after the kit changes: node scripts/brand-assets.mjs
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { chromium } from 'playwright';

const ORANGE = '#D4651D'; // "Logo" in the brand book
const kit = (name) => readFileSync(`docs/brand/ore-wars-${name}.svg`, 'utf8');
const out = (path, text) => { writeFileSync(path, text); console.log(path); };
mkdirSync('viewer/public/brand', { recursive: true });

// The mono logo is 15 paths: the fist's 8 facets on the left, the 7 letters on the right.
const mono = kit('mono');
const paths = [...mono.matchAll(/<path\b[^>]*\sd="([^"]+)"/g)].map((m) => m[1]);
const left = (d) => Number(/^M\s*([\d.]+)/.exec(d)[1]);
const fist = paths.filter((d) => left(d) < 2000);
const letters = paths.filter((d) => left(d) >= 2000);
if (fist.length !== 8 || letters.length !== 7) throw new Error(`unexpected mono logo: ${fist.length} fist paths, ${letters.length} letters`);
const FIST = { x: 439, y: 1550, w: 1409, h: 1257 }; // the fist's box in the kit's 4358 square
const group = (ds, fill, transform = '') => `<g fill="${fill}"${transform ? ` transform="${transform}"` : ''}>${ds.map((d) => `<path d="${d}"/>`).join('')}</g>`;

/** The app icon from the brand book: a white fist on an orange square (rounded for the tab, square for phones, which round it themselves). */
function icon(size, rounded) {
  const s = ((rounded ? 0.76 : 0.66) * size) / FIST.w;
  const tx = (size - FIST.w * s) / 2 - FIST.x * s;
  const ty = (size - FIST.h * s) / 2 - FIST.y * s + size * 0.01;
  const r = rounded ? size * 0.22 : 0;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}"><rect width="${size}" height="${size}" rx="${r}" fill="${ORANGE}"/>${group(fist, '#fff', `translate(${tx.toFixed(2)} ${ty.toFixed(2)}) scale(${s.toFixed(5)})`)}</svg>\n`;
}
out('viewer/public/favicon.svg', icon(64, true));

// The horizontal logo, cropped to its ink: colour for light pages, white (the kit's inverse) for the dark viewer.
out('viewer/public/brand/logo.svg', kit('horizontal-color').replace(/viewBox="[^"]*" width="\d+" height="\d+"/, 'viewBox="20 28 518 219"'));
out('viewer/public/brand/logo-inverse.svg', `<svg xmlns="http://www.w3.org/2000/svg" viewBox="430 1540 3500 1280" role="img" aria-label="Ore Wars logo">${group(paths, '#fff')}</svg>\n`);

const browser = await chromium.launch();
const page = await browser.newPage();
async function png(path, svg, w, h = w) {
  await page.setViewportSize({ width: w, height: h });
  await page.setContent(`<style>html,body{margin:0}svg{display:block;width:${w}px;height:${h}px}</style>${svg}`);
  writeFileSync(path, await page.screenshot({ omitBackground: true }));
  console.log(path);
}
await png('viewer/public/apple-touch-icon.png', icon(180, false), 180);
await png('viewer/public/brand/icon-192.png', icon(192, false), 192);
await png('viewer/public/brand/icon-512.png', icon(512, false), 512);
await png('viewer/public/brand/favicon-32.png', icon(32, true), 32);
await browser.close();
