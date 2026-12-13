// Turns whatever an agent wrote into a valid look, or says to use the default. Never throws, never rejects:
// each repair is reported as a warning the agent can act on.
import { defaultTurret } from './defaults';
import { LOOK, ROLES, type Grid, type Livery, type Look, type Turret } from './types';

type Dims = { rows: number; half: number; maxH: number };
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function cap(warnings: string[]): string[] {
  if (warnings.length <= LOOK.maxWarnings) return warnings;
  return [...warnings.slice(0, LOOK.maxWarnings), `and ${warnings.length - LOOK.maxWarnings} more`];
}

/** Repair one pair of grids to `d`. Returns the cells (role or '.', height) and how many are filled. */
function repairGrid(colour: unknown[], height: unknown, d: Dims, label: string, warnings: string[]): { cells: [string, number][][]; filled: number } {
  const heights = Array.isArray(height) ? height : [];
  if (!Array.isArray(height)) warnings.push(`${label}: no height grid; every coloured cell is 1 block tall`);
  let wrongLen = 0, unknown = 0, badDigit = 0, tooHigh = 0, disagree = 0, filled = 0;
  const cells: [string, number][][] = [];
  for (let y = 0; y < d.rows; y++) {
    const cr = typeof colour[y] === 'string' ? [...(colour[y] as string)] : [];
    const hr = typeof heights[y] === 'string' ? [...(heights[y] as string)] : [];
    if (y < colour.length && cr.length !== d.half) wrongLen++;
    else if (Array.isArray(height) && y < heights.length && hr.length !== d.half) wrongLen++;
    const row: [string, number][] = [];
    for (let x = 0; x < d.half; x++) {
      let ch = cr[x] ?? '.';
      if (ch !== '.' && !ROLES.includes(ch)) { unknown++; ch = 'P'; }
      const digit = hr[x] ?? '0';
      let h = 0;
      if (/^[0-9]$/.test(digit)) h = Number(digit); else badDigit++;
      if (h > d.maxH) { tooHigh++; h = d.maxH; }
      if (ch === '.' && h > 0) { disagree++; h = 0; }
      else if (ch !== '.' && h === 0) { if (Array.isArray(height) && hr[x] !== undefined) disagree++; h = 1; }
      if (ch !== '.') filled++;
      row.push([ch, h]);
    }
    cells.push(row);
  }
  const given = Math.max(colour.length, heights.length);
  if (colour.length < d.rows) warnings.push(`${label}: ${plural(d.rows - colour.length, 'row is', 'rows are')} missing (left empty); it needs ${d.rows}`);
  if (given > d.rows) warnings.push(`${label}: ${plural(given - d.rows, 'extra row', 'extra rows')} dropped; it has ${d.rows}`);
  if (wrongLen) warnings.push(`${label}: ${plural(wrongLen, 'row was', 'rows were')} not ${d.half} characters long (padded or cut)`);
  if (unknown) warnings.push(`${label}: ${plural(unknown, 'unknown letter', 'unknown letters')} became P`);
  if (badDigit) warnings.push(`${label}: ${plural(badDigit, 'height that is not a digit', 'heights that are not digits')} read as 0`);
  if (tooHigh) warnings.push(`${label}: ${plural(tooHigh, 'height', 'heights')} above ${d.maxH} lowered to ${d.maxH}`);
  if (disagree) warnings.push(`${label}: ${plural(disagree, 'cell', 'cells')} where colour and height disagreed (colour wins)`);
  return { cells, filled };
}

const toGrid = (cells: [string, number][][]): Grid => ({ colour: cells.map((r) => r.map((c) => c[0]).join('')), height: cells.map((r) => r.map((c) => c[1]).join('')) });

/** Make sure the model carries the team colour: accent cells first, then the highest cells. */
function ensureTeam(cells: [string, number][][], label: string, warnings: string[]): void {
  const need = Math.ceil(LOOK.teamCells / 2); // each cell of the half is two after mirroring
  const count = () => cells.reduce((n, r) => n + r.filter((c) => c[0] === 'T').length, 0);
  if (count() >= need) return;
  let recoloured = 0;
  for (const r of cells) for (const c of r) if (c[0] === 'A') { c[0] = 'T'; recoloured++; }
  if (count() < need) {
    const rest = cells.flat().filter((c) => c[0] !== '.' && c[0] !== 'T').sort((a, b) => b[1] - a[1]);
    for (const c of rest) { if (count() >= need) break; c[0] = 'T'; recoloured++; }
  }
  warnings.push(`${label}: fewer than ${LOOK.teamCells} team-colour (T) cells; ${plural(recoloured, 'cell', 'cells')} recoloured to T (accent first, then the highest)`);
}

