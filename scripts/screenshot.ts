// Screenshots of the viewer at chosen moments.
// usage: npx tsx scripts/screenshot.ts <replay> <outdir> <name>:<query> ...
import { chromium } from 'playwright';
import { serveViewer } from '../src/cli';
const [replay, outdir, ...shots] = process.argv.slice(2);
const server = await serveViewer(replay, 0);
const port = (server.address() as any).port;
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: Number(process.env.DSF ?? 2) });
page.on('pageerror', (e) => console.log('PAGE ERROR', e));
page.on('console', (m) => { if (m.type() === 'error') console.log('CONSOLE', m.text()); });
for (const s of shots) {
  const [name, query] = s.split(':');
  await page.goto(`http://127.0.0.1:${port}/?${query}`);
  await page.waitForFunction(() => (window as any).__arena?.ready === true);
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${outdir}/${name}.png` });
  console.log('wrote', name);
}
await browser.close(); server.close();
