// Marks bots leave on open ground. Looks only: worked out from the units' places in the replay's frames, so the
// ground at a frame is the same however the viewer got there (playing, seeking or stepping frame by frame for video).
//
// The ground's picture has TSUB texels to a cell. Each cell a bot drives through is marked by the side it came in by
// and the side it went out by: straight across, round a curve where it turned, and straight from corner to corner
// along a run of alternating turns (a zigzag of cells reads as one diagonal track). A diagonal step (rules.diagonal)
// leaves and enters a cell by a corner, so a run of them is one straight track from corner to corner, and a bend
// between a side and a corner is a curve through the middle of the cell. Bots turn on the spot, but tracks
// that bend read as vehicles and show which way each went. The cell a bot is in now is marked from the side it came
// in by to its middle; when it leaves, that half mark gives way to the whole one. How the counts show is the biome's
// (BiomePalette.track): snow takes a mark from the first pass, grass and sand only wear once the same way has been
// driven several times.
import { TSUB } from './terrain';

export interface TrackLook {
  /** The colour worn ground goes towards (sRGB, like the ground's picture). */
  colour: number;
  /** Passes before any mark shows, passes for the full mark, and how far towards `colour` the full mark goes. */
  from: number; full: number; most: number;
  /** Two tread marks at the sides of a bot's way, rather than one worn band down its middle. */
  treads?: boolean;
}

/** How far towards the worn colour a texel driven over `passes` times goes, from 0 to look.most. */
export function wear(passes: number, look: TrackLook): number {
  if (passes < look.from) return 0;
  return look.most * Math.min(1, (passes - look.from + 1) / (look.full - look.from + 1));
}

/** Ways out of a cell, numbered as the game's directions: the sides north (y - 1), east, south, west, then the corners
 *  north-east, south-east, south-west, north-west; NONE for a bot that has not come in from anywhere. */
export const N = 0, E = 1, S = 2, W = 3, NE = 4, SE = 5, SW = 6, NW = 7, NONE = 8;
const OPPOSITE = [S, W, N, E, SW, NW, NE, SE, NONE];
/** The step to the next cell out of each way. */
const STEP = [[0, -1], [1, 0], [0, 1], [-1, 0], [1, -1], [1, 1], [-1, 1], [-1, -1]];
const T = TSUB;
/** Where each way meets the cell's edge, in texels from its north-west corner: a side's middle, or a corner. */
const MID = [[T / 2, 0], [T, T / 2], [T / 2, T], [0, T / 2], [T, 0], [T, T], [0, T], [0, 0]];
const isSide = (a: number) => a < 4;
/** In by one side and out by another at right angles to it: a turn about the corner between them. */
const corner = (a: number, b: number) => isSide(a) && isSide(b) && a !== b && OPPOSITE[a] !== b;
/** Distance from (x, y) to the segment from (ax, ay) to (bx, by). */
function toSegment(x: number, y: number, ax: number, ay: number, bx: number, by: number): number {
  const vx = bx - ax, vy = by - ay, l = vx * vx + vy * vy;
  const t = l ? Math.max(0, Math.min(1, ((x - ax) * vx + (y - ay) * vy) / l)) : 0;
  return Math.hypot(x - ax - t * vx, y - ay - t * vy);
}
/** Distance from (x, y) to the curve from way a's edge point to way b's, bending through the cell's middle. */
function toBend(x: number, y: number, a: number, b: number): number {
  const [ax, ay] = MID[a], [bx, by] = MID[b], c = T / 2;
  let d = Infinity, px = ax, py = ay;
  for (let i = 1; i <= 16; i++) {
    const t = i / 16, u = 1 - t;
    const qx = u * u * ax + 2 * u * t * c + t * t * bx, qy = u * u * ay + 2 * u * t * c + t * t * by;
    d = Math.min(d, toSegment(x, y, px, py, qx, qy));
    px = qx; py = qy;
  }
  return d;
}

/**
 * The texels of one cell (as row * TSUB + column) marked by a way in by side `a` and out by side `b` (either may be
 * NONE; the same side twice is a bot that turned round). A turn is a curve about the corner between its sides, or with
 * `diagonal` a straight line between their middles. The band is half a cell wide; treads are two lines at its sides.
 */
