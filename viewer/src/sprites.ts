// Placeholder sprites, drawn in code. Each bot is two layers: a hull that takes the
// faction colour, and details (tracks, barrel, bin, dish) that do not. All point north.
import { Graphics, Rectangle, type Renderer, type Texture } from 'pixi.js';
import type { Parts } from '../../src/config';
import { COLOURS } from '../../src/palette';

export const CELL = 32;
const DARK = 0x15181c, STEEL = 0x8a929c, LIGHT = 0xdfe5ec;

export type BotClass = 'gun' | 'hauler' | 'light';
export function classOf(p: Parts): BotClass { return p.weapon > 0 ? 'gun' : p.cargo > 0 ? 'hauler' : 'light'; }

export class Sprites {
  private cache = new Map<string, Texture>();
  constructor(private renderer: Renderer) {}

  private bake(key: string, size: number, draw: (g: Graphics) => void): Texture {
    let t = this.cache.get(key);
    if (!t) {
      const g = new Graphics();
      draw(g);
      t = this.renderer.generateTexture({ target: g, frame: new Rectangle(-size / 2, -size / 2, size, size), resolution: 4, antialias: true });
      g.destroy();
      this.cache.set(key, t);
    }
    return t;
  }

  hull(c: BotClass): Texture {
    return this.bake(`hull:${c}`, CELL, (g) => {
      if (c === 'gun') g.roundRect(-8, -11, 16, 22, 3).fill(0xffffff);
      else if (c === 'hauler') g.roundRect(-9, -12, 18, 9, 2).fill(0xffffff).rect(-10, -2, 20, 13).fill(0xffffff);
      else g.poly([0, -11, 9, -4, 9, 6, 0, 11, -9, 6, -9, -4]).fill(0xffffff);
    });
  }

  detail(p: Parts): Texture {
    return this.bake(`detail:${JSON.stringify(p)}`, CELL, (g) => {
      const c = classOf(p);
      if (c === 'gun') {
        g.rect(-12, -12, 4, 24).fill(DARK).rect(8, -12, 4, 24).fill(DARK); // tracks
        for (let y = -10; y < 12; y += 4) g.rect(-12, y, 4, 1).fill(0x3a4048).rect(8, y, 4, 1).fill(0x3a4048);
        g.circle(0, 1, 5.5).fill({ color: DARK, alpha: 0.55 }).circle(0, 1, 4).fill(STEEL);
        if (p.weapon > 1) g.rect(-3, -15, 2, 15).fill(LIGHT).rect(1, -15, 2, 15).fill(LIGHT);
        else g.rect(-1, -14, 2, 14).fill(LIGHT);
      } else if (c === 'hauler') {
        for (const [x, y] of [[-13, -11], [10, -11], [-13, 4], [10, 4]]) g.roundRect(x, y, 3, 7, 1).fill(DARK); // wheels
        g.rect(-6, -10, 12, 3).fill({ color: 0x9bd3ff, alpha: 0.85 }); // cab window
        g.rect(-8, 0, 16, 9).fill({ color: DARK, alpha: 0.7 }); // bin
        if (p.cargo > 1) g.rect(-8, 4, 16, 1).fill({ color: 0xffffff, alpha: 0.25 });
      } else {
        g.circle(0, 0, 4).fill({ color: DARK, alpha: 0.6 });
        g.poly([0, -9, 3, -5, -3, -5]).fill({ color: DARK, alpha: 0.7 }); // nose
      }
      if (p.plant > 1) g.rect(-15, -4, 5, 9).fill(0x2f6fd0).rect(10, -4, 5, 9).fill(0x2f6fd0).rect(-15, 0, 5, 1).fill(0x9ec5ff).rect(10, 0, 5, 1).fill(0x9ec5ff);
      if (p.antenna > 1) g.circle(0, c === 'gun' ? 8 : 0, 2 + p.antenna).stroke({ width: 1.2, color: LIGHT }).circle(0, c === 'gun' ? 8 : 0, 1.2).fill(LIGHT);
      if (p.hitch > 0) g.rect(-1, 11, 2, 4).fill(STEEL).rect(-3, 14, 6, 1.5).fill(STEEL);
    });
  }

  baseHull(): Texture {
    return this.bake('base:hull', CELL * 1.5, (g) => {
      g.poly([-13, -20, 13, -20, 20, -13, 20, 13, 13, 20, -13, 20, -20, 13, -20, -13]).fill(0xffffff);
    });
  }
  baseDetail(): Texture {
    return this.bake('base:detail', CELL * 1.5, (g) => {
      g.poly([-13, -20, 13, -20, 20, -13, 20, 13, 13, 20, -13, 20, -20, 13, -20, -13]).stroke({ width: 2, color: DARK, alpha: 0.9 });
      g.roundRect(-12, -12, 24, 24, 3).fill({ color: DARK, alpha: 0.72 });
      for (const [x, y] of [[-16, -16], [16, -16], [-16, 16], [16, 16]]) g.circle(x, y, 3.5).fill(STEEL).circle(x, y, 1.5).fill(DARK);
      g.circle(0, 0, 7).stroke({ width: 1.5, color: LIGHT }).circle(0, 0, 3.5).stroke({ width: 1.2, color: LIGHT }).circle(0, 0, 1.5).fill(LIGHT); // the radio
      g.rect(-10, 8, 20, 2).fill({ color: 0xffd23f, alpha: 0.8 }); // factory door
    });
  }

  wreck(): Texture {
    return this.bake('wreck', CELL, (g) => {
      g.poly([-9, -8, 2, -11, 9, -5, 8, 7, -1, 10, -10, 5]).fill(0x3b3f45).stroke({ width: 1, color: DARK });
      g.moveTo(-5, -4).lineTo(4, 5).stroke({ width: 1.5, color: COLOURS.wreck }).moveTo(4, -5).lineTo(-4, 4).stroke({ width: 1.5, color: COLOURS.wreck });
      g.circle(5, -3, 1.3).fill(0xff8a3d);
    });
  }

  ore(): Texture {
    return this.bake('ore', CELL, (g) => {
      for (const [x, y, s] of [[-5, 2, 7], [4, -3, 6], [5, 6, 4.5], [-3, -7, 4]]) {
        g.poly([x, y - s, x + s * 0.7, y, x, y + s * 0.8, x - s * 0.7, y]).fill(COLOURS.ore);
        g.poly([x, y - s, x + s * 0.7, y, x, y]).fill({ color: 0xffffff, alpha: 0.28 });
      }
    });
  }
  crystal(): Texture {
    return this.bake('crystal', CELL, (g) => {
      g.ellipse(0, 2, 11, 8).fill({ color: COLOURS.crystal, alpha: 0.35 }).ellipse(0, 2, 8, 5.5).fill(COLOURS.crystal);
      g.ellipse(-2, 0, 3, 1.6).fill({ color: 0xffffff, alpha: 0.45 });
    });
  }
}
