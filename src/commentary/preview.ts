// Stills of a cut as the viewer draws it, for a commentator that can see: a picture of a shot at its start, middle
// or end, exactly as the recording would show it (graphics, caption and all). The built viewer is served from this
// machine with the replay and the cut as it stands; headless Chromium opens it with the cut's clock in hand
// (`clock=hand`), goes to the moment, waits for it to be drawn, and takes a PNG.
//
//   const p = await Previewer.open(replayBytes, { dist });
//   const png = await p.still(shotsFile, 3, 'middle');
//   await p.close();
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { shotMs, shotStarts, type ShotsFile } from './shots';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const MIME: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json', '.wasm': 'application/wasm' };

export type Moment = 'start' | 'middle' | 'end';
type Playwright = Pick<typeof import('playwright'), 'chromium'>;
type Browser = Awaited<ReturnType<Playwright['chromium']['launch']>>;
type Page = Awaited<ReturnType<Browser['newPage']>>;

export interface PreviewOptions {
  /** A viewer build (a folder with index.html). Left out, one is built for the previewer and thrown away with it. */
  dist?: string;
  /** The picture's size: small enough to be cheap for a model to look at, large enough to read. */
  width?: number; height?: number;
  /** For tests: how Playwright is come by. */
  playwright?: () => Promise<Playwright>;
}

/** Where in a shot a moment is, in milliseconds from the start of the cut. Never the very end, which is the next shot. */
export function momentMs(file: ShotsFile, shot: number, moment: Moment): number {
  const start = shotStarts(file)[shot], length = shotMs(file.shots[shot]);
  return Math.round(start + (moment === 'start' ? Math.min(400, length / 4) : moment === 'middle' ? length / 2 : Math.max(length - 200, (length * 3) / 4)));
}

export class Previewer {
  private loaded = '';

  private constructor(private served: { shots: string }, private server: http.Server, private browser: Browser, private page: Page, private url: string, private tmp: string | null) {}

  static async open(replay: Uint8Array, o: PreviewOptions = {}): Promise<Previewer> {
    let dist = o.dist, tmp: string | null = null;
    if (dist === undefined) {
      tmp = mkdtempSync(join(tmpdir(), 'arena-preview-'));
      dist = join(tmp, 'dist');
      execFileSync('npx', ['vite', 'build', 'viewer', '--logLevel', 'error', '--outDir', dist], { cwd: ROOT, stdio: 'ignore' });
    }
    const base = resolve(dist);
    if (!existsSync(join(base, 'index.html'))) throw new Error(`no viewer build in ${dist}`);
    const holder: { shots: string } = { shots: '' };
    const server = http.createServer((req, res) => {
      const path = (req.url ?? '/').split('?')[0];
      const send = (type: string, body: Uint8Array | string) => { res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' }); res.end(body); };
      if (path === '/replay.gz') return send('application/octet-stream', replay);
      if (path === '/shots.json') return send('application/json', holder.shots);
      const file = resolve(base, '.' + (path === '/' ? '/index.html' : path));
      if (path.includes('\0') || !file.startsWith(base + sep) || !existsSync(file) || !statSync(file).isFile()) { res.writeHead(404); res.end(); return; }
      send(MIME[extname(file)] ?? 'application/octet-stream', readFileSync(file));
    });
    await new Promise<void>((ok, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', () => ok()); });
    const pw = await (o.playwright ?? (() => import('playwright')))();
    const browser = await pw.chromium.launch();
    const page = await (await browser.newContext({ viewport: { width: o.width ?? 960, height: o.height ?? 540 }, deviceScaleFactor: 1 })).newPage();
    return new Previewer(holder, server, browser, page, `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, tmp);
  }

  /** A PNG (or JPEG) of a shot of `file` (from 0) at a moment, as a recording of the cut would show it. */
  async still(file: ShotsFile, shot: number, moment: Moment, type: 'png' | 'jpeg' = 'png'): Promise<Uint8Array> {
    const json = JSON.stringify(file);
    if (json !== this.loaded) {
      this.served.shots = json;
      await this.page.goto(`${this.url}?replay=replay.gz&shots=shots.json&record=wait&clock=hand`);
      await this.page.waitForFunction('window.__cut && (window.__cut.ready || window.__cut.error)', undefined, { timeout: 60_000, polling: 50 });
      const error = await this.page.evaluate('window.__cut.error || ""') as string;
      if (error) throw new Error(`the viewer would not play the cut: ${error}`);
      await this.page.evaluate('window.__cutStart()');
      await this.page.waitForFunction('window.__arena.director.director.playing', undefined, { timeout: 30_000, polling: 50 });
      this.loaded = json;
    }
    const ms = momentMs(file, shot, moment);
    await this.page.evaluate((at) => {
      const d = (window as unknown as { __arena: { director: { director: { seekMs(ms: number): void } } } }).__arena.director.director;
      d.seekMs(at);
    }, ms);
    // Drawn, with any faction's view of that moment worked out (or five seconds, whichever is first): a frame first,
    // so the director has put the viewer on the moment before the view is asked about.
    await this.page.evaluate(() => new Promise<void>((ok) => requestAnimationFrame(() => ok())));
    await this.page.waitForFunction('window.__arena.director.viewSettled()', undefined, { timeout: 5_000, polling: 50 }).catch(() => {});
    await this.page.evaluate(() => new Promise<void>((ok) => requestAnimationFrame(() => requestAnimationFrame(() => ok()))));
    return new Uint8Array(await this.page.screenshot(type === 'jpeg' ? { type, quality: 82 } : { type }));
  }

  async close(): Promise<void> {
    await this.browser.close().catch(() => {});
    this.server.close();
    if (this.tmp) rmSync(this.tmp, { recursive: true, force: true });
  }
}