export function cellMark(a: number, b: number, treads: boolean, diagonal = false): number[] {
  const out: number[] = [];
  // Treads on a diagonal: texels lie whole steps of 1/√2 from it, so each tread is the two rows of texels either side
  // of the middle row (1/√2 and √2 out). Two rows make a staircase whose texels meet edge to edge; one row would touch
  // only at the corners and read as a dotted line with gaps.
  const slant = (diagonal && corner(a, b)) || (a >= 4 && a < NONE && OPPOSITE[a] === b);
  const on = (d: number) => (!treads ? d < T / 4 : slant ? d >= T / 8 && d < (3 * T) / 8 : d >= T / 4 && d < T / 2);
  for (let r = 0; r < T; r++) for (let c = 0; c < T; c++) {
    const x = c + 0.5, y = r + 0.5;
    let d = Infinity;
    if (a === NONE && b === NONE) d = Infinity;
    else if ((a === NONE || b === NONE || a === b) && !isSide(a === NONE ? b : a)) {
      // From a corner to the cell's middle.
      const [mx, my] = MID[a === NONE ? b : a];
      d = toSegment(x, y, mx, my, T / 2, T / 2);
    } else if (a === NONE || b === NONE || a === b) {
      // From one side's middle to the cell's middle.
      const s = a === NONE ? b : a, [mx, my] = MID[s], ns = s === N || s === S;
      if ((ns ? Math.abs(y - my) : Math.abs(x - mx)) < T / 2) d = ns ? Math.abs(x - T / 2) : Math.abs(y - T / 2);
    } else if (OPPOSITE[a] === b && !isSide(a)) d = toSegment(x, y, MID[a][0], MID[a][1], MID[b][0], MID[b][1]);
    else if (OPPOSITE[a] === b) d = a === N || a === S ? Math.abs(x - T / 2) : Math.abs(y - T / 2);
    else if (!isSide(a) || !isSide(b)) d = toBend(x, y, a, b);
    else if (diagonal) {
      const [ax, ay] = MID[a], [bx, by] = MID[b];
      d = Math.abs((bx - ax) * (ay - y) - (ax - x) * (by - ay)) / Math.hypot(bx - ax, by - ay);
    } else {
      const cx = a === W || b === W ? 0 : T, cy = a === N || b === N ? 0 : T;
      d = Math.abs(Math.hypot(x - cx, y - cy) - T / 2);
    }
    if (on(d)) out.push(r * T + c);
  }
  return out;
}

/**
 * A diagonal step's track is a band, and cells that meet only at a corner hold just its middle line: the rest of it
 * crosses the corners of the two cells it cuts past (open ground, by the rule for diagonal steps). These are the
 * texels of those two cells, for a step out by corner `d`: [dx, dy] of each cell from the one the bot left, and its
 * texels as in cellMark.
 */
export function cutMarks(d: number, treads: boolean): [number, number, number[]][] {
  const [sx, sy] = STEP[d];
  return [[sx, 0], [0, sy]].map(([ox, oy]) => {
    // The step from the middle of the cell left to the middle of the next, in this cell's texels.
    const ax = T / 2 - ox * T, ay = T / 2 - oy * T, bx = ax + sx * T, by = ay + sy * T;
    const texels: number[] = [];
    for (let r = 0; r < T; r++) for (let c = 0; c < T; c++) {
      const dist = toSegment(c + 0.5, r + 0.5, ax, ay, bx, by);
      if (treads ? dist >= T / 8 && dist < (3 * T) / 8 : dist < T / 4) texels.push(r * T + c);
    }
    return [ox, oy, texels];
  });
}
const CUTS = [false, true].map((treads) => STEP.map((_s, d) => (d >= 4 ? cutMarks(d, treads) : [])));

const key = (a: number, b: number, diagonal: boolean) => (a * (NONE + 1) + b) * 2 + (diagonal ? 1 : 0);
const MARKS: number[][][] = [false, true].map((treads) => {
  const t: number[][] = [];
  for (let a = 0; a <= NONE; a++) for (let b = 0; b <= NONE; b++) for (const g of [false, true]) t[key(a, b, g)] = cellMark(a, b, treads, g);
  return t;
});

interface Frames { readonly length: number; frame(i: number): { units: number[][] } }
/** A cell a bot drove through: which sides, and whether it was drawn as part of a diagonal. */
interface Passed { x: number; y: number; in: number; out: number; diagonal: boolean }
/** Where a bot is, the side it came into that cell by, and the last cell it drove through (if just before). */
interface Bot { x: number; y: number; in: number; last: Passed | null }
const copy = (bots: Map<number, Bot>) => new Map([...bots].map(([id, b]) => [id, { ...b, last: b.last && { ...b.last } }]));

/** Frames between saved counts: going back costs at most this many frames played forward again. */
export const CHECKPOINT = 256;

