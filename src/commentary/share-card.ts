// A match's share card: the picture a link to its page shows in chats and feeds (Open Graph image), in the match of
// the day's fight-card look. The data (tagline, sides, robots, Won/Lost, standings) is gathered here; the card is a
// page of the viewer build (viewer/card.html, card.ts), drawn by Chromium at the poster's size with the poster beside
// it. The page fetches only from the little server here: its data, the poster and the build's own files.
import { existsSync, readFileSync, statSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, resolve, sep } from 'node:path';
import type { Fleet } from '../harness/repo';
import { FACTION_COLOURS } from '../palette';
import { tidyModelId } from '../model-name';
import type { MatchInfo } from '../server/api';
import type { ModelRating } from '../server/ratings';
import { sideOutcome, standingText } from '../../viewer/src/app/versus';
import type { CardData } from '../../viewer/src/app/card';
import { POSTER } from './poster';

const MIME: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff', '.jpg': 'image/jpeg' };

/** What the site says, for the card: labels by model, fleets by model, the standings. Any may be missing. */
export interface CardFacts {
  labels: ReadonlyMap<string, string>;
  fleets: ReadonlyMap<string, Fleet | null>;
  ratings: { models: ModelRating[]; unranked: ModelRating[] } | null;
}

/** The result in words, for a card with no tagline: "A beat B", "A drew with B", "A v B". */
export function resultHeadline(names: readonly string[], outcomes: readonly string[]): string {
  if (outcomes.every((o) => o === 'Drew')) return `${names.join(' drew with ')}`;
  const won = names.filter((_, i) => outcomes[i] === 'Won'), lost = names.filter((_, i) => outcomes[i] === 'Lost');
  return won.length && lost.length ? `${won.join(' and ')} beat ${lost.join(' and ')}` : names.join(' v ');
}

/** The card's data for a match: its tagline (the commentary's, else the interest call's; else the result), and each side as the fight card shows it. */
export function cardData(info: Pick<MatchInfo, 'factions' | 'ticks' | 'rated'> & Partial<Pick<MatchInfo, 'commentary' | 'interest'>>, facts: CardFacts): CardData {
  const places = info.factions.map((f) => f.place);
  const sides = info.factions.map((f, i) => {
    const model = f.model && f.model !== 'scripted' ? String(f.model) : null;
    return {
      label: model ? facts.labels.get(model) ?? tidyModelId(model) : String(f.name),
      colour: FACTION_COLOURS[i % FACTION_COLOURS.length],
      outcome: sideOutcome(f.place, places),
      rank: model && facts.ratings ? standingText(model, facts.ratings.models, facts.ratings.unranked) : '',
      fleet: model ? facts.fleets.get(model) ?? null : null,
    };
  });
  const seconds = Math.floor(Number(info.ticks) / 10); // as matchClock tells it
  const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  // The commentator's tagline; else the interest call's, written for every finished match.
  const tagline = String(info.commentary?.tagline || info.interest?.tagline || '').trim();
  return {
    headline: tagline || resultHeadline(sides.map((s) => s.label), sides.map((s) => s.outcome)),
    foot: ['orewars.ai', `${clock} match`, info.rated ? 'rated' : ''].filter(Boolean).join(' · '),
    sides,
  };
}

/** Draw the card in Chromium from the viewer build at `dist`: a JPEG of POSTER's size. */
export async function drawCard(dist: string, poster: Uint8Array, data: CardData, playwright: () => Promise<Pick<typeof import('playwright'), 'chromium'>> = () => import('playwright')): Promise<Uint8Array> {
  const base = resolve(dist);
  if (!existsSync(join(base, 'card.html'))) throw new Error(`no card page in the viewer build at ${dist}`);
  const json = JSON.stringify(data);
  const server = http.createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0];
    const send = (type: string, body: Uint8Array | string) => { res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' }); res.end(body); };
    if (path === '/card.json') return send('application/json', json);
    if (path === '/poster.jpg') return send('image/jpeg', poster);
    const file = resolve(base, '.' + (path === '/' ? '/card.html' : path));
    if (path.includes('\0') || !file.startsWith(base + sep) || !existsSync(file) || !statSync(file).isFile()) { res.writeHead(404); res.end(); return; }
    send(MIME[extname(file)] ?? 'application/octet-stream', readFileSync(file));
  });
  await new Promise<void>((ok, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', () => ok()); });
  const browser = await (await playwright()).chromium.launch();
  try {
    const page = await (await browser.newContext({ viewport: { ...POSTER }, deviceScaleFactor: 1 })).newPage();
    await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/card.html`);
    await page.waitForFunction('window.__cardReady || window.__cardError', undefined, { timeout: 30_000, polling: 50 });
    const error = await page.evaluate('window.__cardError || ""') as string;
    if (error) throw new Error(`the card page failed: ${error}`);
    return new Uint8Array(await page.screenshot({ type: 'jpeg', quality: 88 }));
  } finally {
    await browser.close().catch(() => {});
    server.close();
  }
}
