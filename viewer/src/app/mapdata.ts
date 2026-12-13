// What the map picker shows about a map: a small picture and a few facts, worked out from the map file alone.
import { COLOURS, FACTION_COLOURS } from '../../../src/palette';

/** A file in maps/, as maps/index.json lists them. */
export interface MapFile {
  name: string; width: number; height: number; rows: string[];
  deposits: { x: number; y: number; kind: string; amount: number }[];
  sites: { x: number; y: number }[];
}
export interface MapIndex { maps: MapFile[] }

export const GROUND = 0, ROCK = 1, WATER = 2, FOREST = 3;

export interface MapPreview {
  width: number; height: number;
  /** One of GROUND, ROCK, WATER, FOREST per cell, row by row. */
  cells: Uint8Array;
  deposits: { x: number; y: number; kind: string }[];
  sites: { x: number; y: number }[];
}

export function mapPreview(map: MapFile): MapPreview {
  const cells = new Uint8Array(map.width * map.height);
  for (let y = 0; y < map.height; y++) {
    const row = map.rows[y] ?? '';
    for (let x = 0; x < map.width; x++) cells[y * map.width + x] = row[x] === '#' ? ROCK : row[x] === '~' ? WATER : row[x] === '^' ? FOREST : GROUND;
  }
  return { width: map.width, height: map.height, cells, deposits: map.deposits.map(({ x, y, kind }) => ({ x, y, kind })), sites: map.sites.map(({ x, y }) => ({ x, y })) };
}

export interface MapFacts {
  size: string;
  players: number;
  /** Straight-line distance in cells between the two nearest bases, rounded; null with fewer than two sites. */
  baseDistance: number | null;
  ore: number; crystal: number;
  oreDeposits: number; crystalDeposits: number;
}

export function mapFacts(map: MapFile): MapFacts {
  let nearest = Infinity;
  for (let i = 0; i < map.sites.length; i++) for (let j = i + 1; j < map.sites.length; j++) {
    nearest = Math.min(nearest, Math.hypot(map.sites[i].x - map.sites[j].x, map.sites[i].y - map.sites[j].y));
  }
  const of = (kind: string) => map.deposits.filter((d) => d.kind === kind);
  const sum = (kind: string) => of(kind).reduce((a, d) => a + d.amount, 0);
  return {
    size: `${map.width} × ${map.height}`, players: map.sites.length, baseDistance: Number.isFinite(nearest) ? Math.round(nearest) : null,
    ore: sum('ore'), crystal: sum('crystal'), oreDeposits: of('ore').length, crystalDeposits: of('crystal').length,
  };
}

/** The facts as one sentence, for the picture's text alternative. */
export function describeMap(map: MapFile): string {
  const f = mapFacts(map);
  return `${map.name}: ${f.size} cells, up to ${f.players} factions` + (f.baseDistance === null ? '' : `, nearest bases ${f.baseDistance} cells apart`)
    + `, ${f.oreDeposits} ore deposits, ${f.crystalDeposits} crystal deposits.`;
}

const css = (c: number) => '#' + c.toString(16).padStart(6, '0');
const TERRAIN = [css(0x2b3038), css(COLOURS.wall), css(COLOURS.water), css(COLOURS.forest)];

/** Draws the preview at a whole number of pixels per cell, no wider or taller than `max`. */
export function drawPreview(canvas: HTMLCanvasElement, p: MapPreview, max = 192): void {
  const cell = Math.max(1, Math.floor(max / Math.max(p.width, p.height)));
  canvas.width = p.width * cell; canvas.height = p.height * cell;
  const g = canvas.getContext('2d');
  if (!g) return;
  for (let t = 0; t < TERRAIN.length; t++) {
    g.fillStyle = TERRAIN[t];
    if (t === GROUND) { g.fillRect(0, 0, canvas.width, canvas.height); continue; }
    for (let y = 0; y < p.height; y++) for (let x = 0; x < p.width; x++) if (p.cells[y * p.width + x] === t) g.fillRect(x * cell, y * cell, cell, cell);
  }
  const dot = Math.max(3, cell + 1);
  for (const d of p.deposits) {
    g.fillStyle = css(d.kind === 'crystal' ? COLOURS.crystal : COLOURS.ore);
    g.fillRect(Math.round((d.x + 0.5) * cell - dot / 2), Math.round((d.y + 0.5) * cell - dot / 2), dot, dot);
  }
  const base = Math.max(7, cell * 3);
  p.sites.forEach((s, i) => {
    const x = Math.round((s.x + 0.5) * cell - base / 2), y = Math.round((s.y + 0.5) * cell - base / 2);
    g.fillStyle = '#000'; g.fillRect(x - 1, y - 1, base + 2, base + 2);
    g.fillStyle = css(FACTION_COLOURS[i % FACTION_COLOURS.length]); g.fillRect(x, y, base, base);
  });
}
