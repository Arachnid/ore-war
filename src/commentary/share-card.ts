// A match's share card: the picture a link to its page shows in chats and feeds (Open Graph image). The poster
// (poster.ts) with the result over it, so the preview says who beat whom before anyone reads the words under it:
// the site's logo, the winner's name in its colour, "beat", the loser's, and the site's address.
//
// The card is an HTML page, drawn by Chromium in the render service at the poster's size. Everything it needs is
// inside it (poster, logo and fonts as data: addresses), so it fetches nothing. Names are a model's label (the
// site's own words), quoted as text.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FACTION_COLOURS } from '../palette';
import { tidyModelId } from '../model-name';
import { POSTER } from './poster';

export interface CardSide { label: string; colour: string; place: number | null }
export interface CardInput {
  /** The poster, a JPEG. */
  poster: Uint8Array;
  sides: CardSide[];
  /** The line along the foot: the site's address and what the match was. */
  foot: string;
}
export interface CardAssets { logoSvg: string; display: Uint8Array; mono: Uint8Array }

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const dataUrl = (type: string, bytes: Uint8Array | string): string => `data:${type};base64,${Buffer.from(bytes).toString('base64')}`;
const hex = (n: number): string => `#${n.toString(16).padStart(6, '0')}`;

/** Who to name, and how: winners over the rest ("beat"), or everyone ("drew"); for a match with no result yet, "v". */
export function cardLines(sides: readonly CardSide[]): { top: CardSide[]; word: string; bottom: CardSide[] } {
  if (sides.some((s) => s.place === null) || sides.length < 2) return { top: sides.slice(0, 1), word: 'v', bottom: sides.slice(1) };
  const won = sides.filter((s) => s.place === 0), rest = sides.filter((s) => s.place !== 0);
  return rest.length ? { top: won, word: 'beat', bottom: rest } : { top: sides.slice(0, 1), word: 'drew with', bottom: sides.slice(1) };
}

/** The card as a page of POSTER's size. */
export function cardHtml(o: CardInput, a: CardAssets): string {
  const { top, word, bottom } = cardLines(o.sides);
  const names = (list: CardSide[], cls: string) => `<div class="names ${cls}">${list.map((s) => `<span class="name" style="--c:${esc(s.colour)}">${esc(s.label)}</span>`).join('<span class="amp">&amp;</span>')}</div>`;
  return `<!doctype html><html><head><meta charset="utf-8"><style>
@font-face { font-family: Display; src: url(${dataUrl('font/woff2', a.display)}) format('woff2'); font-weight: 800; }
@font-face { font-family: Mono; src: url(${dataUrl('font/woff2', a.mono)}) format('woff2'); font-weight: 600; }
html, body { margin: 0; width: ${POSTER.width}px; height: ${POSTER.height}px; overflow: hidden; background: #1a1410; }
.card { position: relative; width: 100%; height: 100%; background: url(${dataUrl('image/jpeg', o.poster)}) center / cover; }
.shade { position: absolute; inset: 0; background: linear-gradient(180deg, rgba(26,20,16,.55) 0, rgba(26,20,16,0) 22%, rgba(26,20,16,0) 34%, rgba(26,20,16,.86) 66%, rgba(26,20,16,.96) 100%); }
.badge { position: absolute; left: 36px; top: 30px; padding: 12px 18px; background: rgba(26,20,16,.85); border-radius: 6px; line-height: 0; }
.logo { height: 46px; }
.text { position: absolute; left: 48px; right: 48px; bottom: 36px; color: #fff; }
.names { display: flex; align-items: baseline; gap: 18px; white-space: nowrap; }
.name { font: 800 76px/1.02 Display, sans-serif; letter-spacing: -1px; padding-left: 20px; border-left: 12px solid var(--c); }
.bottom .name { font-size: 60px; color: rgba(255,255,255,.88); }
.amp { font: 600 34px Mono, monospace; color: rgba(255,255,255,.7); }
.word { font: 600 30px/1 Mono, monospace; text-transform: uppercase; letter-spacing: 3px; color: #ffc107; margin: 12px 0 10px 32px; }
.foot { font: 600 22px/1 Mono, monospace; text-transform: uppercase; letter-spacing: 2px; color: rgba(255,255,255,.72); margin-top: 22px; }
</style></head><body><div class="card"><div class="shade"></div>
<div class="badge"><img class="logo" src="${dataUrl('image/svg+xml', a.logoSvg)}" alt=""></div>
<div class="text">${names(top, 'top')}<div class="word">${esc(word)}</div>${names(bottom, 'bottom')}<div class="foot">${esc(o.foot)}</div></div>
</div><script>
// Long names shrink to fit the width: called once the fonts are in.
window.fit = () => {
  for (const row of document.querySelectorAll('.names')) {
    const names = row.querySelectorAll('.name');
    let size = parseFloat(getComputedStyle(names[0]).fontSize);
    while (row.scrollWidth > row.clientWidth && size > 28) { size -= 2; for (const n of names) n.style.fontSize = size + 'px'; }
  }
};
</script></body></html>`;
}

/** The card's sides from a match's factions and the players' labels: a label, else the model's tidied id. */
export function cardSides(factions: readonly { name: string; model?: string | null; place?: number | null }[], labels: ReadonlyMap<string, string>): CardSide[] {
  return factions.map((f, i) => ({
    label: !f.model || f.model === 'scripted' ? String(f.name) : labels.get(f.model) ?? tidyModelId(f.model),
    colour: hex(FACTION_COLOURS[i % FACTION_COLOURS.length]),
    place: typeof f.place === 'number' ? f.place : null,
  }));
}

/** The logo and the fonts, from the repository (or the image built from it). */
export function cardAssets(root: string): CardAssets {
  const font = (pkg: string, file: string) => {
    const p = join(root, 'node_modules/@fontsource', pkg, 'files', file);
    if (!existsSync(p)) throw new Error(`the card's font is missing: ${p}`);
    return new Uint8Array(readFileSync(p));
  };
  return {
    logoSvg: readFileSync(join(root, 'viewer/public/brand/logo.svg'), 'utf8'),
    display: font('archivo', 'archivo-latin-800-normal.woff2'),
    mono: font('ibm-plex-mono', 'ibm-plex-mono-latin-600-normal.woff2'),
  };
}

/** Draw the card in Chromium: a JPEG of POSTER's size. */
export async function drawCard(html: string, playwright: () => Promise<Pick<typeof import('playwright'), 'chromium'>> = () => import('playwright')): Promise<Uint8Array> {
  const browser = await (await playwright()).chromium.launch();
  try {
    const page = await (await browser.newContext({ viewport: { ...POSTER }, deviceScaleFactor: 1 })).newPage();
    // Nothing leaves the page: everything it shows is in it.
    await page.route('**/*', (route) => (route.request().url().startsWith('data:') ? route.continue() : route.abort()));
    await page.setContent(html, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready.then(() => (window as unknown as { fit(): void }).fit()));
    return new Uint8Array(await page.screenshot({ type: 'jpeg', quality: 86 }));
  } finally {
    await browser.close().catch(() => {});
  }
}
