// The turn updates of a match that ran with nobody awake: what the agent's wake-up report would have said at
// every interval, built by the same `observe` a woken agent's report comes from, so the two cannot drift apart.
// A whole game of full reports is too long to read, and most of each one repeats the one before, so after the
// first update only what changed is written: a part that reads the same as last time is left out, and deposits
// and map rows are listed only when they change. Nothing a woken agent would have been told is dropped.
import type { Match } from '../sim/sim';
import { Library } from './library';
import { FactionView, MAP_KEY, emptyCounts, knownBox, knownRows, observe, type ReportPart } from './observe';

/** Said once, above the updates. */
export const UPDATES_KEY =
  'After the first update, a part that reads the same as in the update before is left out, deposits are listed only when their amount as last seen changes, and map rows only when more of them is known.';

/** What to write when a part that was there is there no longer. */
const GONE: Partial<Record<ReportPart['key'], string>> = { lost: 'Out of contact: none', wrecks: 'Wrecks known: none' };

/** One faction's updates at one interval. Several can share a view: each keeps its own "since the last update". */
export class UpdateLog {
  readonly updates: string[] = [];
  private lastTick = -1;
  private lastWake = 0;
  private knownAtWake = 0;
  private read = emptyCounts();
  private said = new Map<ReportPart['key'], string>();
  private deposits = new Map<number, { x: number; y: number; kind: string; amount: number }>();
  private rows: string[] = [];
  private lib = new Library();

  /** With `keepFull`: each whole report as a woken agent would have read it, besides the update. */
  readonly full?: { tick: number; text: string; map: string[] }[];
  constructor(private view: FactionView, readonly every: number, keepFull = false) { if (keepFull) this.full = []; }

  /** Call before every tick, and once more when the match is over. */
  step(m: Match, over = false): void {
    const t = m.state.tick;
    if (t === this.lastTick || !(over || t % this.every === 0)) return;
    // The view's own marks belong to whoever else reads it; this log's are put in for the length of the report.
    const v = this.view, mine = { lastWake: v.lastWake, knownAtWake: v.knownAtWake, read: v.read, undeliver: v.undeliver };
    v.lastWake = this.lastWake; v.knownAtWake = this.knownAtWake; v.read = this.read;
    const obs = observe(m, v, this.lib, { image: false });
    this.lastWake = v.lastWake; this.knownAtWake = v.knownAtWake; this.read = v.read;
    v.lastWake = mine.lastWake; v.knownAtWake = mine.knownAtWake; v.read = mine.read; v.undeliver = mine.undeliver;

    // Nobody is awake to write to or be written to: no messages, no notes.
    // With the map as known then, whole and with other sides' units where last seen, which a report shows only small.
    this.full?.push({ tick: t, text: obs.parts!.filter((p) => p.key !== 'dms' && p.key !== 'notes').map((p) => p.text).join('\n\n'), map: knownRows(m, v.faction, 0, 0, m.map.width - 1, m.map.height - 1, true) });
    const first = this.lastTick < 0;
    const out = [`=== Tick ${t}${over ? ', the end of the match' : ''} ===`];
    const here = new Set<ReportPart['key']>();
    for (const part of obs.parts!) {
      if (part.key === 'head' || part.key === 'dms' || part.key === 'notes') continue; // nobody is awake to write to or be written to
      here.add(part.key);
      let text: string | null = part.text.replaceAll('the last wake-up', 'the last update');
      if (part.key === 'deposits') text = this.depositsPart(text, first);
      else if (part.key === 'map') text = this.mapPart(m, first);
      else if (this.said.get(part.key) === text) text = null;
      else this.said.set(part.key, text);
      if (text) out.push(text);
    }
    for (const key of [...this.said.keys()]) {
      if (here.has(key)) continue;
      this.said.delete(key);
      if (GONE[key]) out.push(GONE[key]!);
    }
    this.updates.push(out.join('\n'));
    this.lastTick = t;
  }

  private depositsPart(full: string, first: boolean): string | null {
    const now = new Map([...this.view.deposits].map(([k, d]) => [k, { x: d.x, y: d.y, kind: d.kind, amount: d.amount }]));
    const before = this.deposits;
    this.deposits = now;
    if (first) return full;
    const changes: string[] = [];
    for (const [k, d] of now) {
      const was = before.get(k);
      if (!was) changes.push(`found (${d.x},${d.y}) ${d.kind} ${d.amount}`);
      else if (was.amount !== d.amount) changes.push(`(${d.x},${d.y}) ${d.kind} ${was.amount} to ${d.amount}`);
    }
    for (const [k, d] of before) if (!now.has(k)) changes.push(`(${d.x},${d.y}) ${d.kind} gone, mined out`);
    return changes.length ? `Deposits known, changes: ${changes.join('; ')}` : null;
  }

  private mapPart(m: Match, first: boolean): string | null {
    const f = this.view.faction, box = knownBox(m, f);
    if (!box) return null;
    // Always the full width, so that a row lines up with the same row in an earlier update.
    const rows = knownRows(m, f, 0, 0, m.map.width - 1, m.map.height - 1);
    const before = this.rows;
    this.rows = rows;
    const changed = rows.filter((r, y) => r !== before[y] && (!first || (y >= box.y0 && y <= box.y1)));
    if (!changed.length) return null;
    const head = `Map: ${box.cells} of ${m.map.width * m.map.height} cells known`;
    return first
      ? `${head}, within x ${box.x0}..${box.x1}, y ${box.y0}..${box.y1}. Columns x 0..${m.map.width - 1} left to right, y on the left; ${MAP_KEY}. Rows not shown are all unknown:\n${changed.join('\n')}`
      : `${head}. Rows that changed:\n${changed.join('\n')}`;
  }
}
