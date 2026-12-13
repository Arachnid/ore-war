// Messages between the viewer and its re-simulation worker. A request names an operation; each gets one result
// with the same id. The worker also sends status messages as its background hash check goes on.
// To add an operation (for example a per-faction view), add it to Request and to `handle`.
import type { Inspection, Resim, ResimStatus } from '../../src/replay/resim';

export type Request =
  | { id: number; op: 'load'; bytes: ArrayBuffer }
  | { id: number; op: 'inspect'; frame: number; unit: number }
  | { id: number; op: 'status' };
export type Reply =
  | { kind: 'result'; id: number; ok: true; value: unknown; transfer?: Transferable[] }
  | { kind: 'result'; id: number; ok: false; error: string }
  | { kind: 'status'; status: ResimStatus; /** the tick up to which every hash has been checked */ checkedTo: number };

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
    return { kind: 'result', id: req.id, ok: true, value: engine.status() };
  } catch (e) { return { kind: 'result', id: req.id, ok: false, error: (e as Error).message }; }
}
