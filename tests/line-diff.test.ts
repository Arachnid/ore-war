import { describe, expect, it } from 'vitest';
import { countChanges, editScript, hunksOf, linesOf } from '../src/server/line-diff';

/** Applies an edit script to `a`, taking added lines from `b`: it must give `b` back. */
function apply(a: string[], b: string[], ops: string[]): string[] {
  const out: string[] = [];
  let ai = 0, bi = 0;
  for (const op of ops) {
    if (op === 'same') { expect(a[ai]).toBe(b[bi]); out.push(a[ai]); ai++; bi++; } else if (op === 'del') ai++; else out.push(b[bi++]);
  }
  expect(ai).toBe(a.length);
  return out;
}

describe('a line diff', () => {
  it('splits text into lines, ignoring the last newline and CRs', () => {
    expect(linesOf('')).toEqual([]);
    expect(linesOf('a\nb\n')).toEqual(['a', 'b']);
    expect(linesOf('a\r\nb')).toEqual(['a', 'b']);
  });
  it('finds a shortest edit script that turns one text into the other', () => {
    const cases: [string, string][] = [['abcabba', 'cbabac'], ['', 'abc'], ['abc', ''], ['abc', 'abc'], ['abcd', 'axcyd'], ['xaaaay', 'aaaa']];
    for (const [x, y] of cases) {
      const a = [...x], b = [...y], ops = editScript(a, b);
      expect(apply(a, b, ops)).toEqual(b);
      const same = ops.filter((o) => o === 'same').length;
      expect(same, `${x} -> ${y}`).toBe(lcs(a, b));
    }
    // Random texts against a plain LCS.
    let seed = 7;
    const rand = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed; };
    for (let t = 0; t < 200; t++) {
      const a = Array.from({ length: rand() % 12 }, () => 'abc'[rand() % 3]), b = Array.from({ length: rand() % 12 }, () => 'abc'[rand() % 3]);
      const ops = editScript(a, b);
      expect(apply(a, b, ops)).toEqual(b);
      expect(ops.filter((o) => o === 'same').length).toBe(lcs(a, b));
    }
  });
  it('gives up looking past the most edits and shows the middle as replaced', () => {
    const a = ['k', 'a', 'b', 'c', 'k'], b = ['k', 'c', 'b', 'a', 'k'];
    const ops = editScript(a, b, 1);
    expect(ops).toEqual(['same', 'del', 'del', 'del', 'add', 'add', 'add', 'same']);
    expect(apply(a, b, ops)).toEqual(b);
  });
  it('groups changes into hunks with numbered context', () => {
    const before = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join('\n') + '\n';
    const after = before.replace('line 2\n', 'line two\n').replace('line 18\n', '').replace('line 20\n', 'line 20\nline 21\n');
    const hunks = hunksOf(before, after);
    expect(hunks).toHaveLength(2);
    expect(hunks[0].lines).toEqual([
      { k: 'same', text: 'line 1', a: 1, b: 1 }, { k: 'del', text: 'line 2', a: 2 }, { k: 'add', text: 'line two', b: 2 },
      { k: 'same', text: 'line 3', a: 3, b: 3 }, { k: 'same', text: 'line 4', a: 4, b: 4 }, { k: 'same', text: 'line 5', a: 5, b: 5 },
    ]);
    expect(hunks[1].lines.map((l) => `${l.k} ${l.text}`)).toEqual(['same line 15', 'same line 16', 'same line 17', 'del line 18', 'same line 19', 'same line 20', 'add line 21']);
    expect(hunks[1].lines.at(-1)).toEqual({ k: 'add', text: 'line 21', b: 20 });
    expect(countChanges(hunks)).toEqual({ adds: 2, dels: 2 });
    expect(hunksOf('same\n', 'same\n')).toEqual([]);
    expect(hunksOf('', 'new\n')).toEqual([{ lines: [{ k: 'add', text: 'new', b: 1 }] }]);
    // Close changes share a hunk.
    expect(hunksOf('a\nb\nc\nd\ne\nf\ng\nh\n', 'A\nb\nc\nd\ne\nf\ng\nH\n')).toHaveLength(1);
  });
});

function lcs(a: string[], b: string[]): number {
  const t = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) t[i][j] = a[i] === b[j] ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1]);
  return t[0][0];
}