function repairTurret(input: unknown, warnings: string[]): Turret {
  if (!isObject(input) || !Array.isArray(input.colour)) {
    warnings.push('turret: none given; the standard turret is used');
    return defaultTurret();
  }
  const t = LOOK.turret, rows = Math.max(t.minRows, Math.min(t.maxRows, input.colour.length));
  const { cells, filled } = repairGrid(input.colour, input.height, { rows, half: t.half, maxH: t.maxH }, 'turret', warnings);
  if (!filled) {
    warnings.push('turret: empty; the standard turret is used');
    return defaultTurret();
  }
  const row = (v: unknown, name: string, fallback: number, max: number): number => {
    if (v === undefined) return fallback;
    if (typeof v !== 'number' || !Number.isInteger(v)) { warnings.push(`turret: ${name} is not a whole number; ${fallback} used`); return fallback; }
    const c = Math.max(0, Math.min(max, v));
    if (c !== v) warnings.push(`turret: ${name} ${v} is out of range; ${c} used`);
    return c;
  };
  return { ...toGrid(cells), pivot_row: row(input.pivot_row, 'pivot_row', rows - 2, rows - 1), mount_row: row(input.mount_row, 'mount_row', LOOK.hull.rows / 2, LOOK.hull.rows - 1) };
}

/**
 * Read a look as an agent wrote it. `look: null` means the design uses its default look: the input was
 * absent (no warning) or unusable (one warning). `armed`: the design has a weapon, so it carries a turret.
 */
export function repairLook(input: unknown, kind: 'bot' | 'base', armed: boolean): { look: Look | null; warnings: string[] } {
  if (input === undefined || input === null) return { look: null, warnings: [] };
  const useless = (why: string) => ({ look: null, warnings: [`look: ${why}; the default look is used`] });
  if (!isObject(input)) return useless('it must be an object with colour and height grids');
  if (!Array.isArray(input.colour)) return useless('it has no colour grid');
  const warnings: string[] = [], label = kind === 'base' ? 'base' : 'hull';
  const { cells, filled } = repairGrid(input.colour, input.height, kind === 'base' ? LOOK.base : LOOK.hull, label, warnings);
  if (!filled) return useless('it has no coloured cells');
  ensureTeam(cells, label, warnings);
  const look: Look = toGrid(cells);
  if (kind === 'bot' && armed) look.turret = repairTurret(input.turret, warnings);
  else if (input.turret !== undefined && input.turret !== null) warnings.push(kind === 'base' ? 'turret: a base has none; ignored' : 'turret: this design has no weapon; ignored');
  return { look, warnings: cap(warnings) };
}

const HEX = /^#[0-9a-f]{6}$/i;
function luminance(hex: string): number {
  const ch = (i: number) => { const v = parseInt(hex.slice(i, i + 2), 16) / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * ch(1) + 0.7152 * ch(3) + 0.0722 * ch(5);
}
function lighten(hex: string): string {
  let rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const out = () => '#' + rgb.map((v) => v.toString(16).padStart(2, '0')).join('');
  while (luminance(out()) < LOOK.minLuminance) rgb = rgb.map((v) => Math.min(255, v + 8));
  return out();
}

/** Read a faction's colours. A part left out, or unusable, keeps its current value. */
export function repairLivery(input: unknown, current: Livery): { livery: Livery; warnings: string[] } {
  const livery = { ...current }, warnings: string[] = [];
  if (input === undefined || input === null) return { livery, warnings };
  if (!isObject(input)) return { livery, warnings: ['livery: it must be an object with primary and accent colours; unchanged'] };
  for (const key of ['primary', 'accent'] as const) {
    const v = input[key];
    if (v === undefined) continue;
    if (typeof v !== 'string' || !HEX.test(v)) { warnings.push(`livery: ${key} must be a colour like "#c8372d"; unchanged`); continue; }
    let colour = v.toLowerCase();
    if (luminance(colour) < LOOK.minLuminance) { colour = lighten(colour); warnings.push(`livery: ${key} ${v} is too dark to see on the ground; lightened to ${colour}`); }
    livery[key] = colour;
  }
  return { livery, warnings };
}
