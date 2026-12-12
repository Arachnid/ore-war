// The map: terrain, deposits, wrecks, units and what they are doing. Draws the true
// state of the match at the controller's playback position.
import { Application, Container, Graphics, Sprite, Text } from 'pixi.js';
import { COLOURS } from '../../src/palette';
import { ZOOM_MAX, ZOOM_MIN, type Controller } from './controller';
import type { ReplayModel, UnitView } from './model';
import { CELL, Sprites, classOf } from './sprites';

const GROUND = 0x2b3038, GRID = 0x242930, ROCK = 0x59616b, ROCK_TOP = 0x78828e, ROCK_SHADE = 0x16191d;
const WATER = 0x1f4f7a, WATER_LIGHT = 0x3a78ad, SHORE = 0x4a6f8c;
const PULSE_TICKS = 6, BLAST_TICKS = 8, SHOT_TICKS = 1.5;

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
  private depositLayer = new Container();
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

  constructor(private model: ReplayModel, private ctl: Controller) {}

  async init(canvas: HTMLCanvasElement, host: HTMLElement): Promise<void> {
    this.canvas = canvas;
    await this.app.init({
      canvas, resizeTo: host, background: 0x0e1013, antialias: true, preference: 'webgl',
      resolution: Math.min(2, window.devicePixelRatio || 1), autoDensity: true,
    });
    this.sprites = new Sprites(this.app.renderer);
    this.world.addChild(this.terrain(), this.depositLayer, this.under, this.wreckLayer, this.unitLayer, this.over);
    this.app.stage.addChild(this.world);
    for (const d of this.model.map.deposits) {
      const s = new Sprite(d.kind === 'ore' ? this.sprites.ore() : this.sprites.fuel());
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
      const d = Math.hypot(u.x + 0.5 - at.x, u.y + 0.5 - at.y);
      if (d < bestD) { bestD = d; best = u.id; }
    }
    if (best !== null) return best;
    for (const w of this.model.wrecks(tick)) {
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
      s.turn.alpha = u.kind === 'bot' && u.fuel === 0 ? 0.55 : 1;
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

    this.model.deposits(tick).forEach((d, i) => {
      const s = this.deposits[i], left = d.initial ? d.amount / d.initial : 0;
      s.visible = d.amount > 0;
      s.scale.set(0.6 + 0.4 * left);
      s.alpha = 0.65 + 0.35 * left;
    });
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
    if (tick !== this.shown) this.sync(tick);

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
    // a towed wreck trails behind the bot that tows it
    for (const w of this.model.wrecks(tick)) {
      const tow = w.carriedBy ? this.units.get(w.carriedBy) : undefined, s = this.wrecks.get(w.id);
      if (tow && s) s.position.set(tow.box.x - Math.sin(tow.turn.rotation) * 13, tow.box.y + Math.cos(tow.turn.rotation) * 13);
    }

    const under = this.under.clear(), over = this.over.clear();
    const colourOf = (faction: number) => this.model.factions[faction]?.colour ?? 0xffffff;

    for (let f = Math.max(0, tick - PULSE_TICKS + 1); f <= tick; f++) {
      const age = time - f;
      const frame = this.model.frame(f);
      for (const [from] of frame.tx) {
        const at = this.where(from, f), u = this.model.unit(f, from) ?? this.model.unit(Math.max(0, f - 1), from);
        if (!at || !u) continue;
        const p = Math.min(1, (age + 1) / PULSE_TICKS);
        under.circle(at.x, at.y, this.model.radioRange(u) * CELL * p).stroke({ width: 2 * px + 1.5 * (1 - p), color: colourOf(u.faction), alpha: 0.75 * (1 - p) + 0.08 });
      }
    }
    for (let f = Math.max(0, tick - BLAST_TICKS + 1); f <= tick; f++) {
      const age = time - f, p = Math.min(1, (age + 0.5) / BLAST_TICKS);
      for (const e of this.model.eventsAt(f)) {
        if (e.type !== 'died' || e.x === undefined || e.y === undefined) continue;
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
        if (!a || !b) continue;
        over.moveTo(a.x, a.y).lineTo(b.x, b.y).stroke({ width: 3.5, color: colourOf(this.model.unit(f, from)?.faction ?? -1), alpha: 0.55 * fade });
        over.moveTo(a.x, a.y).lineTo(b.x, b.y).stroke({ width: 1.2, color: 0xfff7d6, alpha: fade });
        over.circle(b.x, b.y, 4 + 3 * (1 - fade)).fill({ color: 0xfff1a8, alpha: 0.8 * fade });
      }
    }
    for (const [from, to] of this.model.frame(tick).touch) {
      const a = this.units.get(from), b = this.units.get(to);
      if (a && b) over.moveTo(a.box.x, a.box.y).lineTo(b.box.x, b.box.y).stroke({ width: 1.5, color: 0xffffff, alpha: 0.6 });
    }

    for (const s of this.units.values()) {
      const u = s.view, x = s.box.x, y = s.box.y, isBase = u.kind === 'base';
      const k = s.box.scale.x, w = (isBase ? 40 : 22) * k, top = y - (isBase ? 31 : 17) * k;
      if (isBase || u.hp < u.maxHp || u.id === selected) {
        const frac = Math.max(0, u.hp / u.maxHp);
        over.rect(x - w / 2 - px, top - px, w + 2 * px, 3 * k + 2 * px).fill({ color: 0x000000, alpha: 0.75 }).rect(x - w / 2, top, w * frac, 3 * k).fill(healthColour(frac));
      }
      if (!isBase) {
        if (u.ore > 0) over.rect(x - 13 * k, y + 7 * k, 5 * k, 5 * k).fill(COLOURS.ore).stroke({ width: px, color: 0x000000 });
        if (u.cargoFuel > 0) over.rect(x + 8 * k, y + 7 * k, 5 * k, 5 * k).fill(COLOURS.fuel).stroke({ width: px, color: 0x000000 });
        if (!u.linked) over.circle(x + 11 * k, y - 11 * k, 3 * k).fill(0x0e1013).stroke({ width: 1.5 * k, color: 0xcbd5e1 });
        if (u.fuel === 0) over.circle(x - 11 * k, y - 11 * k, 3 * k).fill(0xef4444).stroke({ width: px, color: 0x000000 });
      }
    }

    const sel = selected === null ? undefined : this.units.get(selected);
    if (sel) {
      const u = sel.view, x = sel.box.x, y = sel.box.y, r = (u.kind === 'base' ? 27 : 17) * sel.box.scale.x;
      under.circle(x, y, (this.model.sight(u) + 0.5) * CELL).fill({ color: 0xffffff, alpha: 0.04 }).stroke({ width: 1 * px + 0.5, color: 0xffffff, alpha: 0.35 });
      under.circle(x, y, this.model.radioRange(u) * CELL).stroke({ width: 1 * px + 0.5, color: colourOf(u.faction), alpha: 0.5 });
      for (let k = 0; k < 4; k++) { // corner brackets
        const sx = k & 1 ? 1 : -1, sy = k & 2 ? 1 : -1;
        over.moveTo(x + sx * r, y + sy * (r - 6)).lineTo(x + sx * r, y + sy * r).lineTo(x + sx * (r - 6), y + sy * r).stroke({ width: Math.max(2, 2 * px), color: 0xffffff });
      }
    } else if (selected !== null) {
      const w = this.wrecks.get(selected);
      if (w) over.circle(w.x, w.y, 15).stroke({ width: Math.max(2, 2 * px), color: 0xffffff });
    }
  }
}
