// The map: terrain, deposits, wrecks, units and what they are doing, at the controller's playback position.
// Draws the true state of the match, or (controller.state.view) the match as one faction knew it: fog over the
// cells off its map, the ground out of its sight dimmed, only what its base and linked bots can see drawn live,
// its own bots out of contact as grey ghosts where it last knew them, and deposits with the amounts it last saw.
import { Application, Container, Graphics, Sprite, Text } from 'pixi.js';
import { COLOURS } from '../../src/palette';
import { ZOOM_MAX, ZOOM_MIN, type Controller } from './controller';
import type { ReplayModel, UnitView } from './model';
import type { FactionSight } from './resim-client';
import { SightFeed, type SightNow } from './sight';
import { CELL, Sprites, classOf } from './sprites';

const GROUND = 0x2b3038, GRID = 0x242930, ROCK = 0x59616b, ROCK_TOP = 0x78828e, ROCK_SHADE = 0x16191d;
const WATER = 0x1f4f7a, WATER_LIGHT = 0x3a78ad, SHORE = 0x4a6f8c;
const PULSE_TICKS = 6, BLAST_TICKS = 8, SHOT_TICKS = 1.5;
const FOG = 0x06080a, FOG_UNKNOWN = 0.94, FOG_UNSEEN = 0.55, GHOST = 0x9aa5b4;

interface GhostSprite { box: Container; label: Text; x: number; y: number }
/** What the map is drawing, as data: for tests and scripts. */
export interface Drawn {
  view: 'truth' | number; fog: boolean; waiting: boolean; lag: number;
  units: number[]; hiddenUnits: number[]; wrecks: number[];
  ghosts: { id: number; x: number; y: number }[];
  deposits: { x: number; y: number; amount: number; remembered: boolean }[];
  /** Radio rings drawn at the last frame drawn, by sender; and bearings heard by the viewing faction's base. */
  pulses: number[]; heard: number;
}
interface UnitSprite { box: Container; turn: Container; hull: Sprite; label: Text | null; view: UnitView }

