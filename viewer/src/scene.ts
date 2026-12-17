// The map: terrain, deposits, wrecks, units and what they are doing, at the controller's playback position.
// Draws the true state of the match, or (controller.state.view) the match as one faction knew it: fog over the
// cells off its map, the ground out of its sight dimmed, only what its base and linked bots can see drawn live,
// its own bots out of contact and other factions' units out of sight as grey ghosts where it last knew them, and deposits with the amounts it last saw.
//
// It is a 3D scene (three.js): the ground, the units and the deposits are blocks, lit by one sun; the marks that
// lie on the ground (rings, shots, the edge of sight) are flat ink (ink.ts); bars, labels and badges are drawn on
// a 2D canvas over it, where each unit is on the screen. One map cell is one unit of the world, x across and z
// down the map, y up.
import {
  AlwaysStencilFunc, AmbientLight, BoxGeometry, BufferAttribute, BufferGeometry, Color, DataTexture, DirectionalLight, GreaterDepth, Group, HemisphereLight, InstancedMesh,
  KeepStencilOp, Matrix4, Mesh, MeshBasicMaterial, MeshLambertMaterial, NearestFilter, NotEqualStencilFunc, PlaneGeometry, Quaternion, RGBAFormat, ReplaceStencilOp, SRGBColorSpace,
  PerspectiveCamera, Scene as World, Vector3, WebGLRenderer, type Material,
} from 'three';
import { COLOURS } from '../../src/palette';
import { TICKS_PER_SECOND, ZOOM_MAX, ZOOM_MIN, type Camera, type Controller } from './controller';
import { Ink } from './ink';
import { Tracks, wear } from './tracks';
import { AIM_HOLD, AIM_RETURN, BUILD_TICKS, DEBRIS_PIECES, DEBRIS_TICKS, bearing, buildIn, debris, glow, recoil, turretBearing } from './motion';
import type { ReplayModel, UnitView } from './model';
import type { FactionSight } from './resim-client';
import { SightFeed, type SightNow } from './sight';
import type { Grid } from '../../src/look/types';
import { columns, gridMesh, linear, turretSeat, voxelMesh, type MeshData } from './voxels';
import { biomeOf, type BiomePalette } from './biomes';
import { FINE, GROUND_TOP, TSUB, groundMesh, sceneryMesh, splitWater, type CellMesh } from './terrain';
import { fall, fallBearing, shake, stumpBlocks, treeBlocks } from './trees';
import { Bloom, FrameWatch, SHINE, bloomAtStart, bloomMode, rendererName, software } from './bloom';
import { TONE, WaterClock, aoAtStart, aoMode, toneOf, waterMaterial } from './effects';
import { BOLT_TICKS, CHIP_TICKS, FALL_RATE, FIRE_TICKS, Fx, SCORCH_TICKS, SMOKE_START, SMOKE_TICKS, SPARK_TICKS, armingLight, baseFall, blast, chips, detonation, fallLight, fallShake, scorch, shake as blastShake, shot } from './fx';
/** A facing (the game's direction numbers) as eighths of a turn clockwise from north. */
const EIGHTHS = [0, 2, 4, 6, 1, 3, 5, 7];
import { placeTags, type Tag } from './tags';

/** Screen pixels to a map cell at zoom 1, at the middle of the view. */
export const CELL = 32;
/** How wide the camera sees, in degrees: narrow, so that the far side of the map is not much smaller than the near. */
const FOV = 24;
const BOT_SIZE = 0.9, BASE_SIZE = 1.9; // how wide a model stands, in cells
const PULSE_TICKS = 6, SHOT_TICKS = 1.5;
const OPEN_PULSE = 6;
/** Units mark the stencil where they are seen; see-through shapes (xray) are drawn only where no unit is seen. */
const SEEN = { stencilWrite: true, stencilRef: 1, stencilFunc: AlwaysStencilFunc, stencilZPass: ReplaceStencilOp } as const;
const FOG_UNKNOWN = 0.05, FOG_UNSEEN = 0.42, GHOST = 0x9aa5b4;
/** How strong each light is: the one that falls on everything alike, the sky's soft light, and the sun. */
export const LIGHT = { flat: 0.2, sky: 0.85, sun: 3.0 } as const;

/** What the map is drawing, as data: for tests and scripts. */
export interface Drawn {
  /** The tick the map last drew. */
  tick: number;
  view: 'truth' | number; fog: boolean; waiting: boolean; lag: number;
  units: number[]; hiddenUnits: number[]; wrecks: number[];
  ghosts: { id: number; x: number; y: number }[];
  deposits: { x: number; y: number; amount: number; remembered: boolean }[];
  /** Radio rings drawn at the last frame drawn, by sender; and bearings heard by the viewing faction's base. */
  pulses: number[]; heard: number;
}
/** `turret`: the part that turns to aim, where it sits when it is still, and the bearing it points on now (radians). */
interface UnitModel { box: Group; turn: Group; meshes: Mesh[]; height: number; view: UnitView; key: string; turret: { mesh: Mesh; home: Vector3; bearing: number } | null }
interface GhostModel { box: Group; x: number; y: number }

function hash(x: number, y: number): number {
  let h = (x * 374761393 + y * 668265263) | 0;
  h = (h ^ (h >>> 13)) * 1274126177;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function shade(colour: number, by: number): number {
  const ch = (s: number) => Math.max(0, Math.min(255, ((colour >> s) & 255) + by));
  return (ch(16) << 16) | (ch(8) << 8) | ch(0);
}
function healthColour(frac: number): string { return frac > 0.6 ? '#4ade80' : frac > 0.3 ? '#facc15' : '#f87171'; }
const css = (c: number) => `#${c.toString(16).padStart(6, '0')}`;

function geometry(m: MeshData): BufferGeometry {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(m.position, 3));
  g.setAttribute('normal', new BufferAttribute(m.normal, 3));
  g.setAttribute('color', new BufferAttribute(m.colour, 3));
  g.setIndex(new BufferAttribute(m.index, 1));
  return g;
}

