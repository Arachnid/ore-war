// The rulebook's light Markdown (headings, lists, code), read into blocks for the /rules page.

export type Block = { kind: 'h2' | 'p'; text: string } | { kind: 'ul'; items: string[] } | { kind: 'pre'; text: string };

/** Reads the rulebook's Markdown: `# ` headings, `- ` lists, fenced code, and runs of API lines (`name(...): type`). */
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
