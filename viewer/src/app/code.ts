// One side's code at a commit of its match branch, read-only, at /code?match=&side=&commit=&path=: a folder lists
// its files and folders, a file is shown highlighted with line numbers. With &diff=1 it shows what the commit changed
// instead, linking on to the code at that commit. Everything here was written by a model: it goes on the page as
// text, never as HTML.
import './fonts';
import './app.css';
import './code.css';
import { agentsPath, codePagePath, codePath, diffPagePath, diffPath, type AgentsPage, type CodeDiff, type CodeTree, type FileDiff } from '../../../src/server/api';
import { ApiError, ROUTES, getMatch, type MatchInfo } from './api';
import { $, h } from './dom';
import { highlightLines, nodesOf } from './highlight';
import { loadModelNames, modelLabel } from './names';

const COMMIT = /^[0-9a-f]{40}$/;

export interface CodeAddress { match: string; side: number; commit: string; path: string; diff: boolean }

/** What the address asks for, or null when it does not name a match, a side and a whole commit. */
export function addressOf(query: URLSearchParams): CodeAddress | null {
  const match = query.get('match') ?? '', side = Number(query.get('side')), commit = query.get('commit') ?? '', path = (query.get('path') ?? '').replace(/^\/+|\/+$/g, '');
  if (!/^[a-z0-9]{16}$/.test(match) || !Number.isInteger(side) || side < 0 || !COMMIT.test(commit)) return null;
  return { match, side, commit, path, diff: query.get('diff') === '1' };
}

/** The folders above a path, each a link: the top of the repository first. */
function crumbs(a: CodeAddress, isFile: boolean): HTMLElement[] {
  const parts = a.path ? a.path.split('/') : [];
  const out: HTMLElement[] = [h('a', { href: codePagePath(a.match, a.side, a.commit) }, 'repository')];
  parts.forEach((p, i) => {
    const here = parts.slice(0, i + 1).join('/'), last = i === parts.length - 1;
    out.push(h('span', { 'aria-hidden': 'true' }, ' / '));
    out.push(last ? h('b', { 'aria-current': isFile ? 'page' : 'location' }, p) : h('a', { href: codePagePath(a.match, a.side, a.commit, here) }, p));
  });
  return out;
}

function showTree(a: CodeAddress, tree: CodeTree): void {
  $('tree').replaceChildren(...tree.entries.map((e) => h('li', { class: e.type }, h('a', { href: codePagePath(a.match, a.side, a.commit, e.path) }, e.type === 'folder' ? `${e.name}/` : e.name))));
  if (!tree.entries.length) $('tree').append(h('li', { class: 'note' }, 'Empty.'));
  $('tree').hidden = false;
}

function showFile(text: string, path: string): void {
  const lines = highlightLines(text.replace(/\n$/, ''), path);
  const file = $('file');
  file.replaceChildren(...lines.map((l) => h('span', { class: 'line' }, ...nodesOf(l), '\n')));
  file.hidden = false;
}

const CHANGE = { added: 'Added', removed: 'Removed', changed: 'Changed' } as const;

/** One changed file: its path (to the file as the commit left it, or as it was before, if removed) and its hunks. */
function fileDiff(a: CodeAddress, parent: string, f: FileDiff): HTMLElement {
  const href = f.change === 'removed' ? codePagePath(a.match, a.side, parent, f.path) : codePagePath(a.match, a.side, a.commit, f.path);
  const head = h('h2', {}, h('span', { class: `change ${f.change}` }, CHANGE[f.change]), ' ', h('a', { href }, f.path), ' ',
    f.note ? null : h('span', { class: 'counts' }, h('span', { class: 'adds' }, `+${f.adds}`), ' ', h('span', { class: 'dels' }, `−${f.dels}`)));
  if (f.note) return h('section', { class: 'difffile' }, head, h('p', { class: 'note' }, `Not shown: ${f.note}.`));
  const body = h('pre', { class: 'file diff' });
  f.hunks.forEach((hunk, i) => {
    if (i) body.append(h('span', { class: 'gap', 'aria-label': 'Unchanged lines left out' }, '⋯\n'));
    // Each side's lines are coloured as they read there: the old text's for removed lines, the new text's for the rest.
    const old = hunk.lines.filter((l) => l.k !== 'add'), now = hunk.lines.filter((l) => l.k !== 'del');
    const oldLines = highlightLines(old.map((l) => l.text).join('\n'), f.path), newLines = highlightLines(now.map((l) => l.text).join('\n'), f.path);
    let oi = 0, ni = 0;
    const lines = hunk.lines.map((l) => {
      if (l.k === 'del') return oldLines[oi++];
      if (l.k === 'same') oi++;
      return newLines[ni++];
    });
    hunk.lines.forEach((l, j) => body.append(h('span', { class: `line ${l.k}` },
      h('span', { class: 'no' }, l.a === undefined ? '' : String(l.a)), h('span', { class: 'no' }, l.b === undefined ? '' : String(l.b)),
      h('span', { class: 'sign', 'aria-hidden': 'true' }, l.k === 'add' ? '+' : l.k === 'del' ? '−' : ' '),
      ...nodesOf(lines[j] ?? []), '\n')));
  });
  return h('section', { class: 'difffile' }, head, f.hunks.length ? body : h('p', { class: 'note' }, 'An empty file.'));
}

