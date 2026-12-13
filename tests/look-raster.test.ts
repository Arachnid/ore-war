import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import { defaultLook } from '../src/look/defaults';
import { buildModel, roleColour, shade } from '../src/look/model';
import { GROUND, REFERENCE_CELL, drawLook, onGround, previewPng, toPng, type Sprite } from '../src/look/raster';
import type { Look } from '../src/look/types';
import { BASIC } from './helpers';
import { PLAIN, hull } from './look-helpers';

const LIVERY = { primary: '#cf3b30', accent: '#ffb703' }, TEAM = 0x3b82f6;
const gun = { ...BASIC, weapon: 1, cargo: 0 }, hauler = { ...BASIC, weapon: 0, cargo: 1 }, light = { ...BASIC, weapon: 0, cargo: 0 };
const draw = (look: Look, heading = 0, cell = REFERENCE_CELL, turret?: number) => drawLook(look, LIVERY, TEAM, { cell, heading, turret });
/** Pixels of a sprite that are fully opaque (the model, not its shadow), as [x, y, rgb]. */
function solid(s: Sprite): [number, number, number][] {
  const out: [number, number, number][] = [];
  for (let y = 0; y < s.height; y++) for (let x = 0; x < s.width; x++) {
    const i = (y * s.width + x) * 4;
    if (s.rgba[i + 3] === 255) out.push([x, y, (s.rgba[i] << 16) | (s.rgba[i + 1] << 8) | s.rgba[i + 2]]);
  }
  return out;
}
const brightness = (rgb: number) => (rgb >> 16) + ((rgb >> 8) & 255) + (rgb & 255);

describe('block model', () => {
  it('mirrors the written half', () => {
    const m = buildModel(PLAIN());
    expect([m.w, m.d, m.h]).toEqual([16, 16, 3]);
    for (let y = 0; y < 16; y++) for (let x = 0; x < 8; x++) expect(m.cell(x, y)).toEqual(m.cell(15 - x, y));
    expect(m.cell(5, 7)).toEqual({ role: 'T', height: 3 });
    expect(m.cell(0, 0)).toBeNull();
    expect(m.cell(-1, 3)).toBeNull();
    expect(m.cell(3, 16)).toBeNull();
  });
  it('gives each role its colour', () => {
    expect(roleColour('T', LIVERY, TEAM)).toBe(TEAM);
    expect(roleColour('P', LIVERY, TEAM)).toBe(0xcf3b30);
    expect(roleColour('A', LIVERY, TEAM)).toBe(0xffb703);
    expect(brightness(roleColour('S', LIVERY, TEAM))).toBeLessThan(brightness(roleColour('P', LIVERY, TEAM)));
    expect(roleColour('O', LIVERY, TEAM)).toBe(0xd98a3d);
    expect(shade(0xfffe00, 20)).toBe(0xffff14);
    expect(shade(0x050505, -20)).toBe(0x000000);
  });
});

