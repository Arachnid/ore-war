import { RULES } from '../src/config';
// Shots at trees in the built viewer: the turret turns to the tree it shot, as it does to a unit.
import { mkdtempSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { serveViewer } from '../src/cli';
import { loadMap } from '../src/sim/map';
import { Match } from '../src/sim/sim';
import type { Command, MapFile } from '../src/sim/types';
import { ReplayWriter, packLines } from '../src/replay/writer';
import { MatchRecorder } from '../src/replay/record';
import { viewerDist } from './viewer-build';
import { BASIC, open, wasmOf } from './helpers';

// Bots that wander and shoot the cell east of them, then the one north: some hit trees, some fell them.
const LUMBER = `export function tick(): void { fireAt(posX() + 1, posY()); fireAt(posX(), posY() - 1); move(random() & 3); }`;
const rows = open(24, 16).map((r, y) => (y >= 2 && y <= 13 ? r.slice(0, 6) + '^^^^' + r.slice(10, 14) + '^^^^' + r.slice(18) : r));
const MAP: MapFile = { name: 'woods', width: 24, height: 16, rows, deposits: [], sites: [{ x: 2, y: 3 }, { x: 21, y: 12 }] };

let server: Server, browser: Browser, page: Page;
const errors: string[] = [];

beforeAll(async () => {
  const m = new Match({ map: loadMap(MAP, 2), seed: 7, factions: [{ name: 'a', site: 0 }, { name: 'b', site: 1 }], rules: { base: { ...RULES.base, startCrystal: 200 } } });
  const w = new ReplayWriter(), r = new MatchRecorder(w, m);
  r.header(MAP, 7, [{ name: 'a', site: 0, model: 'scripted' }, { name: 'b', site: 1, model: 'scripted' }]);
  const wasm = await wasmOf(LUMBER);
  for (const f of [0, 1]) r.design(m.registerDesign({ faction: f, name: 'lumber', kind: 'bot', parts: { ...BASIC, weapon: 2, battery: 3, plant: 3 }, source: LUMBER, wasm }));
  const cmds: Command[] = [0, 1].flatMap((f) => [1, 2, 3, 4].map((): Command => ({ t: 'build', faction: f, designId: f })));
  r.commands(cmds); m.apply(cmds);
  for (let i = 0; i < 200; i++) r.tick(m.tick());
  r.end();
  const file = join(mkdtempSync(join(tmpdir(), 'arena-chops-')), 'woods.replay.gz');
  writeFileSync(file, packLines(w.lines()));
  server = await serveViewer(file, 0, viewerDist());
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
  page.on('console', (msg) => { if (msg.type() === 'error') errors.push(msg.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
  await page.waitForFunction(() => (window as any).__arena?.ready === true);
}, 120_000);

afterAll(async () => { await browser?.close(); server?.close(); });

const arena = <T>(body: string) => page.evaluate(`(() => { const a = window.__arena; ${body} })()`) as Promise<T>;
const apart = (x: number, y: number) => Math.abs(((x - y + 540) % 360) - 180);

describe('shots at trees in the viewer', () => {
  it('a turret turns to the tree it shot, in the truth and in its own faction\'s view', async () => {
    await arena(`a.controller.pause(); a.controller.select(null);`);
    // The first shot at a tree from a bot still there, at a tree not straight ahead of it (so that aiming shows).
    const chop = await arena<{ frame: number; from: number; faction: number; bearing: number } | null>(`
      const m = a.model;
      for (let f = 1; f < m.length - 1; f++) for (const [from, x, y] of m.frame(f).chops ?? []) {
        const u = m.unit(f, from);
        if (!u) continue;
        const bearing = ((Math.atan2(x - u.x, u.y - y) * 180 / Math.PI) + 360) % 360;
        if (Math.abs(((bearing - u.facing * 90 + 540) % 360) - 180) < 30) continue;
        return { frame: f, from, faction: u.faction, bearing };
      }
      return null;`);
    expect(chop).not.toBeNull();
    for (const view of ['truth', String(chop!.faction)]) {
      await arena(`a.controller.setView(${JSON.stringify(view === 'truth' ? 'truth' : Number(view))}); a.controller.goTo(${chop!.frame});`);
      await page.waitForTimeout(250);
      expect(apart((await arena<number>(`return a.scene.aimOf(${chop!.from});`))!, chop!.bearing), view).toBeLessThan(0.01);
    }
  });

  it('logs no errors', () => { expect(errors).toEqual([]); });
});
