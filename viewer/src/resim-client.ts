// The viewer's handle on re-simulation. `WorkerResim` runs the engine in a Web Worker so that the page never
// waits on it; `LocalResim` runs it in the page (for tests, and where a worker cannot be started).
import type { Replay } from '../../src/replay/format';
import { Resim, type Inspection, type ResimStatus } from '../../src/replay/resim';
import { handle, type Reply, type Request } from './resim-protocol';

export type { Inspection, ResimStatus };
type DistributiveOmit<T, K extends keyof any> = T extends unknown ? Omit<T, K> : never;

export interface ResimSource {
  /** A unit or wreck as viewer frame `frame` shows it, or null if neither is there. */
  inspect(frame: number, unit: number): Promise<Inspection | null>;
  /** The latest hash-check report, or null before the first. */
  status(): ResimStatus | null;
  /** Called with each new report. Returns a function that stops the calls. */
  onStatus(cb: (s: ResimStatus) => void): () => void;
}

abstract class Base implements ResimSource {
  protected last: ResimStatus | null = null;
  private listeners = new Set<(s: ResimStatus) => void>();
  abstract inspect(frame: number, unit: number): Promise<Inspection | null>;
  status(): ResimStatus | null { return this.last; }
  onStatus(cb: (s: ResimStatus) => void): () => void { this.listeners.add(cb); return () => this.listeners.delete(cb); }
  protected report(s: ResimStatus): void { this.last = s; for (const l of this.listeners) l(s); }
}

export class WorkerResim extends Base {
  private next = 1;
  private waiting = new Map<number, { ok: (v: any) => void; fail: (e: Error) => void }>();
  readonly ready: Promise<ResimStatus>;

  constructor(private worker: Worker, bytes: Uint8Array) {
    super();
    worker.onmessage = (e: MessageEvent<Reply>) => {
      const r = e.data;
      if (r.kind === 'status') { this.report(r.status); return; }
      const w = this.waiting.get(r.id);
      this.waiting.delete(r.id);
      if (r.ok) w?.ok(r.value); else w?.fail(new Error(r.error));
    };
    const copy = bytes.slice();
    this.ready = this.call<ResimStatus>({ op: 'load', bytes: copy.buffer }, [copy.buffer]).then((s) => { this.report(s); return s; });
  }
  private call<T>(req: DistributiveOmit<Request, 'id'>, transfer: Transferable[] = []): Promise<T> {
    const id = this.next++;
    return new Promise<T>((ok, fail) => { this.waiting.set(id, { ok, fail }); this.worker.postMessage({ ...req, id }, transfer); });
  }
  inspect(frame: number, unit: number): Promise<Inspection | null> { return this.call({ op: 'inspect', frame, unit }); }
  terminate(): void { this.worker.terminate(); }
}

export class LocalResim extends Base {
  readonly engine: Resim;
  constructor(replay: Replay) {
    super();
    this.engine = new Resim(replay);
    this.last = this.engine.status();
  }
  inspect(frame: number, unit: number): Promise<Inspection | null> {
    const r = handle(this.engine, { id: 0, op: 'inspect', frame, unit });
    this.report(this.engine.status());
    return r.kind === 'result' && r.ok ? Promise.resolve(r.value as Inspection | null) : Promise.reject(new Error(r.kind === 'result' && !r.ok ? r.error : 'no answer'));
  }
}
