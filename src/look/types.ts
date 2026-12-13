// The look of a design: a small block model written as text. Cosmetic only; the simulator never sees it.
// Spec: docs/superpowers/specs/2026-12-13-voxel-graphics-design.md, section 4.

/** What a cell is made of. The game turns roles into colours; `T` is the team colour the game assigns. */
export type Role = 'P' | 'S' | 'A' | 'T' | 'D' | 'L' | 'W' | 'G' | 'O' | 'B';
export const ROLES = 'PSATDLWGOB';

/** The left half of a model, as written: row 0 is the front, the last character of a row is next to the centre line. */
export interface Grid { colour: string[]; height: string[] }
/** The gun, a separate part the game turns to aim. `pivot_row` is the row it turns about, `mount_row` the hull row it sits above. */
export interface Turret extends Grid { pivot_row: number; mount_row: number }
/** A valid look: always the product of `repairLook` or `defaultLook`. */
export interface Look extends Grid { turret?: Turret }
export interface Livery { primary: string; accent: string }

export const LOOK = {
  hull: { rows: 16, half: 8, maxH: 6 },
  turret: { minRows: 6, maxRows: 12, half: 4, maxH: 3 },
  base: { rows: 24, half: 12, maxH: 8 },
  /** Cells of team colour every hull and base carries, counted after mirroring. */
  teamCells: 4,
  /** A livery colour darker than this (relative luminance) is lightened: it would vanish against the ground. */
  minLuminance: 0.08,
  maxWarnings: 6,
} as const;

export const DEFAULT_LIVERY: Livery = { primary: '#8a929c', accent: '#dfe5ec' };