export class Scene {
  /** The size of the map's part of the page, in CSS pixels. */
  readonly screen = { width: 1, height: 1 };
  private renderer!: WebGLRenderer;
  private world = new World();
  private eye = new PerspectiveCamera(FOV, 1, 0.1, 1000);
  private lit = new MeshLambertMaterial({ vertexColors: true });
  private waterTop = waterMaterial(TSUB);
  private water = new WaterClock();
  /** Whether the glow was left to the page (no `?bloom=`): only then may slow frames take it away. */
  private glowAuto = true;
  private dim = new MeshLambertMaterial({ vertexColors: true, color: 0x6f6f6f, ...SEEN });
  /** Live units: as `lit`, and marking where they are seen, so that their see-through shapes are not drawn over them. */
  private unitLit = new MeshLambertMaterial({ vertexColors: true, ...SEEN });
  private faint = new MeshLambertMaterial({ vertexColors: true, transparent: true, opacity: 0.55 });
  private ghostly = new MeshLambertMaterial({ color: GHOST, transparent: true, opacity: 0.45 });
  /** The glowing blocks of a look (lamps, engines): drawn again over the model, unlit, so that they shine in shadow too. */
  private glowing = new MeshBasicMaterial({ vertexColors: true, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  /** The pieces of what has just been destroyed. */
  private pieces = new InstancedMesh(new BoxGeometry(1, 1, 1), new MeshLambertMaterial(), 512);
  private shaken = 0;
  /** The glow pass (bloom.ts), while it is on; and, when the page left it to us, the watch that turns it off on a slow machine. */
  private bloom: Bloom | null = null;
  private bloomWatch: FrameWatch | null = null;
  private glowNow = 1;
  private depositCells: Map<string, { kind: string }> | null = null;
  private depositAt(x: number, y: number): { kind: string } | undefined {
    this.depositCells ??= new Map(this.model.map.deposits.map((d) => [`${d.x},${d.y}`, d]));
    return this.depositCells.get(`${x},${y}`);
  }
  private shown3d = { building: [] as number[], pieces: 0 };
  /** Fire, smoke, sparks and chips (fx.ts). */
  private fx!: Fx;
  private land!: Mesh;
  /** The ground and the scenery on it: each mesh with its colours with no fog on them and the map cell of each corner. */
  private lands: { mesh: Mesh; colour: Float32Array; cellOf: Uint32Array }[] = [];
  private biome!: BiomePalette;
  /** The picture of open ground, and its colours with no fog on them. */
  private flat!: { texture: DataTexture; base: Uint8Array; worn: Uint8Array; width: number };
  private tracks!: Tracks;
  /** A tree in each forest cell, leaning from a pivot at its foot, and the stump it leaves when felled. */
  private trees: { cell: number; x: number; y: number; tree: Mesh; stump: Mesh }[] = [];
  /** Trees and stumps a faction remembers but cannot see now: dimmed as the ground is. */
  private xrays = new Map<number, Material>();
  private treeDim = new MeshLambertMaterial({ vertexColors: true, color: new Color(FOG_UNSEEN, FOG_UNSEEN, FOG_UNSEEN) });
  private fogOn = false;
  /** Marks on the ground, under the units; marks in the air among them; marks drawn over everything. */
  private under = new Ink(0.03, false, 1);
  private air = new Ink(0.4, false, 2);
  readonly over = new Ink(0.05, true, 3);
  private hud!: CanvasRenderingContext2D;
  private shapes = new Map<string, BufferGeometry>();
  private ghosts = new Map<number, GhostModel>();
  private applied: { faction: number | null; sight: FactionSight | null } = { faction: null, sight: null };
  private seen: SightNow = { faction: null, sight: null, lag: 0, waiting: false, error: null };
  private depositAmounts: { amount: number; remembered: boolean }[] = [];
  private pulsesDrawn: number[] = [];
  private heardDrawn = 0;
  private units = new Map<number, UnitModel>();
  private wrecks = new Map<number, Mesh>();
  private deposits: Mesh[] = [];
  private shown = -1;
  private next = new Map<number, number[]>();
  private canvas!: HTMLCanvasElement;
  private host!: HTMLElement;
  private frames: (() => void)[] = [];
  private befores: (() => void)[] = [];
  /** The aftermath the shadows were last drawn for. */
  private shadowAfter = 0;
  /** How long the frame being drawn follows the one before it, in milliseconds. */
  deltaMS = 0;
  /** What the last frame drawn showed (see init's frame loop), and a number for each sight it has shown. */
  private lastKey = '';
  /** Units named in a banner over them (cut-graphics.ts): their ground tags are left out. */
  bannered: ReadonlySet<number> = new Set();
  /** The units (and ghosts) whose name tags the last frame drew: for tests. */
  tagged: number[] = [];
  /** How many pictures have been drawn: for tests. */
  pictures = 0;
  private sightIds = new WeakMap<object, number>();
  private sightCount = 0;
  private sightId(sight: object | null): number {
    if (!sight) return 0;
    let id = this.sightIds.get(sight);
    if (id === undefined) this.sightIds.set(sight, id = ++this.sightCount);
    return id;
  }
  private sized = '';
  /** When the window last changed size (performance.now()), or never. */
  private windowSized = -Infinity;

  constructor(private model: ReplayModel, private ctl: Controller, readonly sight: SightFeed = new SightFeed(ctl)) {}

  async init(canvas: HTMLCanvasElement, host: HTMLElement): Promise<void> {
    this.canvas = canvas;
    this.host = host;
    this.renderer = new WebGLRenderer({ canvas, antialias: true, stencil: true });
    this.biome = biomeOf(this.model.map);
    this.renderer.setClearColor(this.biome.clear);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.autoUpdate = false; // shadows are drawn again only when something has moved (see draw)
    const page = new URLSearchParams(location.search), mode = bloomMode(page.get('bloom')), aoAsked = aoMode(page.get('ao')), gpu = rendererName(this.renderer);
    // Light past what the screen can show rolls off rather than clipping (effects.ts).
    this.renderer.toneMapping = toneOf(page.get('tone'));
    this.renderer.toneMappingExposure = TONE.exposure;
    const glow = bloomAtStart(mode, gpu), ao = aoAtStart(aoAsked, glow, software(gpu));
    if (glow || ao) this.bloom = new Bloom(this.renderer, this.world, this.eye, { glow, ao });
    this.glowAuto = mode === 'auto';
    if ((mode === 'auto' && glow) || (aoAsked === 'auto' && ao)) this.bloomWatch = new FrameWatch();
    this.water = new WaterClock(page.get('water') === '0' || matchMedia?.('(prefers-reduced-motion: reduce)').matches);
    const over = document.createElement('canvas');
    over.id = 'map-hud';
    over.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none';
    canvas.after(over);
    this.hud = over.getContext('2d')!;

    const m = this.model.map, span = Math.hypot(m.width, m.height);
    // Less of the light that falls on everything alike, more from the sun and the sky: the same brightness in the
    // open, with shade that reads as shade. (Until 2026-12-16: 0.35 flat, 0.75 sky, 2.4 sun.)
    this.world.add(new AmbientLight(0xffffff, LIGHT.flat), new HemisphereLight(this.biome.sky, this.biome.bounce, LIGHT.sky));
    const sun = new DirectionalLight(this.biome.sun, LIGHT.sun);
    sun.position.set(m.width / 2 - span * 0.6, span * 0.55, m.height / 2 + span * 0.12); // low in the west: shadows fall to the east, where the camera can see them
    sun.target.position.set(m.width / 2, 0, m.height / 2);
    sun.castShadow = true;
    sun.shadow.mapSize.set(4096, 4096);
    Object.assign(sun.shadow.camera, { left: -span * 0.6, right: span * 0.6, top: span * 0.6, bottom: -span * 0.6, near: 1, far: span * 2.5 });
    sun.shadow.camera.updateProjectionMatrix();
    sun.shadow.bias = -0.0008;
    sun.shadow.normalBias = 0.03;
    this.world.add(sun, sun.target);

    this.pieces.count = 0;
    this.pieces.frustumCulled = false;
    this.pieces.castShadow = true;
    this.pieces.setColorAt(0, new Color(0xffffff)); // makes the colours it will be given
    this.world.add(this.terrain(), this.apron(), this.under.mesh, this.air.mesh, this.over.mesh, this.pieces);
    this.plant();
    this.fx = new Fx(this.world);
    for (const d of this.model.map.deposits) {
      const tint = d.kind === 'ore' ? this.biome.ore : this.biome.crystal;
      const s = new Mesh(this.shape(`deposit:${d.kind}`, () => this.lump(tint, d.kind === 'ore' ? 5 : 4, d.kind === 'ore' ? 4 : 1.4, 11)), this.lit);
      s.position.set(d.x + 0.5, 0, d.y + 0.5);
      s.rotation.y = hash(d.x, d.y) * Math.PI * 2;
      s.castShadow = true;
      this.deposits.push(s);
      this.world.add(s);
    }
    window.addEventListener('resize', () => { this.windowSized = performance.now(); });
    this.resize();
    this.pointer();
    let last = performance.now();
    const frame = (now: number) => {
      this.deltaMS = now - last;
      last = now;
      for (const f of this.befores) f();
      this.ctl.advance(this.deltaMS);
      this.resize();
      this.draw();
      for (const f of this.frames) f();
      const inked = [this.under.flush(), this.air.flush(), this.over.flush()].some(Boolean);
      // A frame that would look the same as the last is not drawn again: a paused map costs next to nothing, which
      // matters on machines that draw in software. Everything the 3D picture shows follows from these.
      const s = this.ctl.state, seen = this.seen, key = JSON.stringify([s, this.ctl.time, this.ctl.aftermath, this.sized, this.model.length, seen.faction, seen.lag, seen.waiting, this.sightId(seen.sight)]);
      // While the match plays every frame is drawn, as time moves with each one. With the clock in hand (?clock=hand,
      // as the video render steps the cut) time moves only when it is passed, so a frame with the same key would draw
      // the same picture again: the render's screenshots make frames of their own, and drawing those made each video
      // frame cost about three draws.
      const moving = !this.ctl.handClock && (s.playing || this.renderer.shadowMap.needsUpdate);
      if (inked || key !== this.lastKey || moving) {
        // The water moves on only in frames drawn anyway: it never makes a frame of its own.
        this.waterTop.time.value = this.water.frame(this.deltaMS, this.ctl.handClock ? this.ctl.time / TICKS_PER_SECOND : undefined);
        if (this.bloom) this.bloom.render(); else this.renderer.render(this.world, this.eye);
        this.pictures++;
      }
      // Frames too slow while the match plays: the shade in screen space goes first, then the glow, for good.
      if (s.playing && this.bloomWatch?.note(this.deltaMS)) {
        if (this.bloom?.shading) { this.bloom.dropAo(); if (!this.glowAuto) this.bloomWatch = null; } // a glow asked for (?bloom=1) stays
        else { this.bloom?.dispose(); this.bloom = this.bloomWatch = null; }
      }
      this.lastKey = key;
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }

  /** Call `f` once for each frame, before the map moves the match on and draws it: for what decides what the frame shows. */
  beforeFrame(f: () => void): void { this.befores.push(f); }
  removeBeforeFrame(f: () => void): void { this.befores = this.befores.filter((b) => b !== f); }
  /** Call `f` once for each frame drawn, after the map has put everything where it is for that frame. */
  onFrame(f: () => void): void { this.frames.push(f); }

  /** Fit the drawing to the page again, if the map's part of it has changed size. */
  resize(): void {
    const width = Math.max(1, this.host.clientWidth), height = Math.max(1, this.host.clientHeight), ratio = Math.min(2, window.devicePixelRatio || 1);
    const key = `${width}x${height}@${ratio}`;
    if (key === this.sized) return;
    // When the window changes size (full screen, a turned phone, a small viewer opened out) the map keeps the same
    // share of the view: the zoom follows the zoom at which the whole map would fit, rather than staying put and
    // showing more or less of the map at the same scale. Only then: while the page is still laying itself out the
    // view changes size too, and a zoom a link asked for must stay as asked. A view with no size (hidden) is skipped.
    const was = this.screen, keep = performance.now() - this.windowSized < 1000;
    const fitWas = keep && this.sized && was.width > 8 && was.height > 8 && width > 8 && height > 8 ? this.fitRaw() : 0;
    this.sized = key;
    this.screen.width = width; this.screen.height = height;
    if (fitWas > 0) {
      const c = this.ctl.state.camera, zoom = c.zoom * (this.fitRaw() / fitWas);
      if (Math.abs(zoom - c.zoom) > 1e-9) this.ctl.setCamera(c.x, c.y, zoom);
    }
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(width, height, false);
    this.bloom?.setSize(width, height, ratio);
    this.hud.canvas.width = Math.round(width * ratio); this.hud.canvas.height = Math.round(height * ratio);
    this.eye.aspect = width / height;
    this.place();
  }

  /** Put the camera where the controller says: looking at a point on the ground from above, from the south unless it has been turned. */
  private place(c: Camera = this.ctl.state.camera): void {
    const t = (c.tilt * Math.PI) / 180, yaw = (c.yaw * Math.PI) / 180, dist = this.screen.height / (2 * Math.tan((FOV * Math.PI) / 360) * CELL * c.zoom);
    this.eye.position.set(c.x - Math.sin(yaw) * Math.cos(t) * dist, Math.sin(t) * dist, c.y + Math.cos(yaw) * Math.cos(t) * dist);
    this.eye.up.set(Math.sin(yaw), 0.001, -Math.cos(yaw)).normalize(); // so that looking straight down has a top of the screen too
    this.eye.lookAt(c.x, 0, c.y);
    this.eye.near = Math.max(0.05, dist * 0.05);
    this.eye.far = dist * 12 + 100;
    this.eye.updateProjectionMatrix();
    this.eye.updateMatrixWorld();
  }

  /** The zoom at which the whole map fits the view. */
  fitZoom(): number { return this.fitBox(this.model.map.width, this.model.map.height); }
  /**
   * The zoom at which a part of the map so many cells across and down fits the view when the camera looks at its
   * middle, with a little room to spare. The camera is taken as it stands: turned, the part is wider or deeper
   * across the view; tilted, its depth is squeezed, and its near edge is the one drawn largest, so it is the near
   * edge that has to fit.
   */
  fitBox(cols: number, rows: number): number { return Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, this.fitRaw(cols, rows))); }
  /** fitBox before it is held within the zooms the viewer allows. */
  private fitRaw(cols = this.model.map.width, rows = this.model.map.height): number {
    const { width, height } = this.screen, c = this.ctl.state.camera, t = (c.tilt * Math.PI) / 180, yaw = (c.yaw * Math.PI) / 180, room = 0.94;
    const across = Math.abs(cols * Math.cos(yaw)) + Math.abs(rows * Math.sin(yaw)), deep = Math.abs(cols * Math.sin(yaw)) + Math.abs(rows * Math.cos(yaw));
    const reach = height / (2 * Math.tan((FOV * Math.PI) / 360) * CELL); // how far off the camera is at zoom 1, in cells
    const near = (deep / 2) * Math.cos(t); // how much nearer the near edge is than the middle
    return Math.min((width * room * reach) / (across * CELL * reach + width * room * near), (height * room * reach) / (deep * Math.sin(t) * CELL * reach + height * room * near));
  }

  /** Where a point of the world is on the map's part of the page, in CSS pixels from its top left. */
  private project(x: number, y: number, z: number): { x: number; y: number } {
    const v = new Vector3(x, y, z).project(this.eye);
    return { x: (v.x + 1) / 2 * this.screen.width, y: (1 - v.y) / 2 * this.screen.height };
  }
  /** Where the centre of a map cell is on the page, in CSS pixels. */
  screenOf(x: number, y: number): { x: number; y: number } {
    this.place();
    // By the canvas's true size on the page, which need not be the whole number of pixels the drawing is sized to.
    const r = this.canvas.getBoundingClientRect(), p = this.project(x + 0.5, 0, y + 0.5);
    return { x: r.left + (p.x / this.screen.width) * r.width, y: r.top + (p.y / this.screen.height) * r.height };
  }
  /** The map position (in cells, with fraction) under a point on the page. */
  cellAt(px: number, py: number): { x: number; y: number } {
    this.place();
    const r = this.canvas.getBoundingClientRect();
    return this.ground((px - r.left) / r.width * 2 - 1, 1 - (py - r.top) / r.height * 2);
  }
  /** The point of the ground seen at a place in the view (-1 to 1 each way, y up). */
  private ground(nx: number, ny: number): { x: number; y: number } {
    const from = this.eye.position, to = new Vector3(nx, ny, 0.5).unproject(this.eye).sub(from);
    const k = to.y < -1e-9 ? -from.y / to.y : 1e6; // a line of sight that never comes down meets the ground far away
    return { x: from.x + to.x * k, y: from.z + to.z * k };
  }
  /** The part of the ground in view: its four corners in map cells, clockwise from the far left. */
  viewOnGround(): { x: number; y: number }[] {
    this.place();
    return [[-1, 1], [1, 1], [1, -1], [-1, -1]].map(([x, y]) => this.ground(x, y));
  }

  private shape(key: string, make: () => BufferGeometry): BufferGeometry {
    let g = this.shapes.get(key);
    if (!g) { g = make(); this.shapes.set(key, g); }
    return g;
  }
  /** A heap of blocks about half a cell across: what deposits and wrecks are made of. */
  private lump(colour: number, n: number, tall: number, seed: number): BufferGeometry {
    const g = geometry(columns(n, n, (x, z) => {
      const edge = Math.hypot(x + 0.5 - n / 2, z + 0.5 - n / 2) / (n / 2), r = hash(x * 7 + seed, z * 13 + seed);
      if (edge > 0.75 + r * 0.35) return null;
      return { h: Math.max(1, Math.round(tall * (1 - edge * 0.7) * (0.5 + r * 0.7))), colour: shade(colour, Math.round((r - 0.5) * 50)) };
    }));
    return g.translate(-n / 2, 0, -n / 2).scale(0.62 / n, 0.62 / n, 0.62 / n);
  }

  /** The ground (rock, water, open ground) and the scenery on it, in the map's biome. */
  private terrain(): Mesh {
    const m = this.model.map;
    const add = (data: CellMesh, scale: number, lift: number, shadows: boolean) => {
      const mesh = new Mesh(geometry(data).scale(scale, scale, scale).translate(0, lift, 0), this.lit);
      mesh.receiveShadow = true;
      mesh.castShadow = shadows; // scenery is too small for its shadow to be seen, and would only slow the shadow pass
      this.lands.push({ mesh, colour: data.colour.slice(), cellOf: data.cellOf });
      return mesh;
    };
    const ground = groundMesh(m, this.biome), [dry, wet] = splitWater(ground);
    this.land = add(dry, 1 / TSUB, -GROUND_TOP / TSUB, true);
    // The tops of the water: their own mesh, for their own material (effects.ts), fogged with the rest of the land.
    const water = add(wet, 1 / TSUB, -GROUND_TOP / TSUB, false);
    water.material = this.waterTop;
    this.land.add(water);
    this.land.add(add(sceneryMesh(m, this.biome), 1 / FINE, 0, false)); // the land is not moved as a whole, so its children are placed in the map's own units
    // Open ground: one flat square with a picture of its blocks' tops on it. It takes shadows but casts none.
    const [tw, th] = ground.textureSize, texture = new DataTexture(ground.texture.slice(), tw, th, RGBAFormat);
    texture.magFilter = NearestFilter; texture.minFilter = NearestFilter; texture.colorSpace = SRGBColorSpace; texture.needsUpdate = true;
    const plane = new PlaneGeometry(m.width, m.height).rotateX(-Math.PI / 2).translate(m.width / 2, 0, m.height / 2);
    const uv = plane.attributes.uv as BufferAttribute;
    for (let i = 0; i < uv.count; i++) uv.setY(i, 1 - uv.getY(i)); // the picture's first row is the north edge
    const flat = new Mesh(plane, new MeshLambertMaterial({ map: texture, alphaTest: 0.5 }));
    flat.receiveShadow = true;
    this.flat = { texture, base: ground.texture, worn: ground.texture.slice(), width: tw };
    this.tracks = new Tracks(this.model, m.width, m.height, !!this.biome.track.treads);
    this.land.add(flat);
    return this.land;
  }

  /**
   * The ground the map stands on: a wide band round its foot that fades into the backdrop, darkest where the map
   * meets it, so that the map is a place on a surface and not a slab in a void. A few dozen unlit triangles with
   * their colours in their corners: no light is worked out for it, no texture is read, and it is never under the map.
   */
  private apron(): Mesh {
    const m = this.model.map, span = Math.hypot(m.width, m.height), y = -GROUND_TOP / TSUB, STEPS = 6;
    const clear = linear(this.biome.clear), ground = linear(this.biome.ground[2]);
    // The ground's own hue, as dark as the night beyond: as bright (in linear light) as `light` asks, whatever the
    // biome, so that snow does not glow round the map and dark meadow does not vanish.
    const lum = Math.max(1e-4, 0.2126 * ground[0] + 0.7152 * ground[1] + 0.0722 * ground[2]);
    const tone = (light: number, fade: number) => ground.map((g, i) => (g * light) / lum * (1 - fade) + clear[i] * fade);
    // Out from the foot: its shade, the ground as far as a few cells, then away into the backdrop.
    const rings: [number, number[]][] = [[0, tone(0.012, 0.2)], [0.8, tone(0.034, 0.25)], [4, tone(0.03, 0.45)], [span * 0.2, tone(0.024, 0.82)], [span * 0.55, clear], [span * 3, clear]];
    // Round the map's corners, and straight along its sides: each point as the corner it hangs from and the way it lies.
    const corners: [number, number, number][] = [[m.width, 0, -Math.PI / 2], [m.width, m.height, 0], [0, m.height, Math.PI / 2], [0, 0, Math.PI]];
    const outline = corners.flatMap(([cx, cz, from]) => Array.from({ length: STEPS + 1 }, (_, k) => { const a = from + (k / STEPS) * (Math.PI / 2); return [cx, cz, Math.cos(a), Math.sin(a)]; }));
    const position: number[] = [], colour: number[] = [], index: number[] = [], n = outline.length;
    for (const [r, c] of rings) for (const [cx, cz, dx, dz] of outline) { position.push(cx + dx * r, y, cz + dz * r); colour.push(c[0], c[1], c[2]); }
    for (let ring = 0; ring + 1 < rings.length; ring++) for (let i = 0; i < n; i++) {
      const a = ring * n + i, b = ring * n + ((i + 1) % n), c = a + n, d = b + n;
      index.push(a, b, c, b, d, c); // wound to be seen from above
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(position), 3));
    g.setAttribute('color', new BufferAttribute(new Float32Array(colour), 3));
    g.setIndex(index);
    // Not tone mapped: its far edge is the backdrop's own colour, which the screen shows as it is.
    const mesh = new Mesh(g, new MeshBasicMaterial({ vertexColors: true, toneMapped: false }));
    mesh.frustumCulled = false;
    return mesh;
  }