describe('drawLook', () => {
  const block = (h: number): Look => hull({ 7: ['.......T', `0000000${h}`], 8: ['.......T', `0000000${h}`] });
  it('draws a small block near the middle, lit from the left', () => {
    const s = draw(block(1), 0, 192), px = solid(s);
    expect(px.length).toBeGreaterThan(100);
    const xs = px.map((p) => p[0]), mid = s.width / 2;
    expect(Math.min(...xs)).toBeGreaterThan(mid - 16);
    expect(Math.max(...xs)).toBeLessThan(mid + 16);
    const tops = px.filter((p) => brightness(p[2]) > brightness(shade(TEAM, -40)));
    const left = tops.filter((p) => p[0] < mid), right = tops.filter((p) => p[0] >= mid);
    const mean = (a: typeof tops) => a.reduce((n, p) => n + brightness(p[2]), 0) / a.length;
    expect(mean(left)).toBeGreaterThan(mean(right));
  });
  it('draws a taller model higher up the picture, with darker sides', () => {
    const top = (s: Sprite) => s.height - Math.min(...solid(s).map((p) => p[1]));
    expect(top(draw(block(6), 0, 192))).toBeGreaterThan(top(draw(block(1), 0, 192)) + 40);
    const colours = new Set(solid(draw(block(6), 0, 192)).map((p) => p[2]));
    expect([...colours].some((c) => brightness(c) < brightness(TEAM) - 100)).toBe(true);
  });
  it('turns with its heading', () => {
    const arrow = hull({ 2: ['.......T', '00000003'], 3: ['.......T', '00000003'], 10: ['....PPPP', '00001111'], 11: ['....PPPP', '00001111'] });
    const teamY = (h: number) => { const t = solid(draw(arrow, h)).filter((p) => p[2] !== 0 && ((p[2] & 255) > 150)); return t.reduce((n, p) => n + p[1], 0) / t.length; };
    expect(teamY(Math.PI)).toBeGreaterThan(teamY(0) + 8);
    expect(Buffer.from(draw(arrow, 0).rgba).equals(Buffer.from(draw(arrow, 1).rgba))).toBe(false);
  });
  it('draws the turret on top of the hull, pointing where it is told', () => {
    const armed = defaultLook(gun), bare: Look = { colour: armed.colour, height: armed.height };
    const steel = (s: Sprite) => solid(s).filter((p) => (p[2] & 255) > 200 && (p[2] >> 16) > 180); // light steel, not the engine glow
    expect(steel(draw(bare))).toHaveLength(0);
    const ahead = steel(draw(armed)), side = steel(draw(armed, 0, REFERENCE_CELL, Math.PI / 2));
    expect(ahead.length).toBeGreaterThan(10);
    const spanX = (a: typeof ahead) => Math.max(...a.map((p) => p[0])) - Math.min(...a.map((p) => p[0]));
    expect(spanX(side)).toBeGreaterThan(spanX(ahead) + 5);
    // It rests on the hull where it is mounted: a taller hull there carries it higher up the picture.
    const tall: Look = { ...armed, height: armed.height.map((r, y) => (y === armed.turret!.mount_row ? r.slice(0, 7) + '6' : r)) };
    const rise = (s: Sprite) => s.height - Math.min(...steel(s).map((p) => p[1])); // above the foot of the picture
    expect(rise(draw(tall))).toBeGreaterThan(rise(draw(armed)) + 5);
  });
  it('scales with the cell size and leaves a soft shadow on the ground', () => {
    const small = draw(defaultLook(light), 0, 32), big = draw(defaultLook(light), 0, 96);
    expect(big.width).toBeGreaterThan(small.width * 2);
    let shadow = 0;
    for (let i = 3; i < big.rgba.length; i += 4) if (big.rgba[i] > 0 && big.rgba[i] < 255) shadow++;
    expect(shadow).toBeGreaterThan(50);
  });
});

describe('previews', () => {
  it('puts sprites on the ground over a team ring', () => {
    const s = onGround([{ sprite: draw(defaultLook(light)), ring: 30, team: TEAM }]);
    expect((s.rgba[0] << 16) | (s.rgba[1] << 8) | s.rgba[2]).toBe(GROUND);
    expect(solid(s).some((p) => p[2] !== GROUND && (p[2] & 255) > 200 && (p[2] >> 16) < 100)).toBe(true);
    const png = PNG.sync.read(Buffer.from(toPng(s)));
    expect([png.width, png.height]).toEqual([s.width, s.height]);
  });

  // The pictures agents are shown, kept as files so a change in how looks are drawn is seen in review.
  // UPDATE_GOLDEN=1 rewrites them.
  it.each([['gun', gun], ['hauler', hauler], ['light', light], ['base', null]] as const)('the default %s look matches its stored picture', (name, parts) => {
    const png = previewPng(defaultLook(parts), LIVERY, TEAM, parts ? 'bot' : 'base'), file = `tests/fixtures/looks/${name}.png`;
    if (process.env.UPDATE_GOLDEN || !existsSync(file)) writeFileSync(file, png);
    const got = PNG.sync.read(Buffer.from(png)), want = PNG.sync.read(readFileSync(file));
    expect([got.width, got.height]).toEqual([want.width, want.height]);
    let differ = 0;
    for (let i = 0; i < got.data.length; i += 4) if (got.data[i] !== want.data[i] || got.data[i + 1] !== want.data[i + 1] || got.data[i + 2] !== want.data[i + 2]) differ++;
    expect(differ / (got.width * got.height)).toBeLessThan(0.005); // a pixel on an edge may fall either way on another machine
  });
});
