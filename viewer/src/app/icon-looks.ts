// The site's icons: small voxel models in the game's own look format, drawn by the same rasteriser as the robots
// (src/look/raster.ts). The build turns each into a picture under /icons/ (vite.config.ts), so pages load plain PNGs.
// Each is painted on a 16-wide grid that is mirrored down the middle, like a robot's hull.
import { EXAMPLE_LOOKS } from '../../../src/look/examples';
import type { Livery, Look, Role } from '../../../src/look/types';

/** The icons' colours: pale steel, amber accent, and the logo's orange where a robot would wear its team colour. */
export const ICON_LIVERY: Livery = { primary: '#c9ced4', accent: '#ffc107' };
export const ICON_TEAM = 0xd4651d;

export interface Icon { look: Look; livery?: Livery; team?: number }

type Cell = [Role, number] | null;

/** A grid being painted. Everything drawn at x is drawn at 15 - x too, so only the left half is kept. */
class Paint {
  readonly cells: Cell[][];
  constructor(readonly rows = 16) { this.cells = Array.from({ length: rows }, () => Array<Cell>(16).fill(null)); }

  set(x: number, y: number, role: Role, h: number): this {
    if (y < 0 || y >= this.rows || x < 0 || x > 15 || h <= 0) return this;
    this.cells[y][x] = this.cells[y][15 - x] = [role, Math.min(9, h)];
    return this;
  }
  /** A rectangle, corners included. */
  box(x0: number, y0: number, x1: number, y1: number, role: Role, h: number): this {
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) this.set(x, y, role, h);
    return this;
  }
  /** A filled circle about (cx, cy), cells whose centres are within `r`; with `hole`, a ring. */
  disc(cx: number, cy: number, r: number, role: Role, h: number, hole = -1): this {
    for (let y = 0; y < this.rows; y++) for (let x = 0; x < 16; x++) {
      const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
      if (d <= r && d > hole) this.set(x, y, role, h);
    }
    return this;
  }
  /** Empties a rectangle. */
  clear(x0: number, y0: number, x1: number, y1: number): this {
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (this.cells[y]) this.cells[y][x] = this.cells[y][15 - x] = null;
    return this;
  }
  /** Raises (or lowers) what is already there by `by`. */
  lift(x0: number, y0: number, x1: number, y1: number, by: number): this {
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { const c = this.cells[y]?.[x]; if (c) this.set(x, y, c[0], c[1] + by); }
    return this;
  }
  grid(): { colour: string[]; height: string[] } {
    const half = this.cells.map((row) => row.slice(0, 8));
    return { colour: half.map((r) => r.map((c) => c?.[0] ?? '.').join('')), height: half.map((r) => r.map((c) => String(c?.[1] ?? 0)).join('')) };
  }
  look(turret?: Look['turret']): Look { return turret ? { ...this.grid(), turret } : this.grid(); }
}

/** A gun or dish set on top of a model: `rows` of its own 8-wide grid, turning about `pivot`, over hull row `mount`. */
function topper(p: Paint, pivot: number, mount: number): NonNullable<Look['turret']> {
  const g = p.grid();
  return { colour: g.colour.map((r) => r.slice(4)), height: g.height.map((r) => r.slice(4)), pivot_row: pivot, mount_row: mount };
}

const clock = (): Look => new Paint()
  .box(4, 13, 5, 14, 'D', 1) // feet
  .disc(8, 8, 6, 'D', 4).disc(8, 8, 5, 'L', 4) // rim and face
  .disc(4.5, 2.5, 1.2, 'A', 5) // bells
  .box(7, 3, 7, 3, 'S', 5) // the knob between them
  .box(7, 4, 7, 8, 'D', 5).box(7, 8, 7, 10, 'T', 5) // hands
  .look();

