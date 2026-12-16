export const DIRS: readonly (readonly [number, number])[] = [[0, -1], [1, 0], [0, 1], [-1, 0]]; // N E S W
/** With rules.diagonal: the four straight steps as DIRS, then the diagonals 4 NE, 5 SE, 6 SW, 7 NW (each the one clockwise of
 *  d - 4), so a program written for N E S W works unchanged, d & 3 and d & 4 split a direction into its turn and its kind,
 *  and the opposite of d is (d & 4) | ((d + 2) & 3). */
export const DIRS8: readonly (readonly [number, number])[] = [...DIRS, [1, -1], [1, 1], [-1, 1], [-1, -1]];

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

/** pathDir's step, with the length of the path it starts (0 when there is none). With `diag`, eight ways: a straight step
 *  costs 2 and a diagonal 3 (1.5 steps), `dist` is in those half steps, and a diagonal is open only when `corner` passes
 *  both cells it cuts past (no slipping between two blocked corners, or round one). */
export function pathStep(passable: (x: number, y: number) => boolean, w: number, h: number, sx: number, sy: number, tx: number, ty: number,
  diag?: { corner: (x: number, y: number) => boolean }): { dir: number; dist: number } {
  return search(passable, diag?.corner, w, h, sx, sy, tx, ty);
}

/** pathStep as a plain breadth-first search (four ways) or Dijkstra (eight) from the target over the whole map: slower,
 *  kept to check the fast search against. */
export function pathStepReference(passable: (x: number, y: number) => boolean, w: number, h: number, sx: number, sy: number, tx: number, ty: number,
  diag?: { corner: (x: number, y: number) => boolean }): { dir: number; dist: number } {
  if (diag) return pathStep8(passable, diag.corner, w, h, sx, sy, tx, ty);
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

function pathStep8(passable: (x: number, y: number) => boolean, corner: (x: number, y: number) => boolean, w: number, h: number, sx: number, sy: number, tx: number, ty: number): { dir: number; dist: number } {
  const none = { dir: -1, dist: 0 };
  if (sx === tx && sy === ty) return none;
  if (tx < 0 || ty < 0 || tx >= w || ty >= h) return none;
  // Dijkstra from the target, with costs 2 and 3: a bucket queue, since costs are small whole numbers.
  const dist = new Int32Array(w * h).fill(-1);
  const buckets: number[][] = [[ty * w + tx]];
  dist[ty * w + tx] = 0;
  const start = sy * w + sx;
  const targetOpen = passable(tx, ty);
  for (let b = 0; b < buckets.length; b++) {
    const list = buckets[b];
    if (!list) continue;
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      if (dist[c] !== b) continue;
      if (c === start) { b = buckets.length; break; }
      const cx = c % w, cy = (c - cx) / w;
      // A target no bot can stand on (a deposit, a base) is reached from a cell straight beside it, so that code which
      // looks for it N, E, S or W of the bot (nextTo) finds it there.
      for (let d = 0; d < (c === ty * w + tx && !targetOpen ? 4 : 8); d++) {
        const [dx, dy] = DIRS8[d];
        const nx = cx + dx, ny = cy + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const n = ny * w + nx;
        if (!(nx === sx && ny === sy) && !passable(nx, ny)) continue;
        if (d >= 4 && (!corner(cx + dx, cy) || !corner(cx, cy + dy))) continue;
        const nd = b + (d >= 4 ? 3 : 2);
        if (dist[n] !== -1 && dist[n] <= nd) continue;
        dist[n] = nd;
        (buckets[nd] ??= []).push(n);
      }
    }
  }
  const here = dist[start];
  if (here <= 0) return none;
  // Of the first steps on a shortest way, the one pointing most nearly at the target (by angle, so a diagonal is not
  // favoured for being longer), then the one the target lies clockwise of: the same tests on a map turned any way.
  const dx = tx - sx, dy = ty - sy;
  let best = -1, bestAlong = 0, bestSide = 0;
  for (let d = 0; d < 8; d++) {
    const [ex, ey] = DIRS8[d];
    const nx = sx + ex, ny = sy + ey;
    if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
    const n = ny * w + nx;
    if (dist[n] < 0 || dist[n] !== here - (d >= 4 ? 3 : 2)) continue;
    if (d >= 4 && (!corner(sx + ex, sy) || !corner(sx, sy + ey))) continue;
    const len = d >= 4 ? Math.SQRT2 : 1;
    const along = (ex * dx + ey * dy) / len, side = (ex * dy - ey * dx) / len;
    if (best < 0 || along > bestAlong + 1e-9 || (Math.abs(along - bestAlong) <= 1e-9 && side > bestSide)) { best = d; bestAlong = along; bestSide = side; }
  }
  return { dir: best, dist: here };
}

