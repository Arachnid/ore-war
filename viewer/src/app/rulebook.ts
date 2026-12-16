// The rulebook's light Markdown (headings, lists, code), read into blocks for the /rules page, and the example bot's
// program cut into parts for How it works.

export type Block = { kind: 'h2' | 'p'; text: string } | { kind: 'ul'; items: string[] } | { kind: 'pre'; text: string };

/** Reads the rulebook's Markdown: `# ` headings, `- ` lists, fenced code, runs of API lines (`name(...): type`),
 *  unfenced programs (from an `export ` line to the `}` that closes it at the margin) and runs of indented lines
 *  (the look syntax and its colour letters). */
export function blocks(md: string): Block[] {
  const out: Block[] = [];
  const lines = md.split('\n');
  const api = /^[a-zA-Z_]\w*\(.*\)\s*:\s*\w/;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    if (line.startsWith('```')) {
      const code: string[] = [];
      for (i++; i < lines.length && !lines[i].startsWith('```'); i++) code.push(lines[i]);
      out.push({ kind: 'pre', text: code.join('\n') });
    } else if (/^export (?:function|const|let|class) /.test(line)) {
      const code = [line];
      while (!/^}/.test(code[code.length - 1]) && i + 1 < lines.length) code.push(lines[++i]);
      out.push({ kind: 'pre', text: code.join('\n') });
    } else if (/^ {2}\S/.test(line)) {
      const code = [line];
      while (i + 1 < lines.length && /^ {2}\S/.test(lines[i + 1])) code.push(lines[++i]);
      out.push({ kind: 'pre', text: code.map((l) => l.slice(2)).join('\n') });
    } else if (line.startsWith('# ')) out.push({ kind: 'h2', text: line.slice(2) });
    else if (line.startsWith('- ')) {
      const last = out[out.length - 1];
      if (last?.kind === 'ul') last.items.push(line.slice(2)); else out.push({ kind: 'ul', items: [line.slice(2)] });
    } else if (api.test(line)) {
      const last = out[out.length - 1];
      if (last?.kind === 'pre' && api.test(last.text.split('\n').pop() ?? '')) last.text += `\n${line}`; else out.push({ kind: 'pre', text: line });
    } else out.push({ kind: 'p', text: line });
  }
  return out;
}

/** A heading's anchor: its words, lower case, joined by hyphens ("Sight and contact" is #sight-and-contact). */
export function slug(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'section';
}

/** The names the example's radio signing defines: a reader wants the mining first, not the cryptography. */
const RADIO = new Set(['KEY', 'WINDOW', 'CH', 'tag', 'sign', 'verify']);

export interface ExampleParts { head: string; main: string; radio: string; helpers: string }

/** The example program cut at its top-level declarations, each with the comment above it: `head` the comment that
 *  opens the file, `radio` the signing helpers, `main` the program proper (from the state after the last plain
 *  helper function to the end), `helpers` the rest. Together they are the whole file. A program that cannot be cut
 *  this way is all `main`. */
export function exampleParts(source: string): ExampleParts {
  const items: string[][] = [];
  let cur: string[] = [], prevBlank = false;
  const isCode = (l: string) => l.trim() !== '' && !l.startsWith('//');
  for (const line of source.split('\n')) {
    const top = line !== '' && !/^[\s}\])]/.test(line);
    if (top && cur.length && (cur.some(isCode) || prevBlank)) { items.push(cur); cur = []; }
    cur.push(line);
    prevBlank = line.trim() === '';
  }
  if (cur.length) items.push(cur);
  const names = (it: string[]) => it.map((l) => /^(?:export\s+)?(?:const|let|function|class)\s+(\w+)/.exec(l)?.[1]).filter((n): n is string => !!n);
  const text = (its: string[][]) => its.map((it) => it.join('\n')).join('\n').trim();
  const head = items[0] && !items[0].some(isCode) ? 1 : 0;
  // The program proper starts after the last helper: a function that is not exported.
  let start = items.length;
  for (let i = items.length - 1; i >= head; i--) { if (items[i].some((l) => /^function\s/.test(l))) break; start = i; }
  const main = items.slice(start), rest = items.slice(head, start);
  if (!main.some((it) => it.some((l) => l.startsWith('export ')))) return { head: '', main: source.trim(), radio: '', helpers: '' };
  return {
    head: text(items.slice(0, head)), main: text(main),
    radio: text(rest.filter((it) => names(it).some((n) => RADIO.has(n)))),
    helpers: text(rest.filter((it) => !names(it).some((n) => RADIO.has(n)))),
  };
}
