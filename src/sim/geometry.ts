export const DIRS: readonly (readonly [number, number])[] = [[0, -1], [1, 0], [0, 1], [-1, 0]]; // N E S W

export function dist2(ax: number, ay: number, bx: number, by: number): number {
  const dx = ax - bx, dy = ay - by;
  return dx * dx + dy * dy;
}

/** 16-point compass bearing of the vector (dx, dy): 0 = north (dy < 0), clockwise. */
export function bearing16(dx: number, dy: number): number {
  const a = Math.atan2(dx, -dy); // 0 = north, positive clockwise
  return ((Math.round(a / (Math.PI / 8)) % 16) + 16) % 16;
}

/** True if no blocking cell lies strictly between the two cells. */
export function lineOfSight(open: (x: number, y: number) => boolean, ax: number, ay: number, bx: number, by: number): boolean {
  let x = ax, y = ay;
  const dx = Math.abs(bx - ax), dy = Math.abs(by - ay);
  const sx = ax < bx ? 1 : -1, sy = ay < by ? 1 : -1;
  let err = dx - dy;
  for (;;) {
    if (x === bx && y === by) return true;
    if (!(x === ax && y === ay) && !open(x, y)) return false;
    const e2 = 2 * err;
    if (e2 > -dy) { err -= dy; x += sx; }
    if (e2 < dx) { err += dx; y += sy; }
  }
}

/**
 * First step (0..3 = N E S W) of a shortest path from (sx,sy) to (tx,ty) over passable cells.
 * The target cell itself counts as reachable even if impassable, so "go to that deposit" works.
 * Of equally short routes it takes the one that heads most directly for the target.
 * Returns -1 if there is no path or we are already there.
 */
export function pathDir(passable: (x: number, y: number) => boolean, w: number, h: number, sx: number, sy: number, tx: number, ty: number): number {
  return pathStep(passable, w, h, sx, sy, tx, ty).dir;
}

/** pathDir's step, with the length of the path it starts (0 when there is none). */
export function pathStep(passable: (x: number, y: number) => boolean, w: number, h: number, sx: number, sy: number, tx: number, ty: number): { dir: number; dist: number } {
  const none = { dir: -1, dist: 0 };
  if (sx === tx && sy === ty) return none;
  if (tx < 0 || ty < 0 || tx >= w || ty >= h) return none;
  const dist = new Int32Array(w * h).fill(-1);
  const queue = new Int32Array(w * h);
  let head = 0, tail = 0;
  dist[ty * w + tx] = 0;
  queue[tail++] = ty * w + tx;
  while (head < tail) {
    const c = queue[head++];
    const cx = c % w, cy = (c - cx) / w;
    if (cx === sx && cy === sy) break;
    for (const [dx, dy] of DIRS) {
      const nx = cx + dx, ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const n = ny * w + nx;
      if (dist[n] !== -1) continue;
      if (!(nx === sx && ny === sy) && !passable(nx, ny)) continue;
      dist[n] = dist[c] + 1;
      queue[tail++] = n;
    }
  }
  const here = dist[sy * w + sx];
  if (here <= 0) return none;
  // Several first steps can be equally short. Take the one that points most nearly at the target, and of two that
  // point equally well, the one the target lies clockwise of. Both tests are the same whichever way the map is
  // turned, so no compass direction is favoured and no corner of a map gets more traffic than its mirror image.
  const dx = tx - sx, dy = ty - sy;
  let best = -1, bestAlong = 0, bestSide = 0;
  for (let d = 0; d < 4; d++) {
    const nx = sx + DIRS[d][0], ny = sy + DIRS[d][1];
    if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
    if (dist[ny * w + nx] !== here - 1) continue;
    const along = DIRS[d][0] * dx + DIRS[d][1] * dy, side = DIRS[d][0] * dy - DIRS[d][1] * dx;
    if (best < 0 || along > bestAlong || (along === bestAlong && side > bestSide)) { best = d; bestAlong = along; bestSide = side; }
  }
  return { dir: best, dist: here };
}
