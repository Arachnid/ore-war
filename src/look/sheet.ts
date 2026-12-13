// A contact sheet of whole fleets, one band per fleet: each unit close up, then the same units at map size.
// For judging what models design (scripts/look-trial.ts). Pictures only: names and numbers go in the text beside it.
import { GROUND, REFERENCE_CELL, drawLook, onGround, toPng, type Sprite } from './raster';
import { LOOK, type Livery, type Look } from './types';

export interface SheetFleet { livery: Livery; team: number; units: Look[]; base: Look }

const BASE_SCALE = LOOK.base.half / LOOK.hull.half;

/** Sprites one above another, left-aligned, on the ground colour. */
function stack(rows: Sprite[]): Sprite {
  const width = Math.max(...rows.map((r) => r.width)), height = rows.reduce((n, r) => n + r.height, 0);
  const out: Sprite = { width, height, rgba: new Uint8Array(width * height * 4) };
  for (let i = 0; i < width * height; i++) out.rgba.set([GROUND >> 16, (GROUND >> 8) & 255, GROUND & 255, 255], i * 4);
  let top = 0;
  for (const r of rows) {
    for (let y = 0; y < r.height; y++) out.rgba.set(r.rgba.subarray(y * r.width * 4, (y + 1) * r.width * 4), ((top + y) * width) * 4);
    top += r.height;
  }
  return out;
}

export function sheetPng(fleets: SheetFleet[]): Uint8Array {
  if (!fleets.length) throw new Error('a sheet needs at least one fleet');
  const band = (f: SheetFleet, cell: number, headings: number[]) => onGround([
    ...f.units.flatMap((look) => headings.map((heading) => ({ sprite: drawLook(look, f.livery, f.team, { cell, heading, turret: heading - 0.5 }), ring: cell * 0.62, team: f.team }))),
    { sprite: drawLook(f.base, f.livery, f.team, { cell, heading: 0 }), ring: cell * BASE_SCALE * 0.62, team: f.team },
  ]);
  return toPng(stack(fleets.flatMap((f) => [band(f, REFERENCE_CELL * 3, [0.6]), band(f, REFERENCE_CELL, [0, 2.2])])));
}
