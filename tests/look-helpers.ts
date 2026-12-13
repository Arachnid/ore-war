import { LOOK, ROLES, type Grid, type Look } from '../src/look/types';

/** A hull grid of empty rows with the given rows replaced: `{ 5: ['PPTTPPPP', '11221111'] }`. */
export function hull(rows: Record<number, [string, string]> = {}, n: number = LOOK.hull.rows, half: number = LOOK.hull.half): Grid {
  const colour = Array.from({ length: n }, () => '.'.repeat(half)), height = Array.from({ length: n }, () => '0'.repeat(half));
  for (const [y, [c, h]] of Object.entries(rows)) { colour[+y] = c; height[+y] = h; }
  return { colour, height };
}
/** A small valid hull: a block with a team stripe. */
export const PLAIN = (): Grid => hull({ 6: ['....PPPP', '00002222'], 7: ['....PTTP', '00002332'], 8: ['....PPAA', '00002211'] });

function gridOk(g: Grid, rows: number, half: number, maxH: number): boolean {
  if (g.colour.length !== rows || g.height.length !== rows) return false;
  for (let y = 0; y < rows; y++) {
    const c = [...g.colour[y]], h = [...g.height[y]];
    if (c.length !== half || h.length !== half) return false;
    for (let x = 0; x < half; x++) {
      if (c[x] !== '.' && !ROLES.includes(c[x])) return false;
      if (!/^[0-9]$/.test(h[x]) || +h[x] > maxH) return false;
      if ((c[x] === '.') !== (h[x] === '0')) return false;
    }
  }
  return true;
}
export const teamCells = (g: Grid): number => 2 * g.colour.join('').split('T').length - 2;

/** Everything the format promises of a stored look. */
export function isValid(look: Look, kind: 'bot' | 'base'): boolean {
  const d = kind === 'base' ? LOOK.base : LOOK.hull;
  // A model of a single cell (two after mirroring) cannot carry four team cells: then all of it is team colour.
  const filled = 2 * [...look.colour.join('')].filter((c) => c !== '.').length;
  if (!gridOk(look, d.rows, d.half, d.maxH) || teamCells(look) < Math.min(LOOK.teamCells, filled)) return false;
  if (!look.turret) return true;
  const t = look.turret, n = t.colour.length;
  return kind === 'bot' && n >= LOOK.turret.minRows && n <= LOOK.turret.maxRows && gridOk(t, n, LOOK.turret.half, LOOK.turret.maxH)
    && Number.isInteger(t.pivot_row) && t.pivot_row >= 0 && t.pivot_row < n && Number.isInteger(t.mount_row) && t.mount_row >= 0 && t.mount_row < LOOK.hull.rows;
}
