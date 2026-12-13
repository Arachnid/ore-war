// The viewer's handle on re-simulation. `WorkerResim` runs the engine in a Web Worker so that the page never
// waits on it; `LocalResim` runs it in the page (for tests, and where a worker cannot be started).
import type { HeaderLine, Replay } from '../../src/replay/format';
import { Resim, type FactionSight, type Inspection, type ResimPart, type ResimStatus } from '../../src/replay/resim';
import { handle, type Reply, type Request } from './resim-protocol';

export type { FactionSight, Inspection, ResimStatus };
type DistributiveOmit<T, K extends keyof any> = T extends unknown ? Omit<T, K> : never;

export interface ResimSource {
  /** A unit or wreck as viewer frame `frame` shows it, or null if neither is there. */
  inspect(frame: number, unit: number): Promise<Inspection | null>;
  /** What one faction knew and could see as viewer frame `frame` shows it (src/replay/faction.ts). */
  factionView(frame: number, faction: number): Promise<FactionSight>;
  /** The same for `count` frames in a row from `frame` (at most MAX_VIEWS, and no further than the last frame). */
  factionViews(frame: number, faction: number, count: number): Promise<FactionSight[]>;
  /** The latest hash-check report, or null before the first. */
  status(): ResimStatus | null;

  /** Called with each new report. Returns a function that stops the calls. */
  onStatus(cb: (s: ResimStatus) => void): () => void;
}

abstract class Base implements ResimSource {
  protected last: ResimStatus | null = null;
  private listeners = new Set<(s: ResimStatus) => void>();
  abstract inspect(frame: number, unit: number): Promise<Inspection | null>;
  abstract factionViews(frame: number, faction: number, count: number): Promise<FactionSight[]>;
  /** A match in progress: what the lines that have just arrived add (see `resimPart`). Frames up to the new
   *  last one can be asked for straight away; requests are answered in the order they were made. */
  abstract append(part: ResimPart): void;
  factionView(frame: number, faction: number): Promise<FactionSight> { return this.factionViews(frame, faction, 1).then((l) => l[0]); }
  status(): ResimStatus | null { return this.last; }
  onStatus(cb: (s: ResimStatus) => void): () => void { this.listeners.add(cb); return () => this.listeners.delete(cb); }
  protected report(s: ResimStatus): void { this.last = s; for (const l of this.listeners) l(s); }
}

export class WorkerResim extends Base {
  private next = 1;
  private waiting = new Map<number, { ok: (v: any) => void; fail: (e: Error) => void }>();
  readonly ready: Promise<ResimStatus>;

  /** `from`: a replay file's bytes, or for a match in progress its header and what there is of it so far. */
  constructor(private worker: Worker, from: Uint8Array | { header: HeaderLine; part: ResimPart }) {
    super();
    worker.onmessage = (e: MessageEvent<Reply>) => {
      const r = e.data;
      if (r.kind === 'status') { this.report(r.status); return; }
      const w = this.waiting.get(r.id);
      this.waiting.delete(r.id);
      if (r.ok) w?.ok(r.value); else w?.fail(new Error(r.error));
    };
    const copy = from instanceof Uint8Array ? from.slice() : null;
    this.ready = (copy ? this.call<ResimStatus>({ op: 'load', bytes: copy.buffer }, [copy.buffer]) : this.call<ResimStatus>({ op: 'open', ...(from as { header: HeaderLine; part: ResimPart }) }))
      .then((s) => { this.report(s); return s; });
  }
  append(part: ResimPart): void { void this.call<ResimStatus>({ op: 'append', part }).then((s) => this.report(s), () => {}); }
  private call<T>(req: DistributiveOmit<Request, 'id'>, transfer: Transferable[] = []): Promise<T> {
    const id = this.next++;
    return new Promise<T>((ok, fail) => { this.waiting.set(id, { ok, fail }); this.worker.postMessage({ ...req, id }, transfer); });
  }
  inspect(frame: number, unit: number): Promise<Inspection | null> { return this.call({ op: 'inspect', frame, unit }); }
  factionViews(frame: number, faction: number, count: number): Promise<FactionSight[]> { return this.call({ op: 'factionView', frame, faction, count }); }
  terminate(): void { this.worker.terminate(); }
}

export class LocalResim extends Base {
  readonly engine: Resim;
  constructor(replay: Replay) {
    super();
    this.engine = new Resim(replay);
    this.last = this.engine.status();
  }
  /** `replay` is read as it stands; what is added to it later must be given to `append`. */
  append(part: ResimPart): void { this.engine.append(part); this.report(this.engine.status()); }
  private ask<T>(req: DistributiveOmit<Exclude<Request, { op: 'load' | 'open' }>, 'id'>): Promise<T> {
    const r = handle(this.engine, { ...req, id: 0 });
    this.report(this.engine.status());
    return r.kind === 'result' && r.ok ? Promise.resolve(r.value as T) : Promise.reject(new Error(r.kind === 'result' && !r.ok ? r.error : 'no answer'));
  }
  inspect(frame: number, unit: number): Promise<Inspection | null> { return this.ask({ op: 'inspect', frame, unit }); }
  factionViews(frame: number, faction: number, count: number): Promise<FactionSight[]> { return this.ask({ op: 'factionView', frame, faction, count }); }
}
