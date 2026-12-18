import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import { RULES } from '../src/config';
import { EXAMPLES } from '../src/harness/examples';
import { setupRulebook } from '../src/harness/prompt';
import { drawLook, toPng, type Sprite } from '../src/look/raster';
import { ICONS, ICON_LIVERY, ICON_TEAM, SAMPLE_BOTS } from './src/app/icon-looks';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

/** Every map in maps/, in one file the setup page reads: `{ maps: [...] }`, sorted by name. */
export function mapsIndex(dir = here('../maps')): string {
  const maps = readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'index.json').sort().map((f) => JSON.parse(readFileSync(`${dir}/${f}`, 'utf8')));
  return JSON.stringify({ maps });
}

/** Serves maps/index.json while developing and writes it into the build. */
function mapsIndexPlugin(): Plugin {
  return {
    name: 'ore-war-maps-index',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if ((req.url ?? '').split('?')[0] !== '/maps/index.json') return next();
        res.setHeader('content-type', 'application/json');
        res.end(mapsIndex());
      });
    },
    generateBundle() { this.emitFile({ type: 'asset', fileName: 'maps/index.json', source: mapsIndex() }); },
  };
}

/** What /how and /rules show of the game as the agents are told it: the whole rulebook a player is sent before its
 *  first match (setupRulebook makes their prompt too, so the two cannot drift) and one example bot's program. */
export function rulesFile(): string {
  const miner = EXAMPLES.find((e) => e.name === 'miner')!;
  return JSON.stringify({ rules: setupRulebook(), example: { name: miner.name, about: miner.about, parts: miner.parts, source: miner.source } });
}

/** Serves rules.json while developing and writes it into the build. */
function rulesPlugin(): Plugin {
  return {
    name: 'ore-war-rules',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if ((req.url ?? '').split('?')[0] !== '/rules.json') return next();
        res.setHeader('content-type', 'application/json');
        res.end(rulesFile());
      });
    },
    generateBundle() { this.emitFile({ type: 'asset', fileName: 'rules.json', source: rulesFile() }); },
  };
}

/** A picture cut to what is drawn in it, so icons of different shapes fill the same box. */
export function trim(s: Sprite, pad = 2): Sprite {
  let x0 = s.width, y0 = s.height, x1 = -1, y1 = -1;
  for (let y = 0; y < s.height; y++) for (let x = 0; x < s.width; x++) if (s.rgba[(y * s.width + x) * 4 + 3] > 0) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  if (x1 < 0) return s;
  const width = x1 - x0 + 1 + pad * 2, height = y1 - y0 + 1 + pad * 2, rgba = new Uint8Array(width * height * 4);
  for (let y = y0; y <= y1; y++) rgba.set(s.rgba.subarray((y * s.width + x0) * 4, (y * s.width + x1 + 1) * 4), ((y - y0 + pad) * width + pad) * 4);
  return { width, height, rgba };
}

/** The site's voxel icons and sample robots as pictures, by file name under /icons/: drawn at twice the size they are shown. */
export function iconFiles(cell = 96): Record<string, Uint8Array> {
  const out: Record<string, Uint8Array> = {};
  for (const [name, i] of Object.entries({ ...ICONS, ...SAMPLE_BOTS })) {
    out[`${name}.png`] = toPng(trim(drawLook(i.look, i.livery ?? ICON_LIVERY, i.team ?? ICON_TEAM, { cell, heading: (-3 * Math.PI) / 4 })));
  }
  return out;
}

/** Serves the icons while developing and writes them into the build. */
function iconsPlugin(): Plugin {
  let files: Record<string, Uint8Array> | null = null;
  const all = () => (files ??= iconFiles());
  return {
    name: 'ore-war-icons',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const m = /^\/icons\/([\w-]+\.png)$/.exec((req.url ?? '').split('?')[0]);
        const file = m && all()[m[1]];
        if (!file) return next();
        res.setHeader('content-type', 'image/png');
        res.end(Buffer.from(file));
      });
    },
    generateBundle() { for (const [name, source] of Object.entries(all())) this.emitFile({ type: 'asset', fileName: `icons/${name}`, source }); },
  };
}

/** The page's own files linked from the root (`/assets/x`) rather than beside it (`./assets/x`). */
export function rootLinks(html: string): string {
  return html.replace(/(src|href)="\.\//g, '$1="/');
}

/** Pages are served at paths of any depth (404.html at any missing address, code.html at /m/<id>/code/<side>/...,
 *  models.html at /models/<a>/<b>), so every page links its own files from the root, not relative to it. */
function rootedPagesPlugin(): Plugin {
  return {
    name: 'ore-war-rooted-pages',
    enforce: 'post',
    generateBundle(_options, bundle) {
      for (const page of Object.values(bundle)) if (page.type === 'asset' && page.fileName.endsWith('.html') && typeof page.source === 'string') page.source = rootLinks(page.source);
    },
  };
}

export default defineConfig({
  base: './',
  // pngjs is a Node library that src/harness/observe.ts imports for the agents' map images; the viewer uses that
  // file only for FactionView, so the bundle gets a stand-in.
  resolve: { alias: { pngjs: here('./src/no-pngjs.ts') } },
  plugins: [mapsIndexPlugin(), rulesPlugin(), iconsPlugin(), rootedPagesPlugin()],
  build: {
    outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 2000,
    // The pages: the viewer (index.html), the standings (home.html, served at /), the matches (served at /matches),
    // one match's page (served at /m/<id>), one model (/models/<name>), one series (/series/<id>), how it works (/how), the rulebook (/rules), a side's code (/m/<id>/code/...), a challenge between two teams (/c/<code>) and the admin pages: see src/pages.ts.
    rollupOptions: { input: { index: here('./index.html'), home: here('./home.html'), matches: here('./matches.html'), match: here('./match.html'), admin: here('./admin.html'), 'admin-models': here('./admin-models.html'), series: here('./series.html'), tournaments: here('./tournaments.html'), tournament: here('./tournament.html'), models: here('./models.html'), how: here('./how.html'), rules: here('./rules.html'), data: here('./data.html'), 'admin-new': here('./admin-new.html'), 'admin-tournaments': here('./admin-tournaments.html'), '404': here('./404.html'), code: here('./code.html'), card: here('./card.html'), challenge: here('./challenge.html'), ladder: here('./ladder.html'), kit: here('./kit.html'), 'blog/cloudflare': here('./blog/cloudflare.html') } },
  },
  server: { fs: { allow: ['..'] } },
});