  /** A tree, and its stump (hidden until it falls), in every forest cell of the map. */
  private plant(): void {
    const m = this.model.map, biome = this.biome.name;
    for (const cell of this.model.treeCells) {
      const x = cell % m.width, y = Math.floor(cell / m.width);
      const mesh = (blocks: Map<string, number>) => {
        const g = new Mesh(geometry(voxelMesh(blocks)).scale(1 / FINE, 1 / FINE, 1 / FINE), this.lit);
        g.castShadow = true; g.receiveShadow = true;
        g.position.set(x + 0.5, 0, y + 0.5);
        g.rotation.order = 'YXZ'; // turned to the way it falls, then leaning over that way
        g.rotation.y = fallBearing(x, y);
        this.world.add(g);
        return g;
      };
      const stump = mesh(stumpBlocks(biome, x, y));
      stump.visible = false;
      this.trees.push({ cell, x, y, tree: mesh(treeBlocks(biome, x, y)), stump });
    }
  }

  /** Each tree as the view shows it at `time`: standing, shaking from a hit, falling, or gone to a stump; in a faction's view, as it was last seen. */
  private growTrees(tick: number, time: number, sight: SightNow['sight'], truth: boolean): void {
    for (const t of this.trees) {
      const now = this.model.tree(t.cell, tick);
      const seen = truth || !!sight?.visible[t.cell], known = truth ? 1 : sight?.known[t.cell] ?? 0;
      // In a faction's view a tree it last saw standing still stands; one it has seen gone is a stump; one it never saw is not drawn.
      const standing = truth || seen ? now.felled === null : known === 2;
      const falling = seen && now.felled !== null ? fall(time - now.felled) : null;
      t.tree.visible = (truth || known > 0) && (standing || (!!falling && !falling.gone));
      t.stump.visible = (truth || known > 0) && !standing && (!falling || falling.gone);
      t.tree.material = t.stump.material = seen ? this.lit : this.treeDim;
      t.tree.rotation.x = falling ? falling.tilt : 0;
      t.tree.position.y = falling ? -falling.sink : 0;
      t.tree.rotation.z = seen && standing && now.hit !== null ? shake(time - now.hit) : 0;
    }
  }