export const ICONS: Record<string, Icon> = {
  // Parts
  drive: { look: new Paint()
    .box(1, 1, 4, 14, 'D', 2).box(1, 2, 4, 2, 'S', 2).box(1, 5, 4, 5, 'S', 2).box(1, 8, 4, 8, 'S', 2).box(1, 11, 4, 11, 'S', 2).box(1, 14, 4, 14, 'S', 2)
    .box(5, 3, 7, 12, 'P', 3).box(6, 3, 7, 4, 'T', 4).box(6, 11, 7, 12, 'S', 3).look() },
  plant: { look: new Paint()
    .box(2, 3, 13, 14, 'S', 1).box(4, 5, 11, 12, 'P', 4).disc(8, 9, 2.6, 'G', 5).box(3, 2, 4, 4, 'D', 7).box(6, 13, 7, 13, 'T', 4).look() },
  battery: { look: new Paint()
    .box(4, 3, 11, 14, 'P', 4).box(6, 1, 9, 2, 'A', 3).box(4, 11, 11, 14, 'T', 4).box(7, 5, 7, 8, 'G', 5).box(6, 6, 7, 7, 'G', 5).look() },
  armour: { look: new Paint()
    .box(2, 1, 13, 7, 'S', 2).box(3, 8, 12, 10, 'S', 2).box(4, 11, 11, 12, 'S', 2).box(6, 13, 9, 14, 'S', 2)
    .box(3, 2, 12, 6, 'P', 3).box(4, 7, 11, 10, 'P', 3).box(5, 11, 10, 12, 'P', 3).box(7, 13, 8, 13, 'P', 3)
    .box(7, 2, 8, 12, 'T', 4).box(4, 5, 11, 6, 'T', 4).look() },
  weapon: { look: new Paint().disc(8, 9, 6, 'D', 1).disc(8, 9, 4.5, 'S', 2).look(topper(new Paint(12)
    .box(7, 0, 7, 6, 'L', 2).box(6, 6, 7, 7, 'A', 2).box(5, 8, 7, 11, 'P', 2).box(6, 9, 7, 10, 'T', 3), 9, 9)) },
  cargo: { look: new Paint()
    .box(1, 2, 14, 14, 'S', 5).box(2, 3, 13, 13, 'D', 2).box(3, 4, 6, 7, 'O', 3).box(4, 5, 5, 6, 'O', 4).box(7, 8, 7, 11, 'O', 4).box(3, 10, 5, 12, 'O', 3)
    .box(1, 2, 14, 2, 'T', 5).look() },
  hitch: { look: new Paint()
    .box(3, 0, 12, 3, 'S', 3).box(4, 1, 11, 2, 'P', 4).box(7, 4, 7, 7, 'D', 2).disc(8, 11, 4, 'A', 2, 2.2).box(7, 15, 7, 15, 'A', 2).look() },
  antenna: { look: new Paint().disc(8, 10, 5, 'S', 1).disc(8, 10, 3, 'P', 2).box(7, 9, 7, 10, 'D', 8).look(topper(new Paint(8)
    .disc(8, 4, 4, 'L', 1).disc(8, 4, 2.2, 'A', 1).box(7, 3, 7, 4, 'T', 2), 4, 9)) },
  sensor: { look: new Paint()
    .disc(8, 8, 6.5, 'D', 1).disc(8, 8, 5.5, 'P', 2).disc(8, 8, 4.2, 'W', 3).disc(8, 8, 2.6, 'B', 4).disc(8, 8, 1.2, 'G', 5).look() },
  cpu: { look: new Paint()
    .box(2, 2, 13, 13, 'D', 2).box(4, 4, 11, 11, 'S', 2).box(6, 6, 9, 9, 'G', 3)
    .box(0, 3, 1, 3, 'L', 1).box(0, 6, 1, 6, 'L', 1).box(0, 9, 1, 9, 'L', 1).box(0, 12, 1, 12, 'L', 1)
    .box(3, 0, 3, 1, 'L', 1).box(6, 0, 6, 1, 'L', 1).box(3, 14, 3, 15, 'L', 1).box(6, 14, 6, 15, 'L', 1).box(2, 2, 3, 3, 'T', 3).look() },

  // A match
  prepare: { look: new Paint() // a hammer
    .box(3, 1, 12, 4, 'D', 4).box(3, 1, 4, 4, 'S', 4).box(7, 5, 7, 15, 'A', 2).box(7, 13, 7, 15, 'T', 2).look() },
  play: { look: EXAMPLE_LOOKS.miner, livery: { primary: '#c9ced4', accent: '#4a5560' } },
  wake: { look: clock() },
  debrief: { look: new Paint() // an open notebook
    .box(1, 2, 14, 14, 'D', 1).box(2, 2, 6, 13, 'L', 2).box(1, 3, 1, 13, 'L', 2).box(7, 2, 7, 14, 'S', 2)
    .box(2, 4, 6, 4, 'S', 2).box(2, 6, 6, 6, 'S', 2).box(2, 8, 5, 8, 'S', 2).box(2, 10, 6, 10, 'S', 2).box(2, 12, 4, 12, 'T', 2).look() },

  // What each model gets
  devbox: { look: new Paint()
    .box(2, 1, 13, 2, 'W', 6).box(2, 3, 13, 4, 'D', 6).box(7, 5, 7, 7, 'S', 3).box(5, 7, 10, 8, 'S', 1)
    .box(2, 10, 13, 14, 'S', 1).box(3, 11, 4, 11, 'L', 2).box(6, 11, 6, 11, 'L', 2).box(3, 13, 3, 13, 'L', 2).box(5, 13, 7, 13, 'L', 2).box(5, 11, 5, 11, 'T', 2).look() },
  repo: { look: new Paint() // a branch that forks and comes back
    .box(7, 2, 7, 14, 'S', 1).box(3, 5, 6, 5, 'S', 1).box(3, 5, 3, 10, 'S', 1).box(3, 10, 6, 10, 'S', 1)
    .disc(8, 2, 1.6, 'T', 3).disc(8, 14, 1.6, 'T', 3).disc(3.5, 7.5, 1.6, 'A', 3).look() },
  parts: { look: new Paint() // a cog
    .disc(8, 8, 5.2, 'P', 3).disc(8, 8, 2, 'D', 1).box(7, 0, 7, 2, 'P', 3).box(7, 13, 7, 15, 'P', 3).box(0, 7, 2, 7, 'P', 3)
    .box(2, 2, 3, 3, 'P', 3).box(2, 12, 3, 13, 'P', 3).disc(8, 8, 3.2, 'T', 4, 2).look() },
  code: { look: new Paint() // { }
    .box(0, 1, 15, 14, 'D', 1).box(4, 3, 5, 3, 'A', 3).box(3, 3, 3, 6, 'A', 3).box(2, 7, 2, 8, 'A', 3).box(3, 9, 3, 12, 'A', 3).box(4, 12, 5, 12, 'A', 3)
    .box(7, 7, 7, 8, 'T', 3).look() },
  rules: { look: new Paint() // a closed book
    .box(2, 1, 13, 13, 'T', 3).box(2, 14, 13, 14, 'L', 2).box(13, 1, 13, 13, 'L', 2).box(2, 1, 2, 14, 'S', 4)
    .box(5, 4, 10, 5, 'A', 4).box(6, 7, 9, 7, 'A', 4).box(6, 9, 9, 9, 'A', 4).look() },
  practice: { look: new Paint()
    .disc(8, 8, 7, 'T', 1).disc(8, 8, 5.5, 'L', 2).disc(8, 8, 4, 'T', 3).disc(8, 8, 2.5, 'L', 4).disc(8, 8, 1.2, 'A', 5).look() },
  wakeups: { look: clock() },
  radio: { look: new Paint()
    .disc(8, 9, 7, 'B', 1, 6).disc(8, 9, 5, 'B', 1, 4).box(0, 12, 15, 15, 'B', 0)
    .disc(8, 9, 2.5, 'S', 1).box(7, 8, 7, 9, 'P', 9).box(6, 8, 6, 9, 'T', 2).look() },
  map: { look: new Paint()
    .box(1, 1, 14, 14, 'P', 1).box(1, 1, 14, 5, 'D', 1).box(2, 7, 4, 9, 'W', 1).box(5, 9, 6, 12, 'S', 3).box(3, 11, 4, 13, 'O', 2)
    .box(7, 7, 7, 9, 'T', 5).box(7, 10, 7, 10, 'D', 2).look() },
  budget: { look: new Paint() // stacks of coins
    .disc(8, 7.5, 3, 'A', 7).disc(3.5, 10.5, 2.6, 'O', 4).disc(3.5, 10.5, 1.2, 'A', 5).disc(8, 7.5, 1.3, 'O', 8).look() },
};

/** Robots for the Design step: the example hulls in some liveries a model might pick. */
export const SAMPLE_BOTS: Record<string, Icon> = {
  'bot-raider': { look: EXAMPLE_LOOKS.raider, livery: { primary: '#3d7bd9', accent: '#e8eef7' }, team: 0xffc107 },
  'bot-miner': { look: EXAMPLE_LOOKS.miner, livery: { primary: '#d9a441', accent: '#3a2c1c' }, team: 0x2f6fd0 },
  'bot-heavy': { look: EXAMPLE_LOOKS.heavy, livery: { primary: '#5c8a4a', accent: '#1f2a1a' }, team: 0xd4651d },
  'bot-relay': { look: EXAMPLE_LOOKS.relay, livery: { primary: '#9a5cc6', accent: '#f0e6f7' }, team: 0x2bb3a3 },
};
