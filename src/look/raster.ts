// Draws a look to pixels without a graphics library: the picture an agent gets back when it saves a design.
// The model is drawn as a stack of slices seen from a tilted camera, each slice a little higher up the picture
// than the one below, which is also how the first viewer mock-ups drew it. Hard-edged on purpose.
import { PNG } from 'pngjs';
import { buildModel, roleColour, shade, type Model } from './model';
import { LOOK, type Grid, type Livery, type Look } from './types';

export interface Sprite { width: number; height: number; rgba: Uint8Array }

/** How much the camera's tilt squashes the ground, and how far up the picture one block of height goes, in block widths. */
export const TILT = 0.72, LIFT = 0.95;
/** Pixels per map cell at which looks are judged: the reference size for previews and sheets. */
export const REFERENCE_CELL = 48;
const BLOCKS_PER_CELL = LOOK.hull.half * 2;

interface Part { model: Model; grid: Grid; rot: number; ox: number; oy: number; z0: number; px: number; py: number }

function put(s: Sprite, x: number, y: number, rgb: number, alpha = 255): void {
  if (x < 0 || y < 0 || x >= s.width || y >= s.height) return;
  const i = (y * s.width + x) * 4, a = alpha / 255, old = s.rgba[i + 3] / 255;
  s.rgba[i] = Math.round(((rgb >> 16) & 255) * a + s.rgba[i] * (1 - a));
  s.rgba[i + 1] = Math.round(((rgb >> 8) & 255) * a + s.rgba[i + 1] * (1 - a));
  s.rgba[i + 2] = Math.round((rgb & 255) * a + s.rgba[i + 2] * (1 - a));
  s.rgba[i + 3] = Math.round((a + old * (1 - a)) * 255);
}

/**
 * A look seen from the tilted camera, on a transparent ground, with its shadow.
 * `cell`: pixels per map cell (a bot is one cell wide, 16 blocks). `heading`: radians clockwise from north.
 * `turret`: where the gun points, the same way; left out, it points ahead.
 */
export function drawLook(look: Look, livery: Livery, team: number, opts: { cell: number; heading: number; turret?: number }): Sprite {
  const b = opts.cell / BLOCKS_PER_CELL; // pixels per block
  const hull = buildModel(look), parts: Part[] = [{ model: hull, grid: look, rot: opts.heading, ox: 0, oy: 0, z0: 0, px: hull.w / 2, py: hull.d / 2 }];
  if (look.turret) {
    const t = buildModel(look.turret), off = look.turret.mount_row + 0.5 - hull.d / 2;
    const under = hull.cell(hull.w / 2, look.turret.mount_row) ?? hull.cell(hull.w / 2 - 1, look.turret.mount_row);
    parts.push({ model: t, grid: look.turret, rot: opts.turret ?? opts.heading, ox: -Math.sin(opts.heading) * off, oy: Math.cos(opts.heading) * off, z0: under ? under.height : 0, px: t.w / 2, py: look.turret.pivot_row + 0.5 });
  }
  const reach = Math.max(...parts.map((p) => Math.hypot(p.ox, p.oy) + Math.hypot(Math.max(p.px, p.model.w - p.px), Math.max(p.py, p.model.d - p.py))));
  const top = Math.max(...parts.map((p) => p.z0 + p.model.h));
  const half = Math.ceil(reach * b) + 2, rise = Math.ceil(top * LIFT * b) + 2, low = Math.ceil(reach * b * TILT) + 3;
  const s: Sprite = { width: half * 2, height: rise + low * 2, rgba: new Uint8Array(half * 2 * (rise + low * 2) * 4) };
  const cx = half, cy = rise + low;

  // One slice of one part: every pixel whose spot on the ground, at this height, falls in a column that reaches it.
  const slice = (p: Part, z: number, paint: (x: number, y: number, mx: number, my: number) => void) => {
    const cos = Math.cos(p.rot), sin = Math.sin(p.rot);
    for (let y = 0; y < s.height; y++) for (let x = 0; x < s.width; x++) {
      const gx = (x + 0.5 - cx) / b - p.ox, gy = (y + 0.5 - cy + z * LIFT * b) / (b * TILT) - p.oy;
      const mx = Math.floor(cos * gx + sin * gy + p.px), my = Math.floor(-sin * gx + cos * gy + p.py);
      const c = p.model.cell(mx, my);
      if (c && c.height > z - p.z0) paint(x, y, mx, my);
    }
  };
  const dx = Math.round(0.1 * opts.cell), dy = Math.round(0.07 * opts.cell);
  for (const p of parts) slice(p, p.z0, (x, y) => { if (s.rgba[((y + dy) * s.width + x + dx) * 4 + 3] === 0) put(s, x + dx, y + dy, 0x000000, 105); });

  const steps = Math.max(1, Math.ceil(LIFT * b)); // slices per block of height: one per pixel of rise, so no gaps
  for (const p of parts) {
    // The model's neighbour towards the left of the picture, for the lit edge; and towards the right, for the dim one.
    const lx = Math.round(-Math.cos(p.rot)), ly = Math.round(Math.sin(p.rot));
    for (let k = 0; k < p.model.h * steps; k++) {
      const zin = k / steps;
      slice(p, p.z0 + zin, (x, y, mx, my) => {
        const c = p.model.cell(mx, my)!, base = roleColour(c.role, livery, team);
        if (zin < c.height - 1 + (steps - 1) / steps - 1e-9) { put(s, x, y, shade(base, -58 - Math.round((c.height - zin) * 5))); return; }
        if (c.role === 'G') { put(s, x, y, base); return; }
        const left = p.model.cell(mx + lx, my + ly), right = p.model.cell(mx - lx, my - ly);
        const edge = (left ? left.height : 0) < c.height ? 20 : (right ? right.height : 0) < c.height ? -14 : 0;
        put(s, x, y, shade(base, (c.height - 3) * 6 + edge));
      });
    }
  }
  return s;
}

