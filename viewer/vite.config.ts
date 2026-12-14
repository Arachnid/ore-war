import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import { RULES } from '../src/config';
import { EXAMPLES } from '../src/harness/examples';
import { gameRules, outcomeRules } from '../src/harness/prompt';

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

/** What /how and /rules show of the game as the agents are told it: the rulebook text every player reads (the same
 *  function makes their prompt, so the two cannot drift) and one example bot's program. */
export function rulesFile(): string {
  const miner = EXAMPLES.find((e) => e.name === 'miner')!;
  return JSON.stringify({ rules: `${outcomeRules(RULES)}\n\n${gameRules(RULES)}`, example: { name: miner.name, about: miner.about, parts: miner.parts, source: miner.source } });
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

/** The page's own files linked from the root (`/assets/x`) rather than beside it (`./assets/x`). */
export function rootLinks(html: string): string {
  return html.replace(/(src|href)="\.\//g, '$1="/');
}

/** 404.html answers any missing address, however deep, so its own files are linked from the root, not relative to it. */
function rootedNotFoundPlugin(): Plugin {
  return {
    name: 'ore-war-rooted-404',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const page = bundle['404.html'];
      if (page?.type === 'asset' && typeof page.source === 'string') page.source = rootLinks(page.source);
    },
  };
}

export default defineConfig({
  base: './',
  // pngjs is a Node library that src/harness/observe.ts imports for the agents' map images; the viewer uses that
  // file only for FactionView, so the bundle gets a stand-in.
  resolve: { alias: { pngjs: here('./src/no-pngjs.ts') } },
  plugins: [mapsIndexPlugin(), rulesPlugin(), rootedNotFoundPlugin()],
  build: {
    outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 2000,
    // The pages: the viewer (index.html), the standings (home.html, served at /), the matches (served at /matches),
    // one match's report (served at /match?id=), one model (served at /models?name=), how it works (/how), the rulebook (/rules), a side's code (/code) and the admin pages.
    rollupOptions: { input: { index: here('./index.html'), home: here('./home.html'), matches: here('./matches.html'), match: here('./match.html'), admin: here('./admin.html'), 'admin-models': here('./admin-models.html'), series: here('./series.html'), models: here('./models.html'), how: here('./how.html'), rules: here('./rules.html'), 'admin-new': here('./admin-new.html'), '404': here('./404.html'), code: here('./code.html') } },
  },
  server: { fs: { allow: ['..'] } },
});
