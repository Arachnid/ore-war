// A look as a block model: the written half mirrored to full width, and the colour of each role.
import type { Grid, Livery, Role } from './types';

export interface Cell { role: Role; height: number }
/** `w` across, `d` front to back, `h` the tallest column. `cell(x, y)` is null where there is nothing, or off the model. */
export interface Model { w: number; d: number; h: number; cell(x: number, y: number): Cell | null }

export function buildModel(grid: Grid): Model {
  const d = grid.colour.length, half = d ? [...grid.colour[0]].length : 0, w = half * 2;
  const cells: (Cell | null)[] = [];
  let h = 0;
  for (let y = 0; y < d; y++) {
    const c = [...grid.colour[y]], hs = [...grid.height[y]];
    for (let x = 0; x < w; x++) {
      const i = x < half ? x : w - 1 - x, height = Number(hs[i]);
      cells.push(c[i] === '.' ? null : { role: c[i] as Role, height });
      if (c[i] !== '.') h = Math.max(h, height);
    }
  }
  return { w, d, h, cell: (x, y) => (x >= 0 && y >= 0 && x < w && y < d ? cells[y * w + x] : null) };
}

const FIXED: Record<Exclude<Role, 'P' | 'S' | 'A' | 'T'>, number> = { D: 0x22262c, L: 0xdfe5ec, W: 0x9bd3ff, G: 0xfff4c2, O: 0xd98a3d, B: 0x2f6fd0 };

/** Add `by` to each channel, clamped. */
export function shade(colour: number, by: number): number {
  const ch = (s: number) => Math.max(0, Math.min(255, ((colour >> s) & 255) + by));
  return (ch(16) << 16) | (ch(8) << 8) | ch(0);
}

/** The colour (0xRRGGBB) of a role for a faction with this livery and team colour. */
export function roleColour(role: Role, livery: Livery, team: number): number {
  if (role === 'P') return parseInt(livery.primary.slice(1), 16);
  if (role === 'S') return shade(parseInt(livery.primary.slice(1), 16), -45);
  if (role === 'A') return parseInt(livery.accent.slice(1), 16);
  if (role === 'T') return team;
  return FIXED[role];
}