// Scratch for search(), reused between calls: g (cost from the target) is valid where seen[i] === stamp.
let cap = 0, stamp = 0;
let gArr = new Int32Array(0), seen = new Int32Array(0), done = new Int32Array(0);
let heap = new Int32Array(1024), heapN = 0;
function scratch(n: number): void {
  if (n > cap) { cap = n; gArr = new Int32Array(n); seen = new Int32Array(n); done = new Int32Array(n); stamp = 0; }
  if (++stamp === 0x7fffffff) { seen.fill(0); done.fill(0); stamp = 1; }
}
// A binary heap of keys f * 2^15 + cell (cells < 2^14 as maps are at most 128 x 128; f < 2^16).
function push(k: number): void {
  if (heapN === heap.length) { const b = new Int32Array(heap.length * 2); b.set(heap); heap = b; }
  let i = heapN++;
  while (i > 0) { const p = (i - 1) >> 1; if (heap[p] <= k) break; heap[i] = heap[p]; i = p; }
  heap[i] = k;
}
function pop(): number {
  const top = heap[0], last = heap[--heapN];
  let i = 0;
  for (;;) {
    let c = 2 * i + 1;
    if (c >= heapN) break;
    if (c + 1 < heapN && heap[c + 1] < heap[c]) c++;
    if (heap[c] >= last) break;
    heap[i] = heap[c]; i = c;
  }
  heap[i] = last;
  return top;
}
const SHIFT = 32768;

/**
 * The same answer as pathStepReference, found with A* from the target towards the bot: the estimate of what is left is
 * the distance with nothing in the way (Manhattan, or with diagonals 2 per straight step and 3 per diagonal), which is
 * never too high, so every cell on a shortest way is settled before the search stops. It stops once nothing left in the
 * queue could be on a shortest way, so the first step is picked from exact distances just as the reference picks it.
 */
function search(passable: (x: number, y: number) => boolean, corner: ((x: number, y: number) => boolean) | undefined, w: number, h: number, sx: number, sy: number, tx: number, ty: number): { dir: number; dist: number } {
  const none = { dir: -1, dist: 0 };
  if (sx === tx && sy === ty) return none;
  if (tx < 0 || ty < 0 || tx >= w || ty >= h) return none;
  const ways = corner ? 8 : 4, straight = corner ? 2 : 1;
  const est = corner
    ? (x: number, y: number) => { const ax = x > sx ? x - sx : sx - x, ay = y > sy ? y - sy : sy - y; return ax > ay ? 2 * ax + ay : 2 * ay + ax; }
    : (x: number, y: number) => (x > sx ? x - sx : sx - x) + (y > sy ? y - sy : sy - y);
  scratch(w * h);
  heapN = 0;
  const target = ty * w + tx, start = sy * w + sx;
  const targetOpen = !corner || passable(tx, ty);
  gArr[target] = 0; seen[target] = stamp;
  push(est(tx, ty) * SHIFT + target);
  let here = -1;
  while (heapN > 0) {
    const k = pop(), c = k % SHIFT, f = (k - c) / SHIFT;
    if (here >= 0 && f > here) break;           // nothing further can be on a shortest way
    if (done[c] === stamp) continue;
    const cx = c % w, cy = (c - cx) / w;
    if (f !== gArr[c] + est(cx, cy)) continue;   // an old entry for a cell since reached more cheaply
    done[c] = stamp;
    if (c === start) { here = gArr[c]; continue; }
    // A target no bot can stand on (a deposit, a base) is reached from a cell straight beside it (see pathStep8).
    const n8 = c === target && !targetOpen ? 4 : ways;
    for (let d = 0; d < n8; d++) {
      const dx = DIRS8[d][0], dy = DIRS8[d][1];
      const nx = cx + dx, ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const n = ny * w + nx;
      if (done[n] === stamp) continue;
      if (n !== start && !passable(nx, ny)) continue;
      if (d >= 4 && (!corner!(cx + dx, cy) || !corner!(cx, cy + dy))) continue;
      const g = gArr[c] + (d >= 4 ? 3 : straight);
      if (seen[n] === stamp && gArr[n] <= g) continue;
      seen[n] = stamp; gArr[n] = g;
      push((g + est(nx, ny)) * SHIFT + n);
    }
  }
  if (here <= 0) return none;
  // As the reference: of the first steps on a shortest way, the one pointing most nearly at the target by angle, then
  // the one the target lies clockwise of.
  const dx = tx - sx, dy = ty - sy;
  let best = -1, bestAlong = 0, bestSide = 0;
  for (let d = 0; d < ways; d++) {
    const ex = DIRS8[d][0], ey = DIRS8[d][1];
    const nx = sx + ex, ny = sy + ey;
    if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
    const n = ny * w + nx;
    if (done[n] !== stamp || gArr[n] !== here - (d >= 4 ? 3 : straight)) continue;
    if (d >= 4 && (!corner!(sx + ex, sy) || !corner!(sx, sy + ey))) continue;
    if (corner) {
      const len = d >= 4 ? Math.SQRT2 : 1;
      const along = (ex * dx + ey * dy) / len, side = (ex * dy - ey * dx) / len;
      if (best < 0 || along > bestAlong + 1e-9 || (Math.abs(along - bestAlong) <= 1e-9 && side > bestSide)) { best = d; bestAlong = along; bestSide = side; }
    } else {
      const along = ex * dx + ey * dy, side = ex * dy - ey * dx;
      if (best < 0 || along > bestAlong || (along === bestAlong && side > bestSide)) { best = d; bestAlong = along; bestSide = side; }
    }
  }
  return { dir: best, dist: here };
}