function blit(dst: Sprite, src: Sprite, left: number, top: number): void {
  for (let y = 0; y < src.height; y++) for (let x = 0; x < src.width; x++) {
    const i = (y * src.width + x) * 4;
    if (src.rgba[i + 3]) put(dst, left + x, top + y, (src.rgba[i] << 16) | (src.rgba[i + 1] << 8) | src.rgba[i + 2], src.rgba[i + 3]);
  }
}
/** The ring the viewer draws under every unit in its team colour. */
function ring(dst: Sprite, cx: number, cy: number, r: number, colour: number): void {
  const width = Math.max(1.5, r * 0.07);
  for (let y = Math.floor(cy - r * TILT) - 2; y <= cy + r * TILT + 2; y++) for (let x = Math.floor(cx - r) - 2; x <= cx + r + 2; x++) {
    const dist = Math.hypot(x + 0.5 - cx, (y + 0.5 - cy) / TILT);
    if (Math.abs(dist - r) <= width / 2) put(dst, x, y, colour, 230);
  }
}

export const GROUND = 0x2b3038;
/** A picture of several sprites in a row on the map's ground, each over its team ring. Sprites are centred on their ground point. */
export function onGround(items: { sprite: Sprite; ring: number; team: number }[], pad = 8): Sprite {
  const width = items.reduce((n, it) => n + it.sprite.width + pad, pad), height = Math.max(...items.map((it) => it.sprite.height)) + pad * 2;
  const out: Sprite = { width, height, rgba: new Uint8Array(width * height * 4) };
  for (let i = 0; i < width * height; i++) { out.rgba[i * 4] = GROUND >> 16; out.rgba[i * 4 + 1] = (GROUND >> 8) & 255; out.rgba[i * 4 + 2] = GROUND & 255; out.rgba[i * 4 + 3] = 255; }
  let x = pad;
  for (const it of items) {
    const top = height - pad - it.sprite.height, low = Math.ceil(it.sprite.width / 2 * TILT) + 1; // the ground centre sits `low` above the sprite's foot
    ring(out, x + it.sprite.width / 2, top + it.sprite.height - low, it.ring, it.team);
    blit(out, it.sprite, x, top);
    x += it.sprite.width + pad;
  }
  return out;
}

export function toPng(s: Sprite): Uint8Array {
  const png = new PNG({ width: s.width, height: s.height });
  png.data.set(s.rgba);
  return new Uint8Array(PNG.sync.write(png));
}

/** What an agent is shown when it saves a look: a close-up, and the unit at map size facing two ways. */
export function previewPng(look: Look, livery: Livery, team: number, kind: 'bot' | 'base'): Uint8Array {
  const size = kind === 'base' ? LOOK.base.half / LOOK.hull.half : 1; // a base is one and a half cells wide
  const item = (cell: number, heading: number, turret?: number) => ({ sprite: drawLook(look, livery, team, { cell, heading, turret }), ring: cell * size * 0.62, team });
  return toPng(onGround([item(REFERENCE_CELL * 4, 0.6, 0.2), item(REFERENCE_CELL, 0), item(REFERENCE_CELL, 2.4)]));
}
