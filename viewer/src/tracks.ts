// Marks bots leave on open ground. Looks only: worked out from the units' places in the replay's frames, so the
// ground at a frame is the same however the viewer got there (playing, seeking or stepping frame by frame for video).
//
// The ground's picture has TSUB texels to a cell. A move from one cell to the next wears a band two texels wide
// along the line between their centres: the edge texels of both cells and the middle of the cell moved into. Turns
// join up, and nothing is counted twice for one move. How the counts show is the biome's (BiomePalette.track): snow
// takes a mark from the first pass, grass and sand only wear once the same way has been driven several times.
import { TSUB } from './terrain';

export interface TrackLook {
  /** The colour worn ground goes towards (sRGB, like the ground's picture). */
  colour: number;
  /** Passes before any mark shows, passes for the full mark, and how far towards `colour` the full mark goes. */
  from: number; full: number; most: number;
  /** Two tread marks at the sides of a bot's cell, rather than one worn band down its middle. */
  treads?: boolean;
}

/** How far towards the worn colour a texel driven over `passes` times goes, from 0 to look.most. */
export function wear(passes: number, look: TrackLook): number {
  if (passes < look.from) return 0;
  return look.most * Math.min(1, (passes - look.from + 1) / (look.full - look.from + 1));
}

interface Frames { readonly length: number; frame(i: number): { units: number[][] } }

/** Frames between saved counts: going back costs at most this many frames played forward again. */
export const CHECKPOINT = 256;

/** How many times bots have driven over each texel of the ground's picture, up to a frame. */
export class Tracks {
  readonly passes: Uint16Array;
  /** The counts are for moves into frames 1..at. */
  private at = 0;
  private saved = new Map<number, Uint16Array>();
  private readonly tw: number;

  constructor(private model: Frames, width: number, private height: number, private treads = false) {
    this.tw = width * TSUB;
    this.passes = new Uint16Array(this.tw * height * TSUB);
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
      if (k > 0) this.passes.set(this.saved.get(k)!); else this.passes.fill(0);
      this.at = k;
      all = true;
    }
    const changed: number[] = [];
    let prev = new Map(this.model.frame(this.at).units.map((r) => [r[0], r]));
    for (let i = this.at + 1; i <= f; i++) {
      const rows = this.model.frame(i).units, next = new Map<number, number[]>();
      for (const r of rows) {
        next.set(r[0], r);
        const p = prev.get(r[0]);
        if (!p || r[1]) continue; // new on the map, or a base (bases do not move)
        this.move(p[3], p[4], r[3], r[4], changed);
      }
      prev = next;
      if (i % CHECKPOINT === 0 && !this.saved.has(i)) this.saved.set(i, this.passes.slice());
    }
    this.at = f;
    return all ? null : changed;
  }

  /** Wear the way from cell (ax, ay) to cell (bx, by): one cell at a time along a straight line of up to 3 cells. */
  private move(ax: number, ay: number, bx: number, by: number, changed: number[]): void {
    const dx = Math.sign(bx - ax), dy = Math.sign(by - ay), n = Math.abs(bx - ax) + Math.abs(by - ay);
    if (n === 0 || n > 3 || (dx && dy)) return; // still, put somewhere new, or a jump this cannot draw
    for (let s = 0; s < n; s++) this.step(ax + dx * s, ay + dy * s, dx, dy, changed);
  }

  private step(x: number, y: number, dx: number, dy: number, changed: number[]): void {
    const T = TSUB, tw = this.tw, th = this.height * T;
    // Along the move: the edge texel of the cell left, the edge texel of the cell entered, and its middle two.
    const along = (c: number, d: number) => d > 0 ? [c * T + T - 1, (c + 1) * T, (c + 1) * T + 1, (c + 1) * T + 2] : [c * T, c * T - 1, c * T - 2, c * T - 3];
    const across = (c: number) => this.treads ? [c * T, c * T + T - 1] : [c * T + T / 2 - 1, c * T + T / 2];
    const cols = dx ? along(x, dx) : across(x), rows = dy ? along(y, dy) : across(y);
    for (const r of rows) for (const c of cols) {
      if (c < 0 || r < 0 || c >= tw || r >= th) continue;
      const i = r * tw + c;
      if (this.passes[i] < 65535) this.passes[i]++;
      changed.push(i);
    }
  }
}
