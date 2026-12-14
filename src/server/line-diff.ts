// What changed between two versions of a text file, line by line, as hunks with a few lines of context around each
// change: for the code page's view of a commit (cloud/src/agents.ts diffAt). Myers' O(ND) diff; past MAX_EDITS
// changes it stops looking for common lines and shows the rest as replaced.
import type { DiffLine, Hunk } from './api';

/** Lines of unchanged context kept around each change. */
export const CONTEXT = 3;
/** The most edits searched for before the middle of a file is shown as wholly replaced. */
export const MAX_EDITS = 1000;

/** A text's lines, without the last line's newline. An empty text has none. */
export function linesOf(text: string): string[] {
  if (!text) return [];
  return text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
}

type Op = 'same' | 'add' | 'del';

/** The edit script turning `a` into `b`: one op per line, in order. */
export function editScript(a: readonly string[], b: readonly string[], maxEdits = MAX_EDITS): Op[] {
  // Common ends first: most commits touch a little of a file.
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const x = a.slice(head, a.length - tail), y = b.slice(head, b.length - tail);
  const middle = myers(x, y, maxEdits) ?? [...x.map((): Op => 'del'), ...y.map((): Op => 'add')];
  return [...Array<Op>(head).fill('same'), ...middle, ...Array<Op>(tail).fill('same')];
}

/** Myers' greedy diff, keeping each round's furthest reaches to walk back the path. Null past `maxEdits`. */
function myers(a: readonly string[], b: readonly string[], maxEdits: number): Op[] | null {
  const n = a.length, m = b.length, max = n + m;
  if (!n) return b.map((): Op => 'add');
  if (!m) return a.map((): Op => 'del');
  const off = max + 1, v = new Int32Array(2 * max + 3), trace: Int32Array[] = [];
  for (let d = 0; d <= Math.min(max, maxEdits); d++) {
    trace.push(v.slice(off - d - 1, off + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let xi = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
      let yi = xi - k;
      while (xi < n && yi < m && a[xi] === b[yi]) { xi++; yi++; }
      v[off + k] = xi;
      if (xi >= n && yi >= m) return walkBack(trace, n, m, d);
    }
  }
  return null;
}

function walkBack(trace: Int32Array[], n: number, m: number, last: number): Op[] {
  const ops: Op[] = [];
  let xi = n, yi = m;
  for (let d = last; d > 0; d--) {
    const before = trace[d], at = (k: number) => before[k + d + 1]; // trace[d] holds v from k = -d-1 to d+1, before round d
    const k = xi - yi;
    const down = k === -d || (k !== d && at(k - 1) < at(k + 1));
    const pk = down ? k + 1 : k - 1, px = at(pk), py = px - pk;
    while (xi > px + (down ? 0 : 1) && yi > py + (down ? 1 : 0)) { ops.push('same'); xi--; yi--; }
    ops.push(down ? 'add' : 'del');
    xi = px; yi = py;
  }
  while (xi > 0 && yi > 0) { ops.push('same'); xi--; yi--; }
  return ops.reverse();
}

/** The hunks of a change from `before` to `after`, each with up to `context` unchanged lines around its changes.
 *  Line numbers count from 1: `a` in the old text, `b` in the new. */
export function hunksOf(before: string, after: string, context = CONTEXT, maxEdits = MAX_EDITS): Hunk[] {
  const a = linesOf(before), b = linesOf(after), ops = editScript(a, b, maxEdits);
  const lines: DiffLine[] = [];
  let ai = 0, bi = 0;
  for (const op of ops) {
    if (op === 'same') { lines.push({ k: 'same', text: b[bi], a: ++ai, b: ++bi }); }
    else if (op === 'del') { lines.push({ k: 'del', text: a[ai], a: ++ai }); }
    else lines.push({ k: 'add', text: b[bi], b: ++bi });
  }
  // Keep each changed line and the context around it; a gap longer than twice the context splits hunks.
  const keep = new Uint8Array(lines.length);
  lines.forEach((l, i) => {
    if (l.k === 'same') return;
    for (let j = Math.max(0, i - context); j <= Math.min(lines.length - 1, i + context); j++) keep[j] = 1;
  });
  const hunks: Hunk[] = [];
  let open: Hunk | null = null;
  lines.forEach((l, i) => {
    if (!keep[i]) { open = null; return; }
    if (!open) { open = { lines: [] }; hunks.push(open); }
    open.lines.push(l);
  });
  return hunks;
}

/** How many lines a set of hunks adds and removes. */
export function countChanges(hunks: readonly Hunk[]): { adds: number; dels: number } {
  let adds = 0, dels = 0;
  for (const h of hunks) for (const l of h.lines) { if (l.k === 'add') adds++; else if (l.k === 'del') dels++; }
  return { adds, dels };
}