function hash(x: number, y: number): number {
  let h = (x * 374761393 + y * 668265263) | 0;
  h = (h ^ (h >>> 13)) * 1274126177;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function shade(colour: number, by: number): number {
  const ch = (s: number) => Math.max(0, Math.min(255, ((colour >> s) & 255) + by));
  return (ch(16) << 16) | (ch(8) << 8) | ch(0);
}
function healthColour(frac: number): number { return frac > 0.6 ? 0x4ade80 : frac > 0.3 ? 0xfacc15 : 0xf87171; }

export class Scene {
  readonly app = new Application();
  private world = new Container();
  private fog = new Graphics();   // over the ground, under everything else; only in a faction's view
  private depositLayer = new Container();
  private ghostLayer = new Container();
  private ghosts = new Map<number, GhostSprite>();
  private applied: { faction: number | null; sight: FactionSight | null } = { faction: null, sight: null };
  private seen: SightNow = { faction: null, sight: null, lag: 0, waiting: false, error: null };
  private depositAmounts: { amount: number; remembered: boolean }[] = [];
  private pulsesDrawn: number[] = [];
  private heardDrawn = 0;
  private under = new Graphics(); // rings and pulses, under the units
  private wreckLayer = new Container();
  private unitLayer = new Container();
  private over = new Graphics();  // bars, shots and selection, over the units
  private sprites!: Sprites;
  private units = new Map<number, UnitSprite>();
  private wrecks = new Map<number, Sprite>();
  private deposits: Sprite[] = [];
  private shown = -1;
  private next = new Map<number, number[]>();
  private canvas!: HTMLCanvasElement;

  constructor(private model: ReplayModel, private ctl: Controller, readonly sight: SightFeed = new SightFeed(ctl)) {}

  async init(canvas: HTMLCanvasElement, host: HTMLElement): Promise<void> {
    this.canvas = canvas;
    await this.app.init({
      canvas, resizeTo: host, background: 0x0e1013, antialias: true, preference: 'webgl',
      resolution: Math.min(2, window.devicePixelRatio || 1), autoDensity: true,
    });
    this.sprites = new Sprites(this.app.renderer);
    this.fog.label = 'fog';
    this.fog.visible = false;
    this.world.addChild(this.terrain(), this.fog, this.depositLayer, this.under, this.ghostLayer, this.wreckLayer, this.unitLayer, this.over);
    this.app.stage.addChild(this.world);
    for (const d of this.model.map.deposits) {
      const s = new Sprite(d.kind === 'ore' ? this.sprites.ore() : this.sprites.crystal());
      s.anchor.set(0.5);
      s.position.set((d.x + 0.5) * CELL, (d.y + 0.5) * CELL);
      this.deposits.push(s);
      this.depositLayer.addChild(s);
    }
    this.pointer();
    this.app.ticker.add((t) => { this.ctl.advance(t.deltaMS); this.draw(); });
  }

  /** The zoom at which the whole map fits the view. */
  fitZoom(): number {
    const { width, height } = this.app.screen;
    return Math.min(width / (this.model.map.width * CELL), height / (this.model.map.height * CELL)) * 0.96;
  }

  /** Where the centre of a map cell is on the page, in CSS pixels. */
  screenOf(x: number, y: number): { x: number; y: number } {
    const r = this.canvas.getBoundingClientRect(), c = this.ctl.state.camera;
    return { x: r.left + r.width / 2 + (x + 0.5 - c.x) * CELL * c.zoom, y: r.top + r.height / 2 + (y + 0.5 - c.y) * CELL * c.zoom };
  }
  /** The map position (in cells, with fraction) under a point on the page. */
  cellAt(px: number, py: number): { x: number; y: number } {
    const r = this.canvas.getBoundingClientRect(), c = this.ctl.state.camera;
    return { x: c.x + (px - r.left - r.width / 2) / (CELL * c.zoom), y: c.y + (py - r.top - r.height / 2) / (CELL * c.zoom) };
  }

  private terrain(): Graphics {
    const g = new Graphics(), m = this.model.map;
    g.rect(-6, -6, m.width * CELL + 12, m.height * CELL + 12).fill(ROCK_SHADE);
    for (let y = 0; y < m.height; y++) for (let x = 0; x < m.width; x++)
      g.rect(x * CELL, y * CELL, CELL, CELL).fill(shade(GROUND, Math.round((hash(x, y) - 0.5) * 10)));
    for (let x = 0; x <= m.width; x++) g.rect(x * CELL - 0.5, 0, 1, m.height * CELL).fill({ color: GRID, alpha: 0.6 });
    for (let y = 0; y <= m.height; y++) g.rect(0, y * CELL - 0.5, m.width * CELL, 1).fill({ color: GRID, alpha: 0.6 });
    // Water: flat and darker than the ground, with a pale edge where it meets land and a few ripples.
    const wet = (x: number, y: number) => x >= 0 && y >= 0 && x < m.width && y < m.height && m.rows[y][x] === '~';
    for (let y = 0; y < m.height; y++) for (let x = 0; x < m.width; x++) {
      if (!wet(x, y)) continue;
      const px = x * CELL, py = y * CELL;
      g.rect(px, py, CELL, CELL).fill(shade(WATER, Math.round((hash(x + 7, y + 3) - 0.5) * 8)));
      if (hash(x + 31, y + 17) > 0.55) g.rect(px + CELL * 0.2, py + CELL * (0.3 + 0.4 * hash(x, y + 5)), CELL * 0.35, 1.5).fill({ color: WATER_LIGHT, alpha: 0.5 });
      const land = (cx: number, cy: number) => cx >= 0 && cy >= 0 && cx < m.width && cy < m.height && !wet(cx, cy);
      if (land(x, y - 1)) g.rect(px, py, CELL, 2).fill({ color: SHORE, alpha: 0.8 });
      if (land(x - 1, y)) g.rect(px, py, 2, CELL).fill({ color: SHORE, alpha: 0.8 });
      if (land(x, y + 1)) g.rect(px, py + CELL - 2, CELL, 2).fill({ color: SHORE, alpha: 0.8 });
      if (land(x + 1, y)) g.rect(px + CELL - 2, py, 2, CELL).fill({ color: SHORE, alpha: 0.8 });
    }
    const wall = (x: number, y: number) => x >= 0 && y >= 0 && x < m.width && y < m.height && m.rows[y][x] === '#';
    for (let y = 0; y < m.height; y++) for (let x = 0; x < m.width; x++) {
      if (!wall(x, y)) continue;
      const px = x * CELL, py = y * CELL;
      g.rect(px, py, CELL, CELL).fill(shade(ROCK, Math.round((hash(x + 99, y) - 0.5) * 16)));
      if (!wall(x, y - 1)) g.rect(px, py, CELL, 5).fill(ROCK_TOP);
      if (!wall(x - 1, y)) g.rect(px, py, 3, CELL).fill({ color: ROCK_TOP, alpha: 0.6 });
      if (!wall(x, y + 1)) g.rect(px, py + CELL - 6, CELL, 6).fill(ROCK_SHADE);
      if (!wall(x + 1, y)) g.rect(px + CELL - 3, py, 3, CELL).fill({ color: ROCK_SHADE, alpha: 0.7 });
    }
    return g;
  }

  private pointer(): void {
    const el = this.canvas;
    let down: { x: number; y: number; cx: number; cy: number; moved: boolean } | null = null;
    el.addEventListener('pointerdown', (e) => {
      const c = this.ctl.state.camera;
      down = { x: e.clientX, y: e.clientY, cx: c.x, cy: c.y, moved: false };
      el.setPointerCapture(e.pointerId);
    });
    el.addEventListener('pointermove', (e) => {
      if (!down) return;
      const dx = e.clientX - down.x, dy = e.clientY - down.y, z = this.ctl.state.camera.zoom;
      if (!down.moved && Math.hypot(dx, dy) < 4) return;
      down.moved = true;
      this.ctl.setCamera(down.cx - dx / (CELL * z), down.cy - dy / (CELL * z), z);
    });
    el.addEventListener('pointerup', (e) => {
      const was = down;
      down = null;
      if (!was || was.moved) return;
      this.ctl.select(this.pick(e.clientX, e.clientY));
    });
    el.addEventListener('pointercancel', () => { down = null; });
    el.addEventListener('wheel', (e) => {
      e.preventDefault();
      const c = this.ctl.state.camera, at = this.cellAt(e.clientX, e.clientY);
      const zoom = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, c.zoom * Math.exp(-e.deltaY * 0.0015)));
      // keep the cell under the pointer where it is
      this.ctl.setCamera(at.x - (at.x - c.x) * (c.zoom / zoom), at.y - (at.y - c.y) * (c.zoom / zoom), zoom);
    }, { passive: false });
  }

  /** The unit (or else wreck) nearest a point on the page, if one is within reach of it. */
  private pick(px: number, py: number): number | null {
    const at = this.cellAt(px, py), tick = this.ctl.state.tick;
    let best: number | null = null, bestD = 0.8;
    for (const u of this.model.units(tick)) {
      if (this.units.get(u.id)?.box.visible === false) continue; // not in the view shown
      const d = Math.hypot(u.x + 0.5 - at.x, u.y + 0.5 - at.y);
      if (d < bestD) { bestD = d; best = u.id; }
    }
    if (best !== null) return best;
    for (const w of this.model.wrecks(tick)) {
      if (this.wrecks.get(w.id)?.visible === false) continue;
      const d = Math.hypot(w.x + 0.5 - at.x, w.y + 0.5 - at.y);
      if (d < bestD) { bestD = d; best = w.id; }
    }
    return best;
  }

  private make(u: UnitView): UnitSprite {
    const box = new Container(), turn = new Container();
    const colour = this.model.factions[u.faction]?.colour ?? 0xffffff;
    const hull = new Sprite(u.parts ? this.sprites.hull(classOf(u.parts)) : this.sprites.baseHull());
    const detail = new Sprite(u.parts ? this.sprites.detail(u.parts) : this.sprites.baseDetail());
    hull.anchor.set(0.5); detail.anchor.set(0.5);
    hull.tint = colour;
    const shadow = new Graphics().ellipse(1.5, 3, u.parts ? 12 : 22, u.parts ? 11 : 21).fill({ color: 0x000000, alpha: 0.35 });
    turn.addChild(hull, detail);
    box.addChild(shadow, turn);
    let label: Text | null = null;
    if (u.kind === 'bot') {
      label = new Text({ text: String(u.id), style: { fontFamily: 'ui-monospace, Menlo, Consolas, monospace', fontSize: 22, fontWeight: '700', fill: 0xffffff, stroke: { color: 0x000000, width: 5 } } });
      label.anchor.set(0.5, 0);
      label.scale.set(0.3);
      label.position.set(0, 10);
      box.addChild(label);
    }
    this.unitLayer.addChild(box);
    return { box, turn, hull, label, view: u };
  }

  private sync(tick: number): void {
    this.shown = tick;
    const seen = new Set<number>();
    for (const u of this.model.units(tick)) {
      seen.add(u.id);
      let s = this.units.get(u.id);
      if (s && s.view.partsDesign !== u.partsDesign) { s.box.destroy({ children: true }); s = undefined; }
      if (!s) { s = this.make(u); this.units.set(u.id, s); }
      s.view = u;
      s.turn.alpha = u.kind === 'bot' && u.charge === 0 ? 0.55 : 1;
    }
    for (const [id, s] of this.units) if (!seen.has(id)) { s.box.destroy({ children: true }); this.units.delete(id); }

    this.next.clear();
    if (tick + 1 < this.model.length) for (const row of this.model.frame(tick + 1).units) this.next.set(row[0], row);

    const wrecks = new Set<number>();
    for (const w of this.model.wrecks(tick)) {
      wrecks.add(w.id);
      let s = this.wrecks.get(w.id);
      if (!s) {
        s = new Sprite(this.sprites.wreck());
        s.anchor.set(0.5);
        s.rotation = hash(w.id, 7) * Math.PI * 2;
        this.wrecks.set(w.id, s);
        this.wreckLayer.addChild(s);
      }
      s.scale.set(w.carriedBy ? 0.7 : 1);
      s.position.set((w.x + 0.5) * CELL, (w.y + 0.5) * CELL);
    }
    for (const [id, s] of this.wrecks) if (!wrecks.has(id)) { s.destroy(); this.wrecks.delete(id); }

  }

  /** Show what the view calls for: everything (the truth), or what one faction knew. Call after sync. */
  private apply(now: SightNow): void {
    const tick = this.shown, v = now.sight;
    this.applied = { faction: now.faction, sight: v };
    const truth = now.faction === null;
    const units = v && new Set(v.units), wrecks = v && new Set(v.wrecks);
    for (const [id, s] of this.units) s.box.visible = truth || !!units?.has(id);
    for (const [id, s] of this.wrecks) s.visible = truth || !!wrecks?.has(id);

    const known = new Map((v?.deposits ?? []).map((d) => [`${d.x},${d.y}`, d]));
    this.model.deposits(tick).forEach((d, i) => {
      // In a faction's view: only deposits it has seen, at the amount it last saw; paler when not in sight now.
      const mem = truth ? undefined : known.get(`${d.x},${d.y}`);
      const amount = truth ? d.amount : mem?.amount ?? 0;
      const s = this.deposits[i], left = d.initial ? Math.min(1, amount / d.initial) : 0;
      s.visible = truth ? amount > 0 : !!mem;
      s.scale.set(0.6 + 0.4 * left);
      s.alpha = (0.65 + 0.35 * left) * (mem && !mem.inSight ? 0.6 : 1);
      this.depositAmounts[i] = { amount, remembered: !!mem && !mem.inSight };
    });

    const ghosts = new Set<number>();
    for (const g of v?.ghosts ?? []) {
      ghosts.add(g.id);
      let s = this.ghosts.get(g.id);
      if (!s) {
        const box = new Container(), parts = this.model.known(g.id)?.parts;
        const hull = new Sprite(parts ? this.sprites.hull(classOf(parts)) : this.sprites.wreck());
        hull.anchor.set(0.5);
        hull.tint = GHOST;
        hull.alpha = 0.45;
        const label = new Text({ text: `${g.id}?`, style: { fontFamily: 'ui-monospace, Menlo, Consolas, monospace', fontSize: 22, fontWeight: '700', fill: GHOST, stroke: { color: 0x000000, width: 5 } } });
        label.anchor.set(0.5, 0);
        label.scale.set(0.3);
        label.position.set(0, 10);
        box.addChild(hull, label);
        this.ghostLayer.addChild(box);
        s = { box, label, x: g.x, y: g.y };
        this.ghosts.set(g.id, s);
      }
      s.x = g.x; s.y = g.y;
      s.box.position.set((g.x + 0.5) * CELL, (g.y + 0.5) * CELL);
    }
    for (const [id, s] of this.ghosts) if (!ghosts.has(id)) { s.box.destroy({ children: true }); this.ghosts.delete(id); }

    const fog = this.fog.clear(), m = this.model.map;
    fog.visible = !truth;
    if (truth) return;
    if (!v) { fog.rect(0, 0, m.width * CELL, m.height * CELL).fill({ color: FOG, alpha: FOG_UNKNOWN }); return; }
    // One rectangle per run of like cells in a row: 2 unknown, 1 known but out of sight, 0 in sight.
    const kind = (c: number) => (v.visible[c] ? 0 : v.known[c] ? 1 : 2);
    for (let y = 0; y < m.height; y++) for (let x = 0; x < m.width;) {
      const k = kind(y * m.width + x);
      let end = x + 1;
      while (end < m.width && kind(y * m.width + end) === k) end++;
      if (k) fog.rect(x * CELL, y * CELL, (end - x) * CELL, CELL).fill({ color: FOG, alpha: k === 2 ? FOG_UNKNOWN : FOG_UNSEEN });
      x = end;
    }
    // The edge of what is in sight, in the faction's colour: the dimming alone is hard to make out on dark ground.
    const colour = this.model.factions[v.faction]?.colour ?? 0xffffff, edge = { color: colour, alpha: 0.55 };
    const lit = (x: number, y: number) => x >= 0 && y >= 0 && x < m.width && y < m.height && v.visible[y * m.width + x] === 1;
    for (let y = 0; y < m.height; y++) for (let x = 0; x < m.width; x++) {
      if (!lit(x, y)) continue;
      const px = x * CELL, py = y * CELL;
      if (!lit(x, y - 1)) fog.rect(px, py - 1, CELL, 2).fill(edge);
      if (!lit(x, y + 1)) fog.rect(px, py + CELL - 1, CELL, 2).fill(edge);
      if (!lit(x - 1, y)) fog.rect(px - 1, py, 2, CELL).fill(edge);
      if (!lit(x + 1, y)) fog.rect(px + CELL - 1, py, 2, CELL).fill(edge);
    }
  }

  /** What is on the map now, as data. */
  drawn(): Drawn {
    const ids = (visible: boolean) => [...this.units].filter(([, s]) => s.box.visible === visible).map(([id]) => id).sort((a, b) => a - b);
    return {
      view: this.ctl.state.view, fog: this.fog.visible, waiting: this.seen.waiting, lag: this.seen.lag,
      units: ids(true), hiddenUnits: ids(false),
      wrecks: [...this.wrecks].filter(([, s]) => s.visible).map(([id]) => id).sort((a, b) => a - b),
      ghosts: [...this.ghosts].map(([id, s]) => ({ id, x: s.x, y: s.y })).sort((a, b) => a.id - b.id),
      deposits: this.model.map.deposits.map((d, i) => ({ x: d.x, y: d.y, ...this.depositAmounts[i] })).filter((_d, i) => this.deposits[i].visible),
      pulses: [...this.pulsesDrawn], heard: this.heardDrawn,
    };
  }

  /** Put a layer over everything else on the map, for another part of the viewer to draw on (notes-view.ts).
   *  It moves and zooms with the map; positions on it are in map pixels, CELL to a cell. */
  addOverlay(layer: Container): void { this.world.addChild(layer); }
  /** Where a unit or wreck is drawn now, in map pixels, and how big; null when it is not on the map as shown. */
  drawnAt(id: number): { x: number; y: number; r: number } | null {
    const u = this.units.get(id);
    if (u?.box.visible) return { x: u.box.x, y: u.box.y, r: (u.view.kind === 'base' ? 27 : 17) * u.box.scale.x };
    const w = this.wrecks.get(id);
    return w?.visible ? { x: w.x, y: w.y, r: 15 } : null;
  }

  /** Where a unit was at a frame, in map pixels; looks one frame back for a unit that has just died. */
  private where(id: number, frame: number): { x: number; y: number } | null {
    for (const f of [frame, frame - 1]) {
      if (f < 0) break;
      const row = this.model.frame(f).units.find((r) => r[0] === id);
      if (row) return { x: (row[3] + 0.5) * CELL, y: (row[4] + 0.5) * CELL };
    }
    return null;
  }

  private draw(): void {
    const { tick, camera, selected, playing } = this.ctl.state;
    const { width, height } = this.app.screen;
    this.world.scale.set(camera.zoom);
    this.world.position.set(width / 2 - camera.x * CELL * camera.zoom, height / 2 - camera.y * CELL * camera.zoom);
    const now = this.seen = this.sight.now();
    const moved = tick !== this.shown;
    if (moved) this.sync(tick);
    if (moved || now.faction !== this.applied.faction || now.sight !== this.applied.sight) this.apply(now);
    const mine = now.faction, inView = now.sight && new Set(now.sight.units);
    /** Is this unit drawn in the view shown? (In the truth, every unit is.) */
    const shows = (id: number) => mine === null || !!inView?.has(id);

    const time = playing ? this.ctl.time : tick, frac = Math.max(0, Math.min(1, time - tick));
    const px = 1 / camera.zoom; // one screen pixel, in map pixels
    const big = Math.max(1, Math.min(2, 0.62 / camera.zoom)); // zoomed far out, units are drawn larger than life
    const showLabels = camera.zoom >= 1.1;
    for (const s of this.units.values()) {
      const u = s.view, to = this.next.get(u.id);
      const x = to ? u.x + (to[3] - u.x) * frac : u.x, y = to ? u.y + (to[4] - u.y) * frac : u.y;
      s.box.position.set((x + 0.5) * CELL, (y + 0.5) * CELL);
      s.box.scale.set(u.kind === 'bot' ? big : Math.min(big, 1.4));
      if (u.kind === 'bot') s.turn.rotation = ((to && frac > 0 ? to[9] : u.facing) * Math.PI) / 2;
      if (s.label) s.label.visible = showLabels;
    }
    for (const g of this.ghosts.values()) { g.box.scale.set(big); g.label.visible = showLabels; }
    // a towed wreck trails behind the bot that tows it
    for (const w of this.model.wrecks(tick)) {
      const tow = w.carriedBy ? this.units.get(w.carriedBy) : undefined, s = this.wrecks.get(w.id);
      if (tow && s) s.position.set(tow.box.x - Math.sin(tow.turn.rotation) * 13, tow.box.y + Math.cos(tow.turn.rotation) * 13);
    }

    const under = this.under.clear(), over = this.over.clear();
    const colourOf = (faction: number) => this.model.factions[faction]?.colour ?? 0xffffff;

    this.pulsesDrawn.length = 0;
    this.heardDrawn = 0;
    const home = mine === null ? undefined : [...this.units.values()].find((s) => s.view.kind === 'base' && s.view.faction === mine && s.box.visible);
    for (let f = Math.max(0, tick - PULSE_TICKS + 1); f <= tick; f++) {
      const age = time - f;
      const frame = this.model.frame(f);
      // What the viewing faction's base heard: no sender, only the direction it came from, drawn as a tick on that side.
      if (home) for (const [who, , , bearing] of frame.rx) {
        if (who !== home.view.id) continue;
        const a = (bearing * Math.PI) / 8, dx = Math.sin(a), dy = -Math.cos(a), fade = Math.max(0, 1 - age / PULSE_TICKS);
        under.moveTo(home.box.x + dx * CELL * 1.6, home.box.y + dy * CELL * 1.6).lineTo(home.box.x + dx * CELL * 3.2, home.box.y + dy * CELL * 3.2)
          .stroke({ width: 2 * px + 2, color: 0xe6eaf0, alpha: 0.2 + 0.7 * fade });
        if (f === tick) this.heardDrawn++;
      }
      for (const [from] of frame.tx) {
        const at = this.where(from, f), u = this.model.unit(f, from) ?? this.model.unit(Math.max(0, f - 1), from);
        if (!at || !u) continue;
        // A faction knows what its own units in contact sent. What others sent it knows only as its base heard it.
        if (mine !== null && (u.faction !== mine || !shows(from))) continue;
        if (f === tick) this.pulsesDrawn.push(from);
        const p = Math.min(1, (age + 1) / PULSE_TICKS);
        under.circle(at.x, at.y, this.model.radioRange(u) * CELL * p).stroke({ width: 2 * px + 1.5 * (1 - p), color: colourOf(u.faction), alpha: 0.75 * (1 - p) + 0.08 });
      }
    }
    for (let f = Math.max(0, tick - BLAST_TICKS + 1); f <= tick; f++) {
      const age = time - f, p = Math.min(1, (age + 0.5) / BLAST_TICKS);
      for (const e of this.model.eventsAt(f)) {
        if (e.type !== 'died' || e.x === undefined || e.y === undefined) continue;
        if (mine !== null && !now.sight?.visible[e.y * this.model.map.width + e.x]) continue; // out of its sight
        const x = (e.x + 0.5) * CELL, y = (e.y + 0.5) * CELL;
        over.circle(x, y, 6 + 22 * p).fill({ color: 0xff9a3d, alpha: 0.5 * (1 - p) }).circle(x, y, 8 + 26 * p).stroke({ width: 2, color: 0xffe08a, alpha: 0.9 * (1 - p) });
      }
    }
    for (let f = Math.max(0, tick - 1); f <= tick; f++) {
      const age = time - f;
      if (age > SHOT_TICKS) continue;
      const fade = 1 - age / SHOT_TICKS;
      for (const [from, to] of this.model.frame(f).shots) {
        const a = this.where(from, f), b = this.where(to, f);
        if (!a || !b || !shows(to)) continue;
        // A shot from a unit the faction cannot see is only the hit, so that the line does not give the shooter away.
        if (!shows(from)) { over.circle(b.x, b.y, 4 + 3 * (1 - fade)).fill({ color: 0xfff1a8, alpha: 0.8 * fade }); continue; }
        over.moveTo(a.x, a.y).lineTo(b.x, b.y).stroke({ width: 3.5, color: colourOf(this.model.unit(f, from)?.faction ?? -1), alpha: 0.55 * fade });
        over.moveTo(a.x, a.y).lineTo(b.x, b.y).stroke({ width: 1.2, color: 0xfff7d6, alpha: fade });
        over.circle(b.x, b.y, 4 + 3 * (1 - fade)).fill({ color: 0xfff1a8, alpha: 0.8 * fade });
      }
    }
    for (const [from, to] of this.model.frame(tick).touch) {
      const a = this.units.get(from), b = this.units.get(to);
      if (a && b && a.box.visible && b.box.visible) over.moveTo(a.box.x, a.box.y).lineTo(b.box.x, b.box.y).stroke({ width: 1.5, color: 0xffffff, alpha: 0.6 });
    }

    for (const s of this.units.values()) {
      if (!s.box.visible) continue;
      const u = s.view, x = s.box.x, y = s.box.y, isBase = u.kind === 'base';
      const k = s.box.scale.x, w = (isBase ? 40 : 22) * k, top = y - (isBase ? 31 : 17) * k;
      if (isBase || u.hp < u.maxHp || u.id === selected) {
        const frac = Math.max(0, u.hp / u.maxHp);
        over.rect(x - w / 2 - px, top - px, w + 2 * px, 3 * k + 2 * px).fill({ color: 0x000000, alpha: 0.75 }).rect(x - w / 2, top, w * frac, 3 * k).fill(healthColour(frac));
      }
      if (!isBase) {
        if (u.ore > 0) over.rect(x - 13 * k, y + 7 * k, 5 * k, 5 * k).fill(COLOURS.ore).stroke({ width: px, color: 0x000000 });
        if (u.cargoCrystal > 0) over.rect(x + 8 * k, y + 7 * k, 5 * k, 5 * k).fill(COLOURS.crystal).stroke({ width: px, color: 0x000000 });
        if (!u.linked) over.circle(x + 11 * k, y - 11 * k, 3 * k).fill(0x0e1013).stroke({ width: 1.5 * k, color: 0xcbd5e1 });
        if (u.kind === 'bot' && u.charge === 0) over.circle(x - 11 * k, y - 11 * k, 3 * k).fill(0xef4444).stroke({ width: px, color: 0x000000 });
      }
    }

    for (const g of this.ghosts.values()) // a dashed-looking ring: its owner does not know it is still there
      for (let k = 0, r = 13 * big; k < 8; k++) over.moveTo(g.box.x + r * Math.cos((k * Math.PI) / 4), g.box.y + r * Math.sin((k * Math.PI) / 4)).arc(g.box.x, g.box.y, r, (k * Math.PI) / 4, (k * Math.PI) / 4 + 0.45).stroke({ width: Math.max(1.5, 1.5 * px), color: GHOST, alpha: 0.8 });

    const sel = selected === null ? undefined : this.units.get(selected);
    if (sel?.box.visible) {
      const u = sel.view, x = sel.box.x, y = sel.box.y, r = (u.kind === 'base' ? 27 : 17) * sel.box.scale.x;
      under.circle(x, y, (this.model.sight(u) + 0.5) * CELL).fill({ color: 0xffffff, alpha: 0.04 }).stroke({ width: 1 * px + 0.5, color: 0xffffff, alpha: 0.35 });
      under.circle(x, y, this.model.radioRange(u) * CELL).stroke({ width: 1 * px + 0.5, color: colourOf(u.faction), alpha: 0.5 });
      for (let k = 0; k < 4; k++) { // corner brackets
        const sx = k & 1 ? 1 : -1, sy = k & 2 ? 1 : -1;
        over.moveTo(x + sx * r, y + sy * (r - 6)).lineTo(x + sx * r, y + sy * r).lineTo(x + sx * (r - 6), y + sy * r).stroke({ width: Math.max(2, 2 * px), color: 0xffffff });
      }
    } else if (selected !== null) {
      const w = this.wrecks.get(selected);
      if (w?.visible) over.circle(w.x, w.y, 15).stroke({ width: Math.max(2, 2 * px), color: 0xffffff });
    }
  }
}