  private pointer(): void {
    const el = this.canvas;
    let down: { x: number; y: number; at: { x: number; y: number }; moved: boolean; turn: { yaw: number; tilt: number } | null } | null = null;
    /** Move the camera so that a point of the ground is under a point of the page. */
    const hold = (at: { x: number; y: number }, px: number, py: number, zoom: number) => {
      const c = this.ctl.state.camera;
      this.ctl.setCamera(c.x, c.y, zoom);
      const now = this.cellAt(px, py);
      this.ctl.setCamera(c.x + at.x - now.x, c.y + at.y - now.y, zoom);
    };
    // Fingers on the map now, by pointer id. Two of them pinch: the gap between them zooms and the point midway
    // between them moves the ground, keeping the cell first under that point beneath it.
    const touching = new Map<number, { x: number; y: number }>();
    let pinch: { gap: number; zoom: number; at: { x: number; y: number } } | null = null;
    const pair = () => {
      const [a, b] = [...touching.values()];
      return { gap: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    };
    el.addEventListener('pointerdown', (e) => {
      el.setPointerCapture(e.pointerId);
      touching.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touching.size >= 2) {
        // A second finger: a pinch, not a drag or a tap.
        const p = pair();
        pinch = { gap: p.gap, zoom: this.ctl.state.camera.zoom, at: this.cellAt(p.x, p.y) };
        down = null;
        return;
      }
      // The right button, or Shift with the left, turns and tilts the camera; the left alone moves the ground.
      const c = this.ctl.state.camera, turn = e.button === 2 || e.shiftKey ? { yaw: c.yaw, tilt: c.tilt } : null;
      down = { x: e.clientX, y: e.clientY, at: this.cellAt(e.clientX, e.clientY), moved: false, turn };
    });
    el.addEventListener('pointermove', (e) => {
      if (touching.has(e.pointerId)) touching.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pinch && touching.size >= 2) {
        const p = pair(), zoom = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, pinch.zoom * p.gap / pinch.gap));
        hold(pinch.at, p.x, p.y, zoom);
        return;
      }
      if (!down) return;
      if (!down.moved && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 4) return;
      down.moved = true;
      if (down.turn) this.ctl.setAngle(down.turn.yaw + (e.clientX - down.x) * 0.4, down.turn.tilt + (e.clientY - down.y) * 0.3);
      else hold(down.at, e.clientX, e.clientY, this.ctl.state.camera.zoom);
    });
    /** A finger lifted (or the press lost): one left after a pinch drags on from where it is, but never taps. */
    const lift = (e: PointerEvent): boolean => {
      touching.delete(e.pointerId);
      if (!pinch) return false;
      if (touching.size >= 2) { const p = pair(); pinch = { gap: p.gap, zoom: this.ctl.state.camera.zoom, at: this.cellAt(p.x, p.y) }; return true; }
      pinch = null;
      const [rest] = [...touching.values()];
      down = rest ? { x: rest.x, y: rest.y, at: this.cellAt(rest.x, rest.y), moved: true, turn: null } : null;
      return true;
    };
    el.addEventListener('pointerup', (e) => {
      if (lift(e)) return;
      const was = down;
      down = null;
      if (!was || was.moved) return;
      const id = this.pick(e.clientX, e.clientY), deposit = id === null ? this.pickDeposit(e.clientX, e.clientY) : null;
      if (deposit !== null) this.ctl.selectDeposit(deposit); else this.ctl.select(id);
    });
    el.addEventListener('pointercancel', (e) => { lift(e); if (!pinch) down = null; });
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    el.addEventListener('wheel', (e) => {
      e.preventDefault();
      const zoom = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, this.ctl.state.camera.zoom * Math.exp(-e.deltaY * 0.0015)));
      hold(this.cellAt(e.clientX, e.clientY), e.clientX, e.clientY, zoom); // keep the cell under the pointer where it is
    }, { passive: false });
  }

  /** The unit (or else wreck) nearest a point on the page, if one is within reach of it. */
  private pick(px: number, py: number): number | null {
    const at = this.cellAt(px, py), tick = this.ctl.state.tick;
    let best: number | null = null, bestD = 0.8;
    for (const u of this.model.units(tick)) {
      if (this.units.get(u.id)?.box.visible === false) continue; // not in the view shown
      const d = Math.hypot(u.x + 0.5 - at.x, u.y + 0.5 - at.y);
      if (d < bestD) { bestD = d; best = u.id; }
    }
    if (best !== null) return best;
    for (const w of this.model.wrecks(tick)) {
      if (this.wrecks.get(w.id)?.visible === false) continue;
      const d = Math.hypot(w.x + 0.5 - at.x, w.y + 0.5 - at.y);
      if (d < bestD) { bestD = d; best = w.id; }
    }
    return best;
  }

  /** The deposit (its index in the map's deposits) on the cell under a point on the page, if one is drawn there. */
  private pickDeposit(px: number, py: number): number | null {
    const at = this.cellAt(px, py), x = Math.floor(at.x), y = Math.floor(at.y);
    const i = this.model.map.deposits.findIndex((d) => d.x === x && d.y === y);
    return i >= 0 && this.deposits[i]?.visible ? i : null;
  }

  /** A deposit as the map shows it now: the amount (in a faction's view, the amount it last saw) and whether that is a
   *  memory, not in sight now. Null when the map does not show it (mined out, or the faction has not seen it). */
  depositShown(i: number): { amount: number; remembered: boolean } | null {
    return this.deposits[i]?.visible ? this.depositAmounts[i] ?? null : null;
  }

  /** Names how a unit is drawn: two units with the same key share their shapes. It changes with a reflash, and when the faction restyles itself. */
  private keyOf(u: { kind: string; faction: number; partsDesign: number }, tick: number): string {
    const style = this.model.factionStyle(u.faction, tick);
    return `${u.kind === 'base' ? `base:${JSON.stringify(style.baseLook)}` : u.partsDesign}|${style.livery.primary}|${style.livery.accent}|${style.team}`;
  }

  /** The meshes of a unit as its faction has styled it now: its hull, and its turret if it has one. Pointing north. */
  /** The see-through material for a faction's units behind something: drawn only where something nearer hides them. */
  private xray(faction: number): Material {
    let m = this.xrays.get(faction);
    if (!m) {
      m = new MeshBasicMaterial({
        color: this.model.factions[faction]?.colour ?? GHOST, transparent: true, opacity: 0.45, depthFunc: GreaterDepth, depthWrite: false,
        stencilWrite: true, stencilRef: 1, stencilFunc: NotEqualStencilFunc, stencilZPass: KeepStencilOp,
      });
      this.xrays.set(faction, m);
    }
    return m;
  }

  private body(u: Pick<UnitView, 'kind' | 'faction' | 'partsDesign'>, tick: number, material: Material): { group: Group; meshes: Mesh[]; height: number; key: string; turret: Mesh | null } {
    const style = this.model.factionStyle(u.faction, tick), isBase = u.kind === 'base', key = this.keyOf(u, tick);
    const look = isBase ? style.baseLook : this.model.lookOf(u.partsDesign);
    const hull = gridMesh(look, style.livery, style.team), k = (isBase ? BASE_SIZE : BOT_SIZE) / hull.w;
    const group = new Group(), meshes: Mesh[] = [];
    const add = (name: string, make: () => BufferGeometry, x = 0, y = 0, z = 0) => {
      const mesh = new Mesh(this.shape(`${name}:${key}`, make), material);
      mesh.position.set(x, y, z);
      mesh.castShadow = true; mesh.receiveShadow = true;
      // Where rock or a tree hides it, a live unit shows through as a shape in its team's colour.
      if (material === this.unitLit) {
        const through = new Mesh(mesh.geometry, this.xray(u.faction));
        through.renderOrder = 10;
        mesh.add(through);
      }
      group.add(mesh);
      meshes.push(mesh);
      return mesh;
    };
    /** The glowing blocks of a part, over the part itself and moving with it. Not for a ghost. */
    const lamps = (on: Mesh, name: string, grid: Grid, dx: number, dz: number) => {
      if (material !== this.unitLit || !grid.colour.some((row) => row.includes('G'))) return;
      on.add(new Mesh(this.shape(`${name}:glow:${key}`, () => geometry(gridMesh(grid, style.livery, style.team, 'G')).translate(dx, 0, dz)), this.glowing));
    };
    lamps(add('hull', () => geometry(hull).translate(-hull.w / 2, 0, -hull.d / 2)), 'hull', look, -hull.w / 2, -hull.d / 2);
    let height = hull.h, turret: Mesh | null = null;
    const seat = turretSeat(look);
    if (seat && look.turret) {
      const t = gridMesh(look.turret, style.livery, style.team);
      turret = add('turret', () => geometry(t).translate(-seat.pivotX, 0, -seat.pivotZ), seat.x - hull.w / 2, seat.y, seat.z - hull.d / 2);
      lamps(turret, 'turret', look.turret, -seat.pivotX, -seat.pivotZ);
      height = Math.max(height, seat.y + t.h);
    }
    group.scale.setScalar(k);
    return { group, meshes, height: height * k, key, turret };
  }

  private make(u: UnitView, tick: number): UnitModel {
    const box = new Group(), turn = new Group(), b = this.body(u, tick, this.unitLit);
    turn.add(b.group);
    box.add(turn);
    this.world.add(box);
    return { box, turn, meshes: b.meshes, height: b.height, view: u, key: b.key, turret: b.turret && { mesh: b.turret, home: b.turret.position.clone(), bearing: 0 } };
  }

  private sync(tick: number): void {
    this.shown = tick;
    const seen = new Set<number>();
    for (const u of this.model.units(tick)) {
      seen.add(u.id);
      let s = this.units.get(u.id);
      if (s && s.key !== this.keyOf(u, tick)) { this.world.remove(s.box); s = undefined; } // reflashed, or restyled
      if (!s) { s = this.make(u, tick); this.units.set(u.id, s); }
      s.view = u;
      const material = u.kind === 'bot' && u.charge === 0 ? this.dim : this.unitLit; // battery empty: dulled
      for (const mesh of s.meshes) mesh.material = material;
    }
    for (const [id, s] of this.units) if (!seen.has(id)) { this.world.remove(s.box); this.units.delete(id); }

    this.next.clear();
    if (tick + 1 < this.model.length) for (const row of this.model.frame(tick + 1).units) this.next.set(row[0], row);

    const wrecks = new Set<number>();
    for (const w of this.model.wrecks(tick)) {
      wrecks.add(w.id);
      let s = this.wrecks.get(w.id);
      if (!s) {
        s = new Mesh(this.shape('wreck', () => this.lump(0x4a4f57, 6, 2.6, 3)), this.lit);
        s.rotation.y = hash(w.id, 7) * Math.PI * 2;
        s.castShadow = true; s.receiveShadow = true;
        this.wrecks.set(w.id, s);
        this.world.add(s);
      }
      s.scale.setScalar(w.carriedBy ? 0.7 : 1);
      s.position.set(w.x + 0.5, 0, w.y + 0.5);
    }
    for (const [id, s] of this.wrecks) if (!wrecks.has(id)) { this.world.remove(s); this.wrecks.delete(id); }
  }

  /** Show what the view calls for: everything (the truth), or what one faction knew. Call after sync. */
  private apply(now: SightNow): void {
    const tick = this.shown, v = now.sight;
    this.applied = { faction: now.faction, sight: v };
    const truth = now.faction === null;
    const units = v && new Set(v.units), wrecks = v && new Set(v.wrecks);
    for (const [id, s] of this.units) s.box.visible = truth || !!units?.has(id);
    for (const [id, s] of this.wrecks) s.visible = truth || !!wrecks?.has(id);

    const known = new Map((v?.deposits ?? []).map((d) => [`${d.x},${d.y}`, d]));
    this.model.deposits(tick).forEach((d, i) => {
      // In a faction's view: only deposits it has seen, at the amount it last saw; paler when not in sight now.
      const mem = truth ? undefined : known.get(`${d.x},${d.y}`);
      const amount = truth ? d.amount : mem?.amount ?? 0;
      const s = this.deposits[i], left = d.initial ? Math.min(1, amount / d.initial) : 0;
      s.visible = truth ? amount > 0 : !!mem;
      s.scale.set(0.7 + 0.3 * left, 0.35 + 0.65 * left, 0.7 + 0.3 * left);
      s.material = mem && !mem.inSight ? this.faint : this.lit;
      this.depositAmounts[i] = { amount, remembered: !!mem && !mem.inSight };
    });

    const ghosts = new Set<number>();
    for (const g of v?.ghosts ?? []) {
      ghosts.add(g.id);
      let s = this.ghosts.get(g.id);
      if (!s) {
        const box = new Group(), known = this.model.known(g.id);
        if (known?.parts || known?.kind === 'base') box.add(this.body({ kind: known.kind, faction: known.faction, partsDesign: known.partsDesign }, tick, this.ghostly).group);
        else box.add(new Mesh(this.shape('wreck', () => this.lump(0x4a4f57, 6, 2.6, 3)), this.ghostly));
        this.world.add(box);
        s = { box, x: g.x, y: g.y };
        this.ghosts.set(g.id, s);
      }
      s.x = g.x; s.y = g.y;
      s.box.position.set(g.x + 0.5, 0, g.y + 0.5);
    }
    for (const [id, s] of this.ghosts) if (!ghosts.has(id)) { this.world.remove(s.box); this.ghosts.delete(id); }

    // Fog is in the ground's own colours: nearly black where the faction has no map, dimmed where it cannot see now.
    this.fogOn = !truth;
    for (const land of this.lands) {
      const colour = land.mesh.geometry.attributes.color as BufferAttribute, out = colour.array as Float32Array;
      for (let i = 0; i < land.cellOf.length; i++) {
        const c = land.cellOf[i], k = truth ? 1 : !v ? FOG_UNKNOWN : v.visible[c] ? 1 : v.known[c] ? FOG_UNSEEN : FOG_UNKNOWN;
        out[i * 3] = land.colour[i * 3] * k; out[i * 3 + 1] = land.colour[i * 3 + 1] * k; out[i * 3 + 2] = land.colour[i * 3 + 2] * k;
      }
      colour.needsUpdate = true;
    }
    this.wearGround(tick);
    const pixels = this.flat.texture.image.data as Uint8Array, base = this.flat.worn, mw = this.model.map.width;
    for (let i = 0; i < pixels.length / 4; i++) {
      const px = i % this.flat.width, c = Math.floor(Math.floor(i / this.flat.width) / TSUB) * mw + Math.floor(px / TSUB);
      // the picture's colours are sRGB, where the mesh's are linear: the same dimming is a different factor
      const k = truth ? 1 : (!v ? FOG_UNKNOWN : v.visible[c] ? 1 : v.known[c] ? FOG_UNSEEN : FOG_UNKNOWN) ** (1 / 2.2);
      pixels[i * 4] = base[i * 4] * k; pixels[i * 4 + 1] = base[i * 4 + 1] * k; pixels[i * 4 + 2] = base[i * 4 + 2] * k;
    }
    this.flat.texture.needsUpdate = true;
  }

  /** Bring the marks bots have left on open ground (tracks.ts) to a frame, in the ground's picture before fog. */
  private wearGround(tick: number): void {
    const changed = this.tracks.to(tick), { base, worn, width } = this.flat, look = this.biome.track, passes = this.tracks.passes;
    const tr = (look.colour >> 16) & 255, tg = (look.colour >> 8) & 255, tb = look.colour & 255;
    const paint = (i: number) => {
      if (!base[i * 4 + 3]) return; // not open ground
      const n = passes[i], w = n ? Math.min(1, wear(n, look) * (0.8 + 0.4 * hash(i % width, Math.floor(i / width) + 101))) : 0;
      worn[i * 4] = base[i * 4] + (tr - base[i * 4]) * w;
      worn[i * 4 + 1] = base[i * 4 + 1] + (tg - base[i * 4 + 1]) * w;
      worn[i * 4 + 2] = base[i * 4 + 2] + (tb - base[i * 4 + 2]) * w;
    };
    if (changed) for (const i of changed) paint(i);
    else for (let i = 0; i < passes.length; i++) paint(i);
  }

  /** What is on the map now, as data. */
  drawn(): Drawn {
    const ids = (visible: boolean) => [...this.units].filter(([, s]) => s.box.visible === visible).map(([id]) => id).sort((a, b) => a - b);
    return {
      tick: this.shown, view: this.ctl.state.view, fog: this.fogOn, waiting: this.seen.waiting, lag: this.seen.lag,
      units: ids(true), hiddenUnits: ids(false),
      wrecks: [...this.wrecks].filter(([, s]) => s.visible).map(([id]) => id).sort((a, b) => a - b),
      ghosts: [...this.ghosts].map(([id, s]) => ({ id, x: s.x, y: s.y })).sort((a, b) => a.id - b.id),
      deposits: this.model.map.deposits.map((d, i) => ({ x: d.x, y: d.y, ...this.depositAmounts[i] })).filter((_d, i) => this.deposits[i].visible),
      pulses: [...this.pulsesDrawn], heard: this.heardDrawn,
    };
  }

  /** Where a unit or wreck is drawn now (its centre on the ground, in map cells) and how big; null when it is not on the map as shown. */
  drawnAt(id: number): { x: number; y: number; r: number } | null {
    const u = this.units.get(id);
    if (u?.box.visible) return { x: u.box.position.x, y: u.box.position.z, r: (u.view.kind === 'base' ? BASE_SIZE : BOT_SIZE) * 0.6 * u.box.scale.x };
    const w = this.wrecks.get(id);
    return w?.visible ? { x: w.position.x, y: w.position.z, r: 0.47 } : null;
  }

  /** Where the camera looks and how many cells the screen is across: where sounds are heard from (sound.ts). */
  ear(): { x: number; y: number; across: number } {
    const c = this.ctl.state.camera;
    return { x: c.x, y: c.y, across: this.screen.width / (CELL * c.zoom) };
  }
  /** Can the view shown hear what happens in this cell? In the truth, everywhere; in a faction's view, what it sees. */
  audible(x: number, y: number): boolean {
    const now = this.seen;
    return now.faction === null || !!now.sight?.visible[y * this.model.map.width + x];
  }

  /** What is moving on the map beyond the units' own steps, as data: bots rising as they are built, and pieces in the air. */
  /** Is the glow pass on (bloom.ts)? */
  bloomOn(): boolean { return this.bloom !== null; }
  /** `fire`: cubes that shine (fire, bolts, sparks); `smoke`: lit ones (smoke, chips); `shake`: how far blasts throw the camera, in cells. */
  effects(): { building: number[]; pieces: number; glow: number; fire: number; smoke: number; shake: number } {
    const fx = this.fx.counts;
    return { building: [...this.shown3d.building].sort((a, b) => a - b), pieces: this.shown3d.pieces, glow: this.glowNow, fire: fx.hot, smoke: fx.lit, shake: this.shaken };
  }

  /** The bearing a unit's turret points on now, in degrees (0 north, 90 east); null for a unit with no turret, or not on the map. */
  aimOf(id: number): number | null {
    const t = this.units.get(id)?.turret;
    return t ? ((((t.bearing * 180) / Math.PI) % 360) + 360) % 360 : null;
  }

  /** Where the centre of a unit's cell was at a frame, in map cells; looks one frame back for a unit that has just died. */
  private where(id: number, frame: number): { x: number; y: number } | null {
    for (const f of [frame, frame - 1]) {
      if (f < 0) break;
      const row = this.model.frame(f).units.find((r) => r[0] === id);
      if (row) return { x: row[3] + 0.5, y: row[4] + 0.5 };
    }
    return null;
  }

  private draw(): void {
    const { tick, camera, selected, playing } = this.ctl.state;
    this.place(camera);
    const now = this.seen = this.sight.now();
    const moved = tick !== this.shown;
    if (moved) this.sync(tick);
    const reshow = moved || now.faction !== this.applied.faction || now.sight !== this.applied.sight;
    if (reshow) this.apply(now);
    // The sun does not move and nor does the ground: shadows change only as units do, which is while the match
    // plays or when it is put at another tick or seen through other eyes. Drawing them is half the cost of a frame.
    // So do they in the aftermath of a finished match, while what the last tick set going plays on.
    if (reshow || playing || this.ctl.aftermath !== this.shadowAfter) this.renderer.shadowMap.needsUpdate = true;
    this.shadowAfter = this.ctl.aftermath;
    const mine = now.faction, inView = now.sight && new Set(now.sight.units);
    /** Is this unit drawn in the view shown? (In the truth, every unit is.) */
    const shows = (id: number) => mine === null || !!inView?.has(id);

    const time = playing ? this.ctl.time : tick, frac = Math.max(0, Math.min(1, time - tick));
    // Past the end of a finished match the units stand still, but what the last tick set going (a base blowing up,
    // shots in the air) plays on in the aftermath (Controller.aftermath): `fxTime` is the time the effects are at.
    const after = tick === this.model.length - 1 ? this.ctl.aftermath / 1000 : 0, fxTime = time + after * TICKS_PER_SECOND;
    const px = 1 / (CELL * camera.zoom); // one screen pixel at the middle of the view, in cells
    const mp = 1 / CELL;                 // one screen pixel at zoom 1
    const big = Math.max(1, Math.min(2, 0.62 / camera.zoom)); // zoomed far out, units are drawn larger than life
    const quarter = Math.PI / 2, eighth = Math.PI / 4;
    for (const s of this.units.values()) {
      const u = s.view, to = this.next.get(u.id);
      const x = to ? u.x + (to[3] - u.x) * frac : u.x, y = to ? u.y + (to[4] - u.y) * frac : u.y;
      s.box.position.set(x + 0.5, 0, y + 0.5);
      s.box.scale.setScalar(u.kind === 'bot' ? big : Math.min(big, 1.4));
      if (u.kind === 'bot') {
        // It turns towards its next facing the short way round, while it moves. Facings are the game's directions
        // (0-3 N E S W, 4-7 NE SE SW NW), turned into eighths of a turn clockwise from north.
        const from = EIGHTHS[u.facing] ?? 0, turn = to ? (((EIGHTHS[to[9]] ?? 0) - from + 12) % 8) - 4 : 0;
        s.turn.rotation.y = -(from + (turn === -4 ? 4 : turn) * frac) * eighth;
      }
    }
    // Turrets: on what they last fired at for a while, kicked back by the shot, then round to the front again.
    const fired = new Map<number, { frame: number; at: { x: number; y: number } }>();
    // Frame by frame, so the latest shot wins whether it was at a unit or at a tree (one shot a tick, so a bot is in
    // shots or in chops of a frame, never both).
    for (let f = Math.max(0, tick - AIM_HOLD - AIM_RETURN); f <= tick; f++) {
      const fr = this.model.frame(f);
      for (const [from, to] of fr.shots) {
        // It follows its target while the target lives, and stays on where it was once it is gone.
        const live = this.units.get(to), at = live ? { x: live.box.position.x, y: live.box.position.z } : this.where(to, f);
        if (at) fired.set(from, { frame: f, at });
      }
      for (const [from, x, y] of fr.chops ?? []) fired.set(from, { frame: f, at: { x: x + 0.5, y: y + 0.5 } });
    }
    for (const [id, s] of this.units) {
      if (!s.turret) continue;
      const front = -s.turn.rotation.y, shot = fired.get(id), age = shot ? time - shot.frame : 0;
      const to = turretBearing(front, shot ? bearing({ x: s.box.position.x, y: s.box.position.z }, shot.at) : null, age), local = -(to - front);
      const back = shot ? recoil(age) : 0;
      s.turret.bearing = to;
      s.turret.mesh.rotation.y = local;
      s.turret.mesh.position.set(s.turret.home.x + Math.sin(local) * back, s.turret.home.y, s.turret.home.z + Math.cos(local) * back);
    }
    for (const g of this.ghosts.values()) g.box.scale.setScalar(big);
    // With the glow pass on, what shines is drawn brighter than white, so that it alone glows.
    const shine = this.bloom ? SHINE : 1;
    this.glowNow = glow(time);
    this.glowing.color.setScalar(this.glowNow * shine);
    (this.fx.hot.material as MeshBasicMaterial).color.setScalar(shine);
    // A bot just built rises out of the ground.
    const built = new Map<number, number>();
    for (let f = Math.max(0, tick - BUILD_TICKS); f <= tick; f++) for (const e of this.model.eventsAt(f)) if (e.type === 'built' && e.id !== undefined) built.set(e.id, f);
    this.shown3d.building = [];
    for (const [id, s] of this.units) {
      const f = built.get(id);
      s.turn.scale.y = f === undefined ? 1 : buildIn(time - f);
      if (f !== undefined && time - f < BUILD_TICKS && s.box.visible) this.shown3d.building.push(id);
    }
    // What was just destroyed flies apart, in its faction's colour and in dark steel.
    let n = 0;
    const m4 = new Matrix4(), q = new Quaternion(), axis = new Vector3(0.6, 0.3, 0.74).normalize(), tint = new Color();
    for (let f = Math.max(0, tick - DEBRIS_TICKS + 1); f <= tick; f++) for (const e of this.model.eventsAt(f)) {
      if (e.type !== 'died' || e.id === undefined || e.x === undefined || e.y === undefined) continue;
      if (mine !== null && !now.sight?.visible[e.y * this.model.map.width + e.x]) continue; // out of its sight
      for (let k = 0; k < DEBRIS_PIECES && n < this.pieces.instanceMatrix.count; k++) {
        const p = debris(e.id, k, fxTime - f);
        if (!p) continue;
        m4.compose(new Vector3(e.x + 0.5 + p.x, p.up + p.size / 2, e.y + 0.5 + p.y), q.setFromAxisAngle(axis, p.spin), new Vector3(p.size, p.size, p.size));
        this.pieces.setMatrixAt(n, m4);
        this.pieces.setColorAt(n, tint.setHex(k % 3 === 0 ? this.model.factions[e.faction ?? -1]?.colour ?? 0x8a929c : k % 3 === 1 ? 0x3a3f46 : 0x8a929c));
        n++;
      }
    }
    this.pieces.count = this.shown3d.pieces = n;
    this.pieces.instanceMatrix.needsUpdate = true;
    if (this.pieces.instanceColor) this.pieces.instanceColor.needsUpdate = true;
    this.growTrees(tick, time, now.sight, mine === null);
    // a towed wreck trails behind the bot that tows it
    for (const w of this.model.wrecks(tick)) {
      const tow = w.carriedBy ? this.units.get(w.carriedBy) : undefined, s = this.wrecks.get(w.id);
      if (tow && s) s.position.set(tow.box.position.x + Math.sin(tow.turn.rotation.y) * 0.4, 0, tow.box.position.z + Math.cos(tow.turn.rotation.y) * 0.4);
    }

    const under = this.under.clear(), air = this.air.clear(), over = this.over.clear();
    const colourOf = (faction: number) => this.model.factions[faction]?.colour ?? 0xffffff;
    const at = (s: UnitModel) => ({ x: s.box.position.x, y: s.box.position.z });

    // The edge of what is in sight, in the faction's colour: the dimming alone is hard to make out on dark ground.
    const v = now.sight, m = this.model.map;
    if (mine !== null && v) {
      const colour = colourOf(v.faction), w = Math.max(2 * px, 0.05);
      const lit = (x: number, y: number) => x >= 0 && y >= 0 && x < m.width && y < m.height && v.visible[y * m.width + x] === 1;
      for (let y = 0; y < m.height; y++) for (let x = 0; x < m.width; x++) {
        if (!lit(x, y)) continue;
        if (!lit(x, y - 1)) under.rect(x, y - w / 2, 1, w, colour, 0.55);
        if (!lit(x, y + 1)) under.rect(x, y + 1 - w / 2, 1, w, colour, 0.55);
        if (!lit(x - 1, y)) under.rect(x - w / 2, y, w, 1, colour, 0.55);
        if (!lit(x + 1, y)) under.rect(x + 1 - w / 2, y, w, 1, colour, 0.55);
      }
    }

    this.pulsesDrawn.length = 0;
    this.heardDrawn = 0;
    const home = mine === null ? undefined : [...this.units.values()].find((s) => s.view.kind === 'base' && s.view.faction === mine && s.box.visible);
    for (let f = Math.max(0, tick - PULSE_TICKS + 1); f <= tick; f++) {
      const age = time - f;
      const frame = this.model.frame(f);
      // What the viewing faction's base heard: no sender, only the direction it came from, drawn as a tick on that side.
      if (home) for (const [who, , , bearing] of frame.rx) {
        if (who !== home.view.id) continue;
        const a = (bearing * Math.PI) / 8, dx = Math.sin(a), dy = -Math.cos(a), fade = Math.max(0, 1 - age / PULSE_TICKS), h = at(home);
        under.line(h.x + dx * 1.6, h.y + dy * 1.6, h.x + dx * 3.2, h.y + dy * 3.2, 2 * px + 2 * mp, 0xe6eaf0, 0.2 + 0.7 * fade);
        if (f === tick) this.heardDrawn++;
      }
      for (const [from] of frame.tx) {
        const p0 = this.where(from, f), u = this.model.unit(f, from) ?? this.model.unit(Math.max(0, f - 1), from);
        if (!p0 || !u) continue;
        // A faction knows what its own units in contact sent. What others sent it knows only as its base heard it.
        if (mine !== null && (u.faction !== mine || !shows(from))) continue;
        if (f === tick) this.pulsesDrawn.push(from);
        const p = Math.min(1, (age + 1) / PULSE_TICKS);
        // Open radio has no range: the pulse is a token ring of OPEN_PULSE cells.
        under.ring(p0.x, p0.y, (this.model.radioRange(u) || OPEN_PULSE) * p, 2 * px + 1.5 * (1 - p) * mp, colourOf(u.faction), 0.75 * (1 - p) + 0.08);
      }
    }
    // What blows up: burnt ground for a long while, light from the fire on the ground round it, then fire and smoke
    // in the air (fx.ts), and a jolt of the camera.
    const seenCell = (x: number, y: number) => mine === null || !!now.sight?.visible[y * this.model.map.width + x];
    this.fx.begin();
    const jolts: number[] = [], bigJolts: number[] = [];
    let fallen = 0;
    // A self-destruct (rules.blast) is far bigger than a death: a fireball over its whole reach, a ring of fire along
    // the ground, a wider scorch and a harder jolt. Its 'blast' event comes with its 'died' one, on the same tick.
    const rules = this.model.blastRules(), reach = rules?.radius ?? 1;
    for (let f = Math.max(0, tick - SCORCH_TICKS + 1); f <= tick; f++) {
      const evs = this.model.eventsAt(f);
      const blew = new Set(evs.filter((e) => e.type === 'blast' && e.id !== undefined).map((e) => e.id));
      for (const e of evs) {
        // A base: its own fall (fx.ts baseFall), timed in its own ticks, on burnt ground three cells across. A base
        // falls with its faction ('eliminated', with no place: where it stood the tick before).
        const was = e.type === 'eliminated' && e.id !== undefined ? this.model.unit(Math.max(0, f - 1), e.id) : undefined;
        if (was?.kind === 'base' && seenCell(was.x, was.y)) {
          const age = fxTime - f, id = was.id, fall = (time - f) * (FALL_RATE / TICKS_PER_SECOND) + after * FALL_RATE;
          for (const [dx, dy] of [[0, 0], [-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [1, 1], [1, -1], [-1, 1]]) for (const q of scorch(id + dx * 7 + dy * 13, was.x + dx * 0.9, was.y + dy * 0.9, age)) under.rect(q.x, q.y, q.size, q.size, q.colour, q.alpha * (dx || dy ? 0.75 : 1));
          const light = fallLight(fall);
          if (light > 0) for (const r of [4, 2.6, 1.5]) under.disc(was.x + 0.5, was.y + 0.5, r, 0xffb050, 0.12 * light);
          const b = baseFall(id, was.x + 0.5, was.y + 0.5, fall, this.model.factions[was.faction]?.colour ?? 0x8a929c);
          this.fx.add(b.hot, true);
          this.fx.add(b.lit, false);
          fallen = Math.max(fallen, fallShake(fall));
          continue;
        }
        if (e.type !== 'died' || e.x === undefined || e.y === undefined || !seenCell(e.x, e.y)) continue;
        const age = fxTime - f, id = e.id ?? f, big = blew.has(e.id);
        for (const q of scorch(id, e.x, e.y, age)) under.rect(q.x, q.y, q.size, q.size, q.colour, q.alpha);
        if (big) for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) for (const q of scorch(id + dx * 7 + dy * 13, e.x + dx * 0.6 * reach, e.y + dy * 0.6 * reach, age)) under.rect(q.x, q.y, q.size, q.size, q.colour, q.alpha * 0.8);
        if (age >= SMOKE_START + SMOKE_TICKS) continue;
        const light = big ? [reach + 1.6, reach + 1, reach + 0.4] : [1.2, 0.85, 0.5];
        if (age < FIRE_TICKS) for (const r of light) under.disc(e.x + 0.5, e.y + 0.5, r, big ? 0xffc060 : 0xffa040, (big ? 0.2 : 0.12) * (1 - age / FIRE_TICKS)); // brightest in the middle
        const b = big ? detonation(id, e.x + 0.5, e.y + 0.5, age, reach) : blast(id, e.x + 0.5, e.y + 0.5, age);
        this.fx.add(b.hot, true);
        this.fx.add(b.smoke, false);
        (big ? bigJolts : jolts).push(age);
      }
    }
    // An armed bomber: a blinking warning light over it, and a red ring on the ground at its reach, until it blows.
    if (rules) for (let f = Math.max(0, tick - rules.armTicks); f <= tick; f++) for (const e of this.model.eventsAt(f)) {
      if (e.type !== 'arming' || e.id === undefined || !shows(e.id)) continue;
      const p = this.where(e.id, tick), age = time - f;
      if (!p || age >= rules.armTicks) continue;
      this.fx.add(armingLight(p.x, p.y, age, rules.armTicks), true);
      const pulse = Math.abs(Math.sin(age * Math.PI * (2 + 2 * age / rules.armTicks)));
      under.disc(p.x, p.y, reach + 0.5, 0xff3020, 0.08 + 0.14 * pulse);
      under.ring(p.x, p.y, reach + 0.5, 3 * px + 2.5 * mp, 0xff3020, 0.55 + 0.4 * pulse);
    }
    this.shaken = Math.max(blastShake(jolts, bigJolts), fallen);
    if (this.shaken > 0) { const k = time * 37; this.eye.position.x += Math.sin(k) * this.shaken; this.eye.position.y += Math.cos(k * 1.3) * this.shaken; }
    // Shots: a bolt and its sparks, and chips off the trees they hit; chips off the deposits being mined.
    const v3 = new Vector3();
    for (let f = Math.max(0, tick - Math.ceil(BOLT_TICKS + Math.max(SPARK_TICKS, CHIP_TICKS))); f <= tick; f++) {
      const fr = this.model.frame(f), age = fxTime - f;
      const hits: { from: number; x: number; y: number; tree: number | null; seen: boolean }[] = [];
      const blasted = new Set(this.model.eventsAt(f).filter((e) => e.type === 'blast').map((e) => e.id));
      for (const [from, to] of fr.shots) { if (blasted.has(from)) continue; const b = this.where(to, f); if (b) hits.push({ from, x: b.x, y: b.y, tree: null, seen: shows(to) }); }
      for (const [from, x, y] of fr.chops ?? []) hits.push({ from, x: x + 0.5, y: y + 0.5, tree: y * this.model.map.width + x, seen: seenCell(x, y) });
      for (const h of hits) {
        if (!h.seen) continue;
        const s = this.units.get(h.from), a = this.where(h.from, f);
        if (!a) continue;
        // From the end of its gun when the turret is on the map; a shot from a unit the faction cannot see is only the hit.
        const gun = s?.box.visible && s.turret ? s.turret.mesh.getWorldPosition(v3) : v3.set(a.x, 0.5, a.y);
        this.fx.add(shot(f * 7919 + h.from, gun.x, gun.y, gun.z, h.x, h.y, age, colourOf(this.model.unit(f, h.from)?.faction ?? -1), shows(h.from)), true);
        if (h.tree !== null) this.fx.add(chips(h.tree * 31 + f, h.x, h.y, age - BOLT_TICKS, [0x6b4a2b, 0x3f7a2c, 0x58a03a, 0x8a6a40], 6), false);
      }
      for (const [x, y] of fr.deposits) {
        if (age >= CHIP_TICKS || !seenCell(x, y)) continue;
        const d = this.depositAt(x, y);
        if (!d) continue;
        const ore = d.kind === 'ore';
        this.fx.add(chips(x * 31 + y * 17 + f, x + 0.5, y + 0.5, age, ore ? [this.biome.ore, 0xffe0a0] : [this.biome.crystal, 0xc8fbff], ore ? 4 : 3), !ore);
      }
    }
    this.fx.end();
    for (let f = Math.max(0, tick - 1); f <= tick; f++) {
      const age = fxTime - f;
      if (age > SHOT_TICKS) continue;
      const fade = 1 - age / SHOT_TICKS;
      // Shots at units, then shots at trees: a tree's cell shows when the faction sees it.
      const lines: { from: number; b: { x: number; y: number } | null; seen: boolean }[] = [];
      for (const [from, to] of this.model.frame(f).shots) lines.push({ from, b: this.where(to, f), seen: shows(to) });
      for (const [from, x, y] of this.model.frame(f).chops ?? [])
        lines.push({ from, b: { x: x + 0.5, y: y + 0.5 }, seen: mine === null || !!now.sight?.visible[y * this.model.map.width + x] });
      for (const { from, b, seen } of lines) {
        const a = this.where(from, f);
        if (!a || !b || !seen) continue;
        // A shot from a unit the faction cannot see is only the hit, so that the line does not give the shooter away.
        if (!shows(from)) continue; // only the hit (fx.ts), so that the line does not give the shooter away
        // A faint trail under the bolt, so that who shot whom still reads from far out, where the bolt is small.
        air.line(a.x, a.y, b.x, b.y, 3.5 * mp, colourOf(this.model.unit(f, from)?.faction ?? -1), 0.3 * fade);
        air.line(a.x, a.y, b.x, b.y, 1.2 * mp, 0xfff7d6, 0.5 * fade);
      }
    }
    for (const [from, to] of this.model.frame(tick).touch) {
      const a = this.units.get(from), b = this.units.get(to);
      if (a && b && a.box.visible && b.box.visible) air.line(a.box.position.x, a.box.position.z, b.box.position.x, b.box.position.z, 1.5 * mp, 0xffffff, 0.6);
    }

    // Whose it is, at a glance and from far away: a ring in the team's colour on the ground under every unit.
    for (const s of this.units.values()) {
      if (!s.box.visible) continue;
      const r = (s.view.kind === 'base' ? BASE_SIZE : BOT_SIZE) * 0.56 * s.box.scale.x;
      const w = Math.max(0.07 * s.box.scale.x, 1.5 * px);
      under.ring(s.box.position.x, s.box.position.z, r, w + 2.5 * px, 0x101214, 0.55); // a dark edge, so the ring reads on ground of any colour
      under.ring(s.box.position.x, s.box.position.z, r, w, colourOf(s.view.faction), 0.9);
    }

    for (const g of this.ghosts.values()) // a dashed-looking ring: its owner does not know it is still there
      for (let k = 0; k < 8; k++) under.ring(g.x + 0.5, g.y + 0.5, 0.42 * big, Math.max(1.5 * px, 1.5 * mp), GHOST, 0.8, (k * Math.PI) / 4, (k * Math.PI) / 4 + 0.45);

    const sel = selected === null ? undefined : this.units.get(selected);
    if (sel?.box.visible) {
      const u = sel.view, p = at(sel), r = (u.kind === 'base' ? BASE_SIZE : BOT_SIZE) * 0.62 * sel.box.scale.x;
      under.disc(p.x, p.y, this.model.sight(u) + 0.5, 0xffffff, 0.04).ring(p.x, p.y, this.model.sight(u) + 0.5, px + 0.5 * mp, 0xffffff, 0.35);
      if (this.model.radioRange(u) > 0) under.ring(p.x, p.y, this.model.radioRange(u), px + 0.5 * mp, colourOf(u.faction), 0.5);
      for (let k = 0; k < 4; k++) over.ring(p.x, p.y, r, Math.max(2 * px, 2 * mp), 0xffffff, 1, k * quarter + 0.35, (k + 1) * quarter - 0.35); // four arcs round it
    } else if (selected !== null) {
      const w = this.wrecks.get(selected);
      if (w?.visible) over.ring(w.position.x, w.position.z, 0.47, Math.max(2 * px, 2 * mp), 0xffffff);
    }
    const dep = this.ctl.state.deposit === null ? undefined : this.deposits[this.ctl.state.deposit];
    if (dep?.visible) for (let k = 0; k < 4; k++) over.ring(dep.position.x, dep.position.z, 0.5, Math.max(2 * px, 2 * mp), 0xffffff, 1, k * quarter + 0.35, (k + 1) * quarter - 0.35);
    this.labels(big);
  }

  /** How large the names, bars and badges over the units are drawn: 1, or more for a picture seen smaller than it is
   *  drawn (an upright recording, watched at a phone's width: director-view.ts). */
  labelScale = 1;

  /** Bars, badges and numbers, on the flat canvas over the map: each where its unit is on the screen. */
  private labels(big: number): void {
    const g = this.hud, ratio = g.canvas.width / this.screen.width, { camera, selected } = this.ctl.state;
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    g.clearRect(0, 0, this.screen.width, this.screen.height);
    const k = Math.max(0.6, Math.min(1.6, camera.zoom)) * big * this.labelScale, showLabels = camera.zoom >= 1.1;
    g.font = `700 ${Math.round(7 * k)}px ui-monospace, Menlo, Consolas, monospace`;
    g.textAlign = 'center'; g.textBaseline = 'top'; g.lineJoin = 'round';
    const text = (s: string, x: number, y: number, fill: string) => { g.lineWidth = 3; g.strokeStyle = '#000'; g.strokeText(s, x, y); g.fillStyle = fill; g.fillText(s, x, y); };
    const yaw = (camera.yaw * Math.PI) / 180, near = { x: Math.sin(yaw), y: Math.cos(yaw) }; // the way along the ground towards the camera
    const inside = (p: { x: number; y: number }) => p.x > -50 && p.y > -50 && p.x < this.screen.width + 50 && p.y < this.screen.height + 50;
    const away = (p: { x: number; y: number }) => Math.hypot(p.x - this.screen.width / 2, p.y - this.screen.height / 2);
    const tags: (Tag & { text: string; fill: string; id: number })[] = [], tagHeight = Math.round(7 * k) + 2;
    const tag = (s: string, x: number, y: number, fill: string, rank: number, id: number) => tags.push({ x, y, w: g.measureText(s).width + 3, h: tagHeight, rank, text: s, fill, id });
    for (const s of this.units.values()) {
      if (!s.box.visible) continue;
      const u = s.view, isBase = u.kind === 'base', b = s.box.position;
      const foot = this.project(b.x, 0, b.z), head = this.project(b.x, s.height * s.box.scale.x, b.z);
      const below = this.project(b.x - near.x * BOT_SIZE * 0.62 * s.box.scale.x, 0, b.z + near.y * BOT_SIZE * 0.62 * s.box.scale.x).y; // just clear of its ring
      if (!inside(foot)) continue;
      const w = (isBase ? 40 : 22) * k, top = head.y - 9 * k;
      if (isBase || u.hp < u.maxHp || u.id === selected) {
        const frac = Math.max(0, u.hp / u.maxHp);
        g.fillStyle = 'rgba(0,0,0,0.75)'; g.fillRect(foot.x - w / 2 - 1, top - 1, w + 2, 3 * k + 2);
        g.fillStyle = healthColour(frac); g.fillRect(foot.x - w / 2, top, w * frac, 3 * k);
      }
      if (isBase) continue;
      const badge = (dx: number, dy: number, fill: string, round: boolean, edge = '#000') => {
        g.fillStyle = fill; g.strokeStyle = edge; g.lineWidth = 1;
        g.beginPath();
        if (round) g.arc(foot.x + dx * k, top + dy * k, 3 * k, 0, Math.PI * 2); else g.rect(foot.x + dx * k - 2.5 * k, top + dy * k - 2.5 * k, 5 * k, 5 * k);
        g.fill(); g.stroke();
      };
      if (u.ore > 0) badge(-11, -5, css(COLOURS.ore), false);
      if (u.cargoCrystal > 0) badge(11, -5, css(COLOURS.crystal), false);
      if (!u.linked) badge(4, -5, '#0e1013', true, '#cbd5e1');
      if (u.charge === 0) badge(-4, -5, '#ef4444', true);
      // A unit with a banner over it (a callout in a cut, cut-graphics.ts) is named there: no tag on the ground too.
      if (showLabels && !this.bannered.has(u.id)) tag(this.model.botName(u.id), foot.x, below + 1, '#fff', u.id === selected ? -Infinity : away(foot) * (u.hp < u.maxHp ? 0.5 : 1), u.id);
    }
    if (showLabels) for (const [id, s] of this.ghosts) {
      const foot = this.project(s.x + 0.5 - near.x * 0.47 * big, 0, s.y + 0.5 + near.y * 0.47 * big);
      // A base has no call sign: it is the faction's base, never its id.
      const k = this.model.known(id), who = k?.kind === 'base' ? `${this.model.factions[k.faction]?.name ?? 'enemy'}'s base` : this.model.botName(id);
      if (inside(foot)) tag(`${who}?`, foot.x, foot.y + 1, css(GHOST), away(foot) + this.screen.width, id);
    }
    // Tags that would run into each other: the one nearest the middle of the view (where the camera looks, and what
    // it follows) is kept, and so is the selected unit's; a damaged unit, likely in a fight, counts as nearer.
    const kept = placeTags(tags);
    this.tagged = kept.map((i) => tags[i].id);
    for (const i of kept) text(tags[i].text, tags[i].x, tags[i].y, tags[i].fill);
  }
}
