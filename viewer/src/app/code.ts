// One side's code at a commit of its match branch, read-only, at /code?match=&side=&commit=&path=: a folder lists
// its files and folders, a file is shown as text with line numbers. Everything here was written by a model: it goes
// on the page as text, never as HTML.
import './fonts';
import './app.css';
import './code.css';
import { agentsPath, codePagePath, codePath, type AgentsPage, type CodeTree } from '../../../src/server/api';
import { ApiError, ROUTES, getMatch, type MatchInfo } from './api';
import { $, h } from './dom';
import { loadModelNames, modelLabel } from './names';

const COMMIT = /^[0-9a-f]{40}$/;

export interface CodeAddress { match: string; side: number; commit: string; path: string }

/** What the address asks for, or null when it does not name a match, a side and a whole commit. */
export function addressOf(query: URLSearchParams): CodeAddress | null {
  const match = query.get('match') ?? '', side = Number(query.get('side')), commit = query.get('commit') ?? '', path = (query.get('path') ?? '').replace(/^\/+|\/+$/g, '');
  if (!/^[a-z0-9]{16}$/.test(match) || !Number.isInteger(side) || side < 0 || !COMMIT.test(commit)) return null;
  return { match, side, commit, path };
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

function showFile(text: string): void {
  const lines = text.replace(/\n$/, '').split('\n');
  const file = $('file');
  file.replaceChildren(...lines.map((l) => h('span', { class: 'line' }, l, '\n')));
  file.hidden = false;
}

async function load(): Promise<void> {
  const state = $('state'), a = addressOf(new URLSearchParams(location.search));
  const back = h('a', { class: 'button', href: ROUTES.gallery }, 'See all matches');
  if (!a) { state.replaceChildren(h('p', {}, 'No code named.'), back); return; }
  try {
    const [m] = await Promise.all([getMatch(a.match), loadModelNames()]);
    const res = await fetch(`${codePath(a.match, a.side)}?commit=${a.commit}${a.path ? `&path=${encodeURIComponent(a.path)}` : ''}`);
    if (!res.ok) {
      const why = ((await res.json().catch(() => ({}))) as { error?: string }).error ?? `the server answered ${res.status}`;
      state.className = 'state bad';
      state.replaceChildren(h('p', { role: 'alert' }, `This code cannot be shown: ${why}.`), h('a', { class: 'button', href: ROUTES.watch(a.match) }, 'Back to the match'));
      return;
    }
    const isFile = !(res.headers.get('content-type') ?? '').includes('json');
    show(a, m, isFile);
    if (isFile) showFile(await res.text()); else showTree(a, (await res.json()) as CodeTree);
    // The commit's message, when the server can say.
    void fetch(agentsPath(a.match)).then((r) => (r.ok ? (r.json() as Promise<AgentsPage>) : null)).then((p) => {
      const c = p?.agents.find((x) => x.faction === a.side)?.commits.find((x) => x.hash === a.commit);
      if (c?.message) $('commit').append(' · ', h('span', { class: 'msg' }, c.message.split('\n')[0]));
    }).catch(() => {});
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) { state.replaceChildren(h('p', {}, 'No such match.'), back); return; }
    state.className = 'state bad';
    state.replaceChildren(h('p', { role: 'alert' }, `Could not load the code. ${e instanceof Error ? e.message : ''}`));
  }
}

function show(a: CodeAddress, m: MatchInfo, isFile: boolean): void {
  const f = m.factions[a.side], who = f?.model && f.model !== 'scripted' ? modelLabel(f.model) : f?.name ?? `Side ${a.side}`;
  document.title = `Ore Wars: ${who}'s code${a.path ? `: ${a.path}` : ''}`;
  $('kicker').replaceChildren(`Code · ${f?.name ?? 'a side'} · `, h('a', { href: ROUTES.watch(a.match) }, 'Back to the match'));
  $('title').textContent = `${who}'s code`;
  $('commit').replaceChildren('At commit ', h('code', {}, a.commit.slice(0, 12)));
  $('crumbs').replaceChildren(...crumbs(a, isFile));
  $('state').hidden = true;
  $('code').hidden = false;
}

if (typeof document !== 'undefined' && document.getElementById('code')) void load();