/** How many times bots have driven over each texel of the ground's picture, up to a frame. */
export class Tracks {
  readonly passes: Uint16Array;
  /** The counts are for frames 0..at. */
  private at = 0;
  private bots = new Map<number, Bot>();
  private saved = new Map<number, { passes: Uint16Array; bots: Map<number, Bot> }>();
  private readonly tw: number;
  private readonly marks: number[][];
  private readonly cuts: [number, number, number[]][][];

  constructor(private model: Frames, width: number, private height: number, treads = false) {
    this.tw = width * TSUB;
    this.passes = new Uint16Array(this.tw * height * TSUB);
    this.marks = MARKS[treads ? 1 : 0];
    this.cuts = CUTS[treads ? 1 : 0];
    this.meet(0, []);
  }

  /**
   * Bring the counts to frame `f`. Returns the texels whose count changed, or null when the counts were rebuilt (after
   * going back) and every texel may have changed.
   */
  to(f: number): number[] | null {
    f = Math.max(0, Math.min(f, this.model.length - 1));
    if (f === this.at) return [];
    let all = false;
    if (f < this.at) {
      let k = Math.floor(f / CHECKPOINT) * CHECKPOINT;
      while (k > 0 && !this.saved.has(k)) k -= CHECKPOINT;
      const s = this.saved.get(k);
      if (s) { this.passes.set(s.passes); this.bots = copy(s.bots); this.at = k; }
      else { this.passes.fill(0); this.bots.clear(); this.at = 0; this.meet(0, []); }
      all = true;
    }
    const changed: number[] = [];
    for (let i = this.at + 1; i <= f; i++) {
      this.meet(i, changed);
      if (i % CHECKPOINT === 0 && !this.saved.has(i)) this.saved.set(i, { passes: this.passes.slice(), bots: copy(this.bots) });
    }
    this.at = f;
    return all ? null : changed;
  }

  /** Take in where the bots are at frame `i`. */
  private meet(i: number, changed: number[]): void {
    for (const r of this.model.frame(i).units) {
      if (r[1]) continue; // a base: bases do not move
      const id = r[0], x = r[3], y = r[4], b = this.bots.get(id);
      if (!b) { this.bots.set(id, { x, y, in: NONE, last: null }); continue; }
      if (b.x === x && b.y === y) continue;
      const ax = Math.abs(x - b.x), ay = Math.abs(y - b.y), dx = Math.sign(x - b.x), dy = Math.sign(y - b.y);
      // Steps along one line: straight, or diagonal (rules.diagonal). Anything else was put somewhere new, or is a jump
      // this cannot draw.
      const n = Math.max(ax, ay);
      if (n > 3 || (ax && ay && ax !== ay)) { Object.assign(b, { x, y, in: NONE, last: null }); continue; }
      const out = STEP.findIndex(([sx, sy]) => sx === dx && sy === dy);
      for (let s = 0; s < n; s++) this.leave(b, out, changed);
    }
  }

  /** A bot drives out of its cell by side `out`, into the next. */
  private leave(b: Bot, out: number, changed: number[]): void {
    const last = b.last;
    // A turn the other way from the turn before, out the way it went in there: a zigzag, drawn as a diagonal.
    const diagonal = corner(b.in, out) && !!last && corner(last.in, last.out) && OPPOSITE[last.in] === out;
    if (diagonal && last && !last.diagonal) {
      this.mark(last, -1, changed);
      last.diagonal = true;
      this.mark(last, 1, changed);
    }
    const here: Passed = { x: b.x, y: b.y, in: b.in, out, diagonal };
    this.mark({ x: b.x, y: b.y, in: b.in, out: NONE, diagonal: false }, -1, changed); // the half mark gives way...
    this.mark(here, 1, changed);                                                        // ...to the whole way through
    for (const [ox, oy, texels] of this.cuts[out]) this.add(b.x + ox, b.y + oy, texels, 1, changed);
    b.x += STEP[out][0]; b.y += STEP[out][1];
    b.in = OPPOSITE[out]; b.last = here;
    this.mark({ x: b.x, y: b.y, in: b.in, out: NONE, diagonal: false }, 1, changed);
  }

  private mark(p: Passed, by: 1 | -1, changed: number[]): void {
    this.add(p.x, p.y, this.marks[key(p.in, p.out, p.diagonal)], by, changed);
  }

  private add(x: number, y: number, texels: number[], by: 1 | -1, changed: number[]): void {
    if (x < 0 || y < 0 || x * T >= this.tw || y * T >= this.height * T) return;
    for (const k of texels) {
      const i = (y * T + Math.floor(k / T)) * this.tw + x * T + (k % T), n = this.passes[i] + by;
      if (n < 0 || n > 65535) continue;
      this.passes[i] = n;
      changed.push(i);
    }
  }
}
