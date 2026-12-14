// A match's poster: one still of it for lists, its page and link previews: the moment with the most shooting, framed
// round the units in it (or, with no shooting, the busiest moment, round every unit).
// The picture is taken by the viewer in a headless browser (preview.ts), as a one-shot cut.
import type { Replay } from '../replay/format';
import type { Shot, ShotsFile } from './shots';

/** The poster's size: what link previews ask for. */
export const POSTER = { width: 1200, height: 630 } as const;
/** The overview's size: the 16:9 box the front page shows a match in before it plays. */
export const OVERVIEW = { width: 1280, height: 720 } as const;
/** Which still: the poster's liveliest moment, or the whole map as the match opens. */
export type StillView = 'poster' | 'overview';
/** Ticks either side of a tick whose shots count towards it. */
const WINDOW = 15;
/** Cells round what is framed, and the fewest cells across. */
const PAD = 5, MIN_WIDE = 18;

type Box = { x: number; y: number; width: number; height: number };

/** The tick to show: the one with the most shots fired near it, or, in a match without any, the one with the most units. */
export function posterTick(replay: Pick<Replay, 'ticks'>): number {
  const ticks = replay.ticks;
  if (!ticks.length) return 0;
  const shots = ticks.map((t) => t.shots.length);
  let best = -1, bestShots = 0, run = 0;
  for (let i = 0; i < ticks.length; i++) {
    run += shots[i] - (i - 2 * WINDOW - 1 >= 0 ? shots[i - 2 * WINDOW - 1] : 0);
    if (run > bestShots) { bestShots = run; best = i - WINDOW; }
  }
  if (best >= 0) return ticks[Math.max(0, Math.min(ticks.length - 1, best))].t;
  let most = 0;
  for (let i = 1; i < ticks.length; i++) if (ticks[i].units.length > ticks[most].units.length) most = i;
  return ticks[most].t;
}

/** The cells to frame at a tick: those of units in the shooting about then, or else of every unit; padded, widened
 *  to the poster's shape and kept on the map. */
export function posterFrame(replay: Pick<Replay, 'ticks' | 'header'>, tick: number): Box {
  const { width: mapW, height: mapH } = replay.header.map;
  const at = replay.ticks.findIndex((t) => t.t === tick);
  const frame = at < 0 ? replay.ticks[replay.ticks.length - 1] : replay.ticks[at];
  const where = new Map<number, [number, number]>((frame?.units ?? []).map((u) => [u[0], [u[3], u[4]]]));
  const fighting = new Set<number>();
  for (let i = Math.max(0, at - WINDOW); at >= 0 && i <= Math.min(replay.ticks.length - 1, at + WINDOW); i++) for (const s of replay.ticks[i].shots) { fighting.add(s[0]); fighting.add(s[1]); }
  const cells = [...(fighting.size ? [...fighting].map((id) => where.get(id)).filter((c): c is [number, number] => !!c) : []), ...(fighting.size ? [] : where.values())];
  if (!cells.length) return { x: 0, y: 0, width: mapW, height: mapH };
  let x0 = Math.min(...cells.map((c) => c[0])) - PAD, x1 = Math.max(...cells.map((c) => c[0])) + 1 + PAD;
  let y0 = Math.min(...cells.map((c) => c[1])) - PAD, y1 = Math.max(...cells.map((c) => c[1])) + 1 + PAD;
  // Widen to the poster's shape, at least MIN_WIDE across, about the middle of what is framed.
  const aspect = POSTER.width / POSTER.height;
  let w = Math.max(x1 - x0, MIN_WIDE, (y1 - y0) * aspect), h = Math.max(y1 - y0, w / aspect);
  w = Math.min(w, mapW); h = Math.min(h, mapH);
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  x0 = Math.round(Math.max(0, Math.min(mapW - w, cx - w / 2))); y0 = Math.round(Math.max(0, Math.min(mapH - h, cy - h / 2)));
  return { x: x0, y: y0, width: Math.round(w), height: Math.round(h) };
}

/** A cut of one still shot that shows the poster's moment, for a match with no cut of its own. */
export function posterCut(replay: Pick<Replay, 'ticks' | 'header'>, digest: string): ShotsFile {
  const tick = posterTick(replay);
  const shot: Shot = { from: tick, to: tick, speed: 0, holdMs: 1000, camera: { fit: posterFrame(replay, tick) }, narration: '', hud: false };
  return { version: 1, replay: digest, author: 'poster', title: '', shots: [shot] } as ShotsFile;
}

/** A cut of one still shot of the whole map at the match's first tick: what stands in on the front page while the
 *  match itself loads, so the picture there is voxels from the first moment. */
export function overviewCut(replay: Pick<Replay, 'ticks' | 'header'>, digest: string): ShotsFile {
  const tick = replay.ticks[0]?.t ?? 0;
  const { width, height } = replay.header.map;
  const shot: Shot = { from: tick, to: tick, speed: 0, holdMs: 1000, camera: { fit: { x: 0, y: 0, width, height } }, narration: '', hud: false };
  return { version: 1, replay: digest, author: 'poster', title: '', shots: [shot] } as ShotsFile;
}
