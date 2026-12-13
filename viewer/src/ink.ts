// Flat marks on the map (rings, lines, boxes), redrawn every frame: the 3D scene's stand-in for a 2D drawing layer.
// Everything is in map cells, x across and y down the map, and lies at one height above the ground.
import { BufferAttribute, BufferGeometry, DoubleSide, DynamicDrawUsage, Mesh, MeshBasicMaterial } from 'three';
import { linear } from './voxels';

const START = 4096; // corners to make room for at first

export class Ink {
  readonly mesh: Mesh;
  private pos = new Float32Array(START * 3);
  private rgba = new Float32Array(START * 4);
  private n = 0;
  private last = { pos: new Float32Array(0), rgba: new Float32Array(0) };
  private geometry = new BufferGeometry();

  /** `height`: how far above the ground it lies. `through`: drawn over whatever stands in front of it. */
  constructor(private height: number, through: boolean, order: number) {
    this.attributes();
    this.mesh = new Mesh(this.geometry, new MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, depthTest: !through, side: DoubleSide, toneMapped: false }));
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = order;
  }
  private attributes(): void {
    for (const [name, array, size] of [['position', this.pos, 3], ['color', this.rgba, 4]] as const) {
      const a = new BufferAttribute(array, size);
      a.setUsage(DynamicDrawUsage);
      this.geometry.setAttribute(name, a);
    }
  }

  /** How many triangles are drawn: for tests. */
  get triangles(): number { return this.n / 3; }

  clear(): this { this.n = 0; return this; }
  /** Hand what has been drawn since `clear` to the renderer. True if it differs from what was handed over last time. */
  flush(): boolean {
    const pos = this.pos.subarray(0, this.n * 3), rgba = this.rgba.subarray(0, this.n * 4), last = this.last;
    const same = last.pos.length === pos.length && last.rgba.length === rgba.length && pos.every((v, i) => v === last.pos[i]) && rgba.every((v, i) => v === last.rgba[i]);
    if (same) return false;
    this.last = { pos: pos.slice(), rgba: rgba.slice() };
    this.geometry.setDrawRange(0, this.n);
    this.geometry.attributes.position.needsUpdate = true;
    this.geometry.attributes.color.needsUpdate = true;
    return true;
  }

  private corner(x: number, y: number, c: [number, number, number], alpha: number): void {
    if (this.n * 3 >= this.pos.length) {
      const pos = new Float32Array(this.pos.length * 2), rgba = new Float32Array(this.rgba.length * 2);
      pos.set(this.pos); rgba.set(this.rgba);
      this.pos = pos; this.rgba = rgba;
      this.geometry.dispose();
      this.attributes();
    }
    this.pos.set([x, this.height, y], this.n * 3);
    this.rgba.set([c[0], c[1], c[2], alpha], this.n * 4);
    this.n++;
  }
  private quad(ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number, c: [number, number, number], alpha: number): void {
    this.corner(ax, ay, c, alpha); this.corner(bx, by, c, alpha); this.corner(cx, cy, c, alpha);
    this.corner(ax, ay, c, alpha); this.corner(cx, cy, c, alpha); this.corner(dx, dy, c, alpha);
  }

  line(ax: number, ay: number, bx: number, by: number, width: number, colour: number, alpha = 1): this {
    const len = Math.hypot(bx - ax, by - ay) || 1, nx = (-(by - ay) / len) * width / 2, ny = ((bx - ax) / len) * width / 2;
    this.quad(ax + nx, ay + ny, bx + nx, by + ny, bx - nx, by - ny, ax - nx, ay - ny, linear(colour), alpha);
    return this;
  }
  rect(x: number, y: number, w: number, h: number, colour: number, alpha = 1): this {
    this.quad(x, y, x + w, y, x + w, y + h, x, y + h, linear(colour), alpha);
    return this;
  }
  /** The outline of a rectangle, `width` thick, centred on its edge. */
  frame(x: number, y: number, w: number, h: number, width: number, colour: number, alpha = 1): this {
    const k = width / 2;
    return this.rect(x - k, y - k, w + width, width, colour, alpha).rect(x - k, y + h - k, w + width, width, colour, alpha)
      .rect(x - k, y + k, width, h - width, colour, alpha).rect(x + w - k, y + k, width, h - width, colour, alpha);
  }
  /** A circle's outline, or the part of it between two angles (radians, 0 pointing east, turning towards south). */
  ring(x: number, y: number, r: number, width: number, colour: number, alpha = 1, from = 0, to = Math.PI * 2): this {
    const steps = Math.max(3, Math.ceil(((to - from) / (Math.PI * 2)) * Math.min(96, 16 + r * 12))), c = linear(colour);
    const r0 = Math.max(0, r - width / 2), r1 = r + width / 2;
    for (let i = 0; i < steps; i++) {
      const a = from + ((to - from) * i) / steps, b = from + ((to - from) * (i + 1)) / steps;
      this.quad(x + Math.cos(a) * r0, y + Math.sin(a) * r0, x + Math.cos(a) * r1, y + Math.sin(a) * r1, x + Math.cos(b) * r1, y + Math.sin(b) * r1, x + Math.cos(b) * r0, y + Math.sin(b) * r0, c, alpha);
    }
    return this;
  }
  disc(x: number, y: number, r: number, colour: number, alpha = 1): this { return this.ring(x, y, r / 2, r, colour, alpha); }
}
