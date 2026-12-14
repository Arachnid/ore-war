// Colours for code on the pages: a small tokenizer for TypeScript and AssemblyScript, enough for the example robot and
// the rulebook's commands. It returns pieces of text with a kind, so the page builds spans rather than writing HTML.

export type Kind = 'plain' | 'comment' | 'string' | 'number' | 'keyword' | 'type' | 'call';
export interface Piece { text: string; kind: Kind }

const KEYWORDS = new Set(('import export from function return if else for while do break continue const let var new class extends '
  + 'implements interface enum switch case default true false null this typeof instanceof as declare type of in void').split(' '));
const TYPES = new Set('i8 i16 i32 i64 u8 u16 u32 u64 f32 f64 bool string number boolean usize isize Array StaticArray Map Set'.split(' '));

const TOKEN = /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|(\b0x[\da-fA-F_]+\b|\b\d[\d_]*(?:\.\d+)?\b)|([A-Za-z_$][\w$]*)/g;

/** `source` in pieces, in order, that join back to it exactly. */
export function highlight(source: string): Piece[] {
  const out: Piece[] = [];
  const push = (text: string, kind: Kind) => {
    if (!text) return;
    const last = out[out.length - 1];
    if (last && last.kind === kind) last.text += text; else out.push({ text, kind });
  };
  let at = 0;
  for (const m of source.matchAll(TOKEN)) {
    push(source.slice(at, m.index), 'plain');
    const [text, comment, str, num, word] = m;
    if (comment) push(text, 'comment');
    else if (str) push(text, 'string');
    else if (num) push(text, 'number');
    else if (word && KEYWORDS.has(word)) push(text, 'keyword');
    else if (word && (TYPES.has(word) || /^[A-Z][a-z]/.test(word))) push(text, 'type');
    else if (word && /^\s*\(/.test(source.slice(m.index + text.length))) push(text, 'call');
    else push(text, 'plain');
    at = m.index + text.length;
  }
  push(source.slice(at), 'plain');
  return out;
}

/** Fills `code` with the highlighted source: plain text nodes and spans classed `hl-<kind>`. */
export function paint(code: HTMLElement, source: string): void {
  code.replaceChildren(...nodesOf(highlight(source)));
}

/** Whether a file's name says it is code the tokenizer reads: TypeScript, AssemblyScript, JavaScript or JSON. */
export const highlightable = (path: string): boolean => /\.(ts|tsx|mts|cts|as|js|mjs|cjs|jsx|json)$/i.test(path);

/** `source` highlighted and cut into lines (without their newlines), so a comment or string over several lines keeps
 *  its colour on each. A file the tokenizer does not read is plain. */
export function highlightLines(source: string, path: string): Piece[][] {
  const lines: Piece[][] = [[]];
  for (const p of highlightable(path) ? highlight(source) : [{ text: source, kind: 'plain' as Kind }]) {
    p.text.split('\n').forEach((t, i) => {
      if (i) lines.push([]);
      if (t) lines[lines.length - 1].push({ text: t, kind: p.kind });
    });
  }
  return lines;
}

/** One line's pieces as nodes: plain text, and spans classed `hl-<kind>`. */
export function nodesOf(pieces: readonly Piece[]): Node[] {
  return pieces.map((p) => {
    if (p.kind === 'plain') return document.createTextNode(p.text);
    const s = document.createElement('span'); s.className = `hl-${p.kind}`; s.textContent = p.text; return s;
  });
}
