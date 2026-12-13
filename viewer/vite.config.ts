import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  // pngjs is a Node library that src/harness/observe.ts imports for the agents' map images; the viewer uses that
  // file only for FactionView, so the bundle gets a stand-in.
  resolve: { alias: { pngjs: fileURLToPath(new URL('./src/no-pngjs.ts', import.meta.url)) } },
  build: { outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 2000 },
  server: { fs: { allow: ['..'] } },
});
