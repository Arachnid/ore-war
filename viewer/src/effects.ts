// Three effects, each built to cost as little as a frame can:
//
// - Tone mapping. Light brighter than the screen can show (snow and sand in full sun, what shines) is rolled off
//   instead of clipped. Khronos PBR Neutral: below about three quarters of full brightness it leaves a colour as it
//   is, so the team colours and the brand's stay what they are. It is a few sums at the end of each pixel's shader.
// - Moving water. The tops of the water shimmer block by block. Its time moves only in frames that are drawn anyway
//   (while the match plays): a paused map is not drawn again for it, so it costs no frames, only a few sums on the
//   pixels that are water. Under the video render's clock its time is the match's, so a frame is the same each time.
// - Ambient occlusion in screen space (GTAO): the creases between things that are not one mesh (a bot on the ground,
//   a tree against a cliff) darken as the blocks' own creases already do (voxels.ts). It reads only the depth the
//   picture was drawn with (no second drawing of the scene), at half size, and is on only where bloom is: never where
//   the page draws in software, and it is the first thing given up when frames come too slowly.
//
// Each has a page parameter: `?tone=0`, `?water=0` (still water), `?ao=0`/`?ao=1`.
import { DepthStencilFormat, DepthTexture, MeshLambertMaterial, NeutralToneMapping, NoToneMapping, UnsignedInt248Type, type Camera, type Scene, type ToneMapping, type WebGLRenderTarget } from 'three';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';

/** The tone mapping, and the exposure that keeps the open as bright as it was without it. */
export const TONE = { mapping: NeutralToneMapping as ToneMapping, exposure: 1.1 } as const;
/** The tone mapping a page's `tone` parameter asks for. */
export const toneOf = (param: string | null): ToneMapping => (param === '0' || param === 'off' ? NoToneMapping : TONE.mapping);

/** How the water moves: how far it brightens and darkens (shares of its colour), how fast (radians a second), and
 *  how often a block catches the sun, and how brightly. */
export const WATER = { shimmer: 0.06, swell: 0.04, speed: 1.6, swellSpeed: 0.7, glint: 0.35, glintShare: 0.4 } as const;

/** The water's time, in seconds: what its shimmer is drawn at. */
export class WaterClock {
  seconds = 0;
  constructor(private still = false) {}
  /** A frame is being drawn `ms` after the last one. `match`: the match's time in seconds when the clock is held by
   *  hand (the video render), which the water then follows exactly. */
  frame(ms: number, match?: number): number {
    if (this.still) return this.seconds;
    if (match !== undefined) return (this.seconds = match);
    // A frame after a pause (or a page in the background) moves the water on by one frame, not by the whole gap.
    this.seconds += Math.min(ms > 0 ? ms : 0, 100) / 1000;
    return this.seconds;
  }
}

/** A material for the tops of the water: the ground's (vertex colours, lit, in shadow), with its blocks shimmering.
 *  `grid`: blocks to a map cell. */
export function waterMaterial(grid: number): MeshLambertMaterial & { time: { value: number } } {
  const time = { value: 0 };
  const m = new MeshLambertMaterial({ vertexColors: true }) as MeshLambertMaterial & { time: { value: number } };
  m.time = time;
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uWaterTime = time;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vWaterXZ;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvWaterXZ = (modelMatrix * vec4(transformed, 1.0)).xz;');
    const f = (n: number) => n.toFixed(4);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vWaterXZ;\nuniform float uWaterTime;')
      .replace('#include <color_fragment>', `#include <color_fragment>
      {
        // One block of water at a time: its own phase, a wave crossing the map, and a slower swell under both.
        vec2 block = floor(vWaterXZ * ${f(grid)});
        float seed = fract(sin(dot(block, vec2(12.9898, 78.233))) * 43758.5453);
        float wave = sin(uWaterTime * ${f(WATER.speed)} + dot(block, vec2(0.55, 0.35)) + seed * 6.2832);
        float swell = sin(uWaterTime * ${f(WATER.swellSpeed)} - dot(block, vec2(0.12, 0.21)));
        float glint = step(${f(1 - WATER.glintShare)}, seed) * pow(max(wave, 0.0), 24.0);
        diffuseColor.rgb *= 1.0 + ${f(WATER.shimmer)} * wave + ${f(WATER.swell)} * swell + ${f(WATER.glint)} * glint;
      }`);
  };
  m.customProgramCacheKey = () => `water:${grid}`;
  return m;
}

/** How the screen-space shade is drawn: in world units (a map cell is 1), as samples per pixel, and how strong. */
export const AO = { radius: 0.9, thickness: 1, distanceExponent: 1.5, scale: 1, samples: 8, denoiseSamples: 4, denoiseRings: 2, intensity: 0.8 } as const;

export type AoMode = 'on' | 'off' | 'auto';
export const aoMode = (param: string | null): AoMode => (param === '1' || param === 'on' ? 'on' : param === '0' || param === 'off' ? 'off' : 'auto');
/** Is the shade in screen space on at the start? When asked; never when refused; otherwise only where the glow is on
 *  and the page does not draw in software (`soft`), since in software it costs more than the scene itself. */
export const aoAtStart = (mode: AoMode, glow: boolean, soft: boolean): boolean => mode === 'on' || (mode === 'auto' && glow && !soft);

/** A depth (and stencil) texture for a target the scene is drawn into, for the screen-space shade to read. */
export function depthFor(target: WebGLRenderTarget): void {
  const depth = new DepthTexture(target.width, target.height);
  depth.format = DepthStencilFormat;
  depth.type = UnsignedInt248Type;
  target.depthTexture = depth;
}

/** GTAO from the depth the scene was just drawn with, at half size. Normals are worked out from the depth, so the
 *  scene is drawn once, as without it. */
export class HalfAoPass extends GTAOPass {
  constructor(scene: Scene, camera: Camera, width: number, height: number) {
    // A depth texture in hand from the start, so that it never draws the scene again for one of its own.
    super(scene, camera, Math.max(1, width >> 1), Math.max(1, height >> 1), { depthTexture: new DepthTexture(1, 1) });
    this.updateGtaoMaterial({ radius: AO.radius, thickness: AO.thickness, distanceExponent: AO.distanceExponent, scale: AO.scale, samples: AO.samples });
    this.updatePdMaterial({ samples: AO.denoiseSamples, rings: AO.denoiseRings });
    this.blendIntensity = AO.intensity;
  }
  override setSize(width: number, height: number): void { super.setSize(Math.max(1, width >> 1), Math.max(1, height >> 1)); }
  // The scene was drawn into whichever of the composer's two targets is being read: its depth is the one to use.
  override render(...args: Parameters<GTAOPass['render']>): void {
    const read = args[2] as WebGLRenderTarget;
    if (read.depthTexture && this.depthTexture !== read.depthTexture) this.setGBuffer(read.depthTexture);
    super.render(...args);
  }
}
