// Messages between the viewer and its re-simulation worker. A request names an operation; each gets one result
// with the same id. The worker also sends status messages as its background hash check goes on.
// To add an operation (for example a per-faction view), add it to Request and to `handle`.
import type { FactionSight, Inspection, Resim, ResimStatus } from '../../src/replay/resim';

export type Request =
  | { id: number; op: 'load'; bytes: ArrayBuffer }
  | { id: number; op: 'inspect'; frame: number; unit: number }
  /** `count` frames from `frame` on (default 1); the answer is a list, one view per frame. */
  | { id: number; op: 'factionView'; frame: number; faction: number; count?: number }
  | { id: number; op: 'status' };
export type Reply =
  | { kind: 'result'; id: number; ok: true; value: unknown; transfer?: Transferable[] }
  | { kind: 'result'; id: number; ok: false; error: string }
  | { kind: 'status'; status: ResimStatus; /** the tick up to which every hash has been checked */ checkedTo: number };

/** The most faction views one request may ask for. */
export const MAX_VIEWS = 64;

/** Answer one request (other than load) from an engine. Shared by the worker and the in-page fallback. */
export function handle(engine: Resim | null, req: Exclude<Request, { op: 'load' }>): Reply {
  if (!engine) return { kind: 'result', id: req.id, ok: false, error: 'no replay is loaded' };
  try {
    if (req.op === 'inspect') {
      const v: Inspection | null = engine.inspect(req.frame, req.unit);
      const transfer: Transferable[] = [];
      if (v?.memory) transfer.push(v.memory.buffer);
      if (v?.changed) transfer.push(v.changed.buffer);
      return { kind: 'result', id: req.id, ok: true, value: v, transfer };
    }
    if (req.op === 'factionView') {
      const out: FactionSight[] = [];
      const n = Math.max(1, Math.min(MAX_VIEWS, Math.floor(req.count ?? 1), engine.length - req.frame));
      for (let i = 0; i < n; i++) out.push(engine.factionView(req.frame + i, req.faction));
      return { kind: 'result', id: req.id, ok: true, value: out, transfer: out.flatMap((v) => [v.known.buffer, v.visible.buffer]) };
    }
    return { kind: 'result', id: req.id, ok: true, value: engine.status() };
  } catch (e) { return { kind: 'result', id: req.id, ok: false, error: (e as Error).message }; }
}
