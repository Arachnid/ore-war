// Bloom: what shines (fire, bolts, sparks, lamps) bleeds light into what is round it. It is a blur over the whole
// picture on every frame drawn, which a graphics card does for next to nothing and a machine drawing in software
// (CI, phones that cannot keep up) does slowly. So: `?bloom=1` always (the video render asks for it), `?bloom=0`
// never, and with neither it is on unless the page draws in software, and is turned off for good if frames come
// too slowly while the match plays.
import { HalfFloatType, Vector2, WebGLRenderTarget, type Camera, type Scene, type WebGLRenderer } from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';

/** How bright what shines is drawn with bloom on: over 1, so that it alone passes the threshold, not sunlit ground. */
export const SHINE = 1.8;
/** How strong the glow is, how far it spreads, and how bright a pixel must be to glow. */
export const STRENGTH = 0.5, RADIUS = 0.4, THRESHOLD = 1;
/** Frames watched before deciding, and the slowest middle frame time that keeps bloom on, in milliseconds. */
export const WATCH_FRAMES = 45, SLOWEST_MS = 40;

export type BloomMode = 'on' | 'off' | 'auto';
/** The mode a page's `bloom` parameter asks for. */
export function bloomMode(param: string | null): BloomMode {
  return param === '1' || param === 'on' ? 'on' : param === '0' || param === 'off' ? 'off' : 'auto';
}
/** Does this graphics renderer (WEBGL_debug_renderer_info's name) draw in software? */
export function software(renderer: string): boolean {
  return /swiftshader|llvmpipe|softpipe|software|basic render driver/i.test(renderer);
}
/** Is bloom on at the start? */
export function bloomAtStart(mode: BloomMode, renderer: string): boolean {
  return mode === 'on' || (mode === 'auto' && !software(renderer));
}

/** Watches how long frames take while the match plays, and says when they are too slow to keep bloom. */
export class FrameWatch {
  private times: number[] = [];
  /** Note a frame drawn `ms` after the last one, while the match was playing. True once bloom should go. */
  note(ms: number): boolean {
    if (!(ms > 0) || ms > 1000) return false; // the first frame, or a page that was in the background
    this.times.push(ms);
    if (this.times.length < WATCH_FRAMES) return false;
    const middle = [...this.times].sort((a, b) => a - b)[this.times.length >> 1];
    this.times = [];
    return middle > SLOWEST_MS;
  }
}

/** Draws the picture through a bloom pass. */
export class Bloom {
  private composer: EffectComposer;
  constructor(renderer: WebGLRenderer, world: Scene, eye: Camera) {
    // Its own target with a stencil: the see-through shapes of hidden units (scene.ts) are drawn by the stencil.
    const size = renderer.getDrawingBufferSize(new Vector2());
    this.composer = new EffectComposer(renderer, new WebGLRenderTarget(Math.max(1, size.x), Math.max(1, size.y), { type: HalfFloatType, stencilBuffer: true, samples: 4 }));
    this.composer.addPass(new RenderPass(world, eye));
    this.composer.addPass(new UnrealBloomPass(new Vector2(256, 256), STRENGTH, RADIUS, THRESHOLD));
    this.composer.addPass(new OutputPass());
  }
  setSize(width: number, height: number, ratio: number): void { this.composer.setPixelRatio(ratio); this.composer.setSize(width, height); }
  render(): void { this.composer.render(); }
  dispose(): void { this.composer.dispose(); }
}

/** The name of the graphics renderer a WebGL renderer draws with, or '' if the browser will not say. */
export function rendererName(renderer: WebGLRenderer): string {
  const gl = renderer.getContext(), info = gl.getExtension('WEBGL_debug_renderer_info');
  return String((info && gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) || gl.getParameter(gl.RENDERER) || '');
}
