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

// The one-line logo (fist and both words in a row), cropped to its ink plus room for its rough edge: the site's logo
// wherever there is width for it, on the light pages and on the dark viewer bar alike.
out('viewer/public/brand/logo.svg', kit('line-color').replace(/viewBox="[^"]*" width="\d+" height="\d+"/, 'viewBox="200 1650 3960 925"'));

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
// The link preview (Open Graph, 1200x630): the one-line logo on the brand's warm black, the site's question under it.
const archivo = `data:font/woff2;base64,${readFileSync('node_modules/@fontsource/archivo/files/archivo-latin-800-normal.woff2').toString('base64')}`;
const line = readFileSync('viewer/public/brand/logo.svg', 'utf8');
await page.setViewportSize({ width: 1200, height: 630 });
await page.setContent(`<style>@font-face{font-family:A;src:url(${archivo})}html,body{margin:0}
  body{width:1200px;height:630px;background:#1A1410;display:flex;flex-direction:column;justify-content:center;gap:44px;padding:0 96px;box-sizing:border-box}
  svg{display:block;width:760px;height:auto}h1{font:800 60px/1.05 A,sans-serif;letter-spacing:-0.02em;color:#FAFAF8;margin:0}
  mark{background:#FFC107;color:#1A1410;padding:0 8px;white-space:nowrap}</style>
  ${line}<h1>Which AI builds the best <mark>robot army</mark>?</h1>`);
await page.evaluate(() => document.fonts.ready);
writeFileSync('viewer/public/brand/share.png', await page.screenshot({ type: 'png' }));
console.log('viewer/public/brand/share.png');
await browser.close();
