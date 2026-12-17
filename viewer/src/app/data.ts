// The data: how to get and read the match records and every model's repository. The page is written out in
// data.html; this fills in the list of repositories, each with its clone command.
import './fonts';
import './app.css';
import './tournaments.css';
import './admin-nav';
import { modelName, publicPlayers, type Player } from './api';
import { $, h } from './dom';
import { modelPagePath, repoGitPath } from '../../../src/pages';

/** One row per player: its name (linking to its page) and the command that clones its repository. */
export function repoRows(players: readonly Player[], origin: string): HTMLTableRowElement[] {
  return [...players].sort((a, b) => modelName(a.model, players).localeCompare(modelName(b.model, players))).map((p) =>
    h('tr', {},
      h('td', {}, h('a', { href: modelPagePath(p.model) }, modelName(p.model, players))),
      h('td', {}, h('code', {}, `git clone ${origin}${repoGitPath(p.repo)}`))));
}

async function load(): Promise<void> {
  const rows = $('repo-rows');
  try {
    const players = await publicPlayers();
    rows.replaceChildren(...(players.length ? repoRows(players, location.origin) : [h('tr', {}, h('td', { colspan: '2' }, 'No models yet.'))]));
  } catch (e) {
    rows.replaceChildren(h('tr', {}, h('td', { colspan: '2' }, `Could not load the list: ${e instanceof Error ? e.message : String(e)}. It is at /api/players.`)));
  }
}

void load();