function showDiff(a: CodeAddress, d: CodeDiff): void {
  const adds = d.files.reduce((n, f) => n + f.adds, 0), dels = d.files.reduce((n, f) => n + f.dels, 0);
  const files = d.files.length + d.more;
  $('diff').replaceChildren(
    h('p', { class: 'note' }, files ? `${files} ${files === 1 ? 'file' : 'files'} changed, ${adds} ${adds === 1 ? 'line' : 'lines'} added, ${dels} removed.` : 'This commit changed no files.'),
    ...d.files.map((f) => fileDiff(a, d.parent, f)),
  );
  if (d.more) $('diff').append(h('p', { class: 'note' }, `${d.more} more ${d.more === 1 ? 'file' : 'files'} changed, not shown here.`));
  $('diff').hidden = false;
}

async function load(): Promise<void> {
  const state = $('state'), a = addressOf(new URLSearchParams(location.search));
  const back = h('a', { class: 'button', href: ROUTES.gallery }, 'See all matches');
  if (!a) { state.replaceChildren(h('p', {}, 'No code named.'), back); return; }
  try {
    const [m] = await Promise.all([getMatch(a.match), loadModelNames()]);
    const res = await fetch(a.diff ? `${diffPath(a.match, a.side)}?commit=${a.commit}`
      : `${codePath(a.match, a.side)}?commit=${a.commit}${a.path ? `&path=${encodeURIComponent(a.path)}` : ''}`);
    if (!res.ok) {
      const why = ((await res.json().catch(() => ({}))) as { error?: string }).error ?? `the server answered ${res.status}`;
      state.className = 'state bad';
      state.replaceChildren(h('p', { role: 'alert' }, `${a.diff ? 'This commit' : 'This code'} cannot be shown: ${why}.`));
      if (a.diff) state.append(h('a', { class: 'button', href: codePagePath(a.match, a.side, a.commit) }, 'Browse the code'), ' ');
      state.append(h('a', { class: 'button', href: ROUTES.watch(a.match) }, 'Back to the match'));
      return;
    }
    const isFile = !a.diff && !(res.headers.get('content-type') ?? '').includes('json');
    show(a, m, isFile);
    if (a.diff) showDiff(a, (await res.json()) as CodeDiff);
    else if (isFile) showFile(await res.text(), a.path); else showTree(a, (await res.json()) as CodeTree);
    // The commit's message, when the server can say, and for code at a commit made in the match, what it changed.
    void fetch(agentsPath(a.match)).then((r) => (r.ok ? (r.json() as Promise<AgentsPage>) : null)).then((p) => {
      const c = p?.agents.find((x) => x.faction === a.side)?.commits.find((x) => x.hash === a.commit);
      if (c?.message) $('msg').append(' · ', h('span', { class: 'msg' }, c.message.split('\n')[0]));
      if (c && !a.diff) $('commit').append(' · ', h('a', { class: 'what', href: diffPagePath(a.match, a.side, a.commit) }, 'What this commit changed'));
    }).catch(() => {});
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) { state.replaceChildren(h('p', {}, 'No such match.'), back); return; }
    state.className = 'state bad';
    state.replaceChildren(h('p', { role: 'alert' }, `Could not load the code. ${e instanceof Error ? e.message : ''}`));
  }
}

function show(a: CodeAddress, m: MatchInfo, isFile: boolean): void {
  const f = m.factions[a.side], who = f?.model && f.model !== 'scripted' ? modelLabel(f.model) : f?.name ?? `Side ${a.side}`;
  document.title = a.diff ? `Ore Wars: ${who}'s commit ${a.commit.slice(0, 7)}` : `Ore Wars: ${who}'s code${a.path ? `: ${a.path}` : ''}`;
  $('kicker').replaceChildren(`Code · ${f?.name ?? 'a side'} · `, h('a', { href: ROUTES.watch(a.match) }, 'Back to the match'));
  $('title').textContent = a.diff ? `${who}'s commit` : `${who}'s code`;
  $('commit').replaceChildren(a.diff ? 'Commit ' : 'At commit ', h('code', {}, a.commit.slice(0, 12)), h('span', { id: 'msg' }));
  if (a.diff) $('commit').append(' · ', h('a', { class: 'what', href: codePagePath(a.match, a.side, a.commit) }, 'Browse the code at this commit'));
  $('crumbs').hidden = a.diff;
  if (!a.diff) $('crumbs').replaceChildren(...crumbs(a, isFile));
  $('state').hidden = true;
  $('code').hidden = false;
}

if (typeof document !== 'undefined' && document.getElementById('code')) void load();
