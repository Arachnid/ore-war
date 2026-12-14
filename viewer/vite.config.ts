import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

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

export default defineConfig({
  base: './',
  // pngjs is a Node library that src/harness/observe.ts imports for the agents' map images; the viewer uses that
  // file only for FactionView, so the bundle gets a stand-in.
  resolve: { alias: { pngjs: here('./src/no-pngjs.ts') } },
  plugins: [mapsIndexPlugin()],
  build: {
    outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 2000,
    // Six pages: the viewer (index.html), the standings (home.html, served at /), the matches (served at /matches),
    // one match's report (served at /match?id=), one model (served at /models?name=) and the setup form (served at /new).
    rollupOptions: { input: { index: here('./index.html'), home: here('./home.html'), matches: here('./matches.html'), match: here('./match.html'), admin: here('./admin.html'), 'admin-models': here('./admin-models.html'), series: here('./series.html'), models: here('./models.html'), 'admin-new': here('./admin-new.html') } },
  },
  server: { fs: { allow: ['..'] } },
});
