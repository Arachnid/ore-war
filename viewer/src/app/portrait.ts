// A design's voxel look as a small picture for the pages: drawn with the same rasteriser as the picture an agent gets
// back when it saves a design (src/look/raster.ts), in its side's colours, turned three-quarters to the viewer.
import type { Parts } from '../../../src/config';
import { defaultLook } from '../../../src/look/defaults';
import { drawLook } from '../../../src/look/raster';
import { DEFAULT_LIVERY, type Livery, type Look } from '../../../src/look/types';

/** A canvas of a look (or the default look for its parts), `cell` pixels to a map cell. */
export function portrait(look: Look | undefined, parts: Parts | null, livery: Livery = DEFAULT_LIVERY, team = 0x888888, cell = 72, label = ''): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.className = 'portrait';
  canvas.setAttribute('role', 'img');
  if (label) canvas.setAttribute('aria-label', label);
  try {
    const s = drawLook(look ?? defaultLook(parts), livery, team, { cell, heading: (-3 * Math.PI) / 4 });
    canvas.width = s.width; canvas.height = s.height;
    canvas.getContext('2d')?.putImageData(new ImageData(Uint8ClampedArray.from(s.rgba), s.width, s.height), 0, 0);
  } catch { canvas.width = canvas.height = 1; } // a look that cannot be drawn: an empty picture rather than none
  return canvas;
}
