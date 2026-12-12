// An animation of part of a replay, rendered from the viewer frame by frame.
// usage: npx tsx scripts/clip.ts <replay> <out.gif|out.mp4> from=<tick> to=<tick> [x= y= zoom=] [select=<unit id>]
//        [step=1] (ticks per frame)  [fps=20]  [width=960] (output width in pixels)
// Needs ffmpeg on the path.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { serveViewer } from '../src/cli';

const [replay, outFile, ...rest] = process.argv.slice(2);
const o = Object.fromEntries(rest.map((a) => a.split('=') as [string, string]));
const from = Number(o.from ?? 0), to = Number(o.to), step = Number(o.step ?? 1), fps = Number(o.fps ?? 20), width = Number(o.width ?? 960);
if (!replay || !outFile || !Number.isFinite(to)) { console.error('usage: clip.ts <replay> <out.gif|out.mp4> from=<tick> to=<tick> [x= y= zoom=] [select=] [step=] [fps=] [width=]'); process.exit(2); }

const server = await serveViewer(replay, 0);
const port = (server.address() as { port: number }).port;
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
const query = new URLSearchParams({ t: String(from), ...(o.x ? { x: o.x, y: o.y, zoom: o.zoom ?? '2' } : {}), ...(o.select ? { select: o.select } : {}) });
await page.goto(`http://127.0.0.1:${port}/?${query}`);
await page.waitForFunction(() => (window as any).__arena?.ready === true);
await page.waitForTimeout(300);

const dir = mkdtempSync(join(tmpdir(), 'clip-'));
let n = 0;
for (let t = from; t <= to; t += step) {
  await page.evaluate((tick) => new Promise<void>((done) => {
    (window as any).__arena.controller.goTo(tick);
    requestAnimationFrame(() => requestAnimationFrame(() => done()));
  }), t);
  await page.screenshot({ path: join(dir, `f${String(n++).padStart(5, '0')}.png`) });
}
await browser.close(); server.close();

const input = ['-y', '-loglevel', 'error', '-framerate', String(fps), '-i', join(dir, 'f%05d.png')];
if (outFile.endsWith('.gif'))
  execFileSync('ffmpeg', [...input, '-vf', `scale=${width}:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle`, outFile]);
else
  execFileSync('ffmpeg', [...input, '-vf', `scale=${width}:-2:flags=lanczos`, '-pix_fmt', 'yuv420p', '-crf', '20', outFile]);
rmSync(dir, { recursive: true, force: true });
console.log(`wrote ${outFile}: ${n} frames, ticks ${from}..${to}`);
