// The rating graph's geometry: a line through the ratings and a band for their uncertainty, as SVG coordinates.
export interface RatingPoint { rating: number; spread: number }
export interface RatingChart {
  width: number; height: number;
  /** The line, one "x,y" per point, oldest first. */
  line: string;
  /** The band's outline: the upper edge left to right, then the lower edge back. */
  band: string;
  /** Horizontal rules: where, and the rating each marks. */
  rules: { y: number; rating: number }[];
  /** Where each point sits. */
  points: { x: number; y: number }[];
  /** Whether the band runs past the top or bottom of the chart (it is cut there). */
  clipped: boolean;
}

/** How far above and below the line the chart reaches for the band at most: a new model's uncertainty is several
 *  hundred points, and an axis drawn to hold all of it leaves the line flat in the middle. */
export const BAND_REACH = 250;

const round = (n: number): number => Math.round(n * 10) / 10;

/** A step for the rules that gives two to five of them across the range. */
function ruleStep(range: number): number {
  for (const step of [25, 50, 100, 200, 500, 1000]) if (range / step <= 4) return step;
  return 2000;
}

/** Lays out `points` (oldest first) in a `width` × `height` box, leaving `left` for the labels. One point sits in the middle. */
export function ratingChart(points: readonly RatingPoint[], width = 760, height = 230, left = 48, pad = 12): RatingChart {
  if (!points.length) return { width, height, line: '', band: '', rules: [], points: [], clipped: false };
  const reach = (p: RatingPoint) => Math.min(p.spread, BAND_REACH);
  const top = Math.max(...points.map((p) => p.rating + reach(p))), bottom = Math.min(...points.map((p) => p.rating - reach(p)));
  const step = ruleStep(Math.max(top - bottom, 1));
  const lo = Math.floor(bottom / step) * step, hi = Math.max(Math.ceil(top / step) * step, lo + step);
  const x = (i: number) => round(points.length === 1 ? (left + width - pad) / 2 : left + pad + (i * (width - left - 2 * pad)) / (points.length - 1));
  const y = (v: number) => round(pad + ((hi - Math.max(lo, Math.min(hi, v))) * (height - 2 * pad)) / (hi - lo));
  const at = points.map((p, i) => ({ x: x(i), y: y(p.rating) }));
  const upper = points.map((p, i) => `${x(i)},${y(p.rating + p.spread)}`);
  const lower = points.map((p, i) => `${x(i)},${y(p.rating - p.spread)}`).reverse();
  const clipped = points.some((p) => p.rating + p.spread > hi || p.rating - p.spread < lo);
  const rules: RatingChart['rules'] = [];
  for (let v = lo; v <= hi; v += step) rules.push({ y: y(v), rating: v });
  return { width, height, line: at.map((p) => `${p.x},${p.y}`).join(' '), band: [...upper, ...lower].join(' '), rules, points: at, clipped };
}
