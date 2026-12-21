// One challenge: a match between two teams, each a person and the agent they bring, started from this page's link
// (the centaur arena: docs/decisions-centaur.md). The page says how the challenge stands and what each team runs;
// it takes no part in the game, and shows nothing of the match until it is over.
import './fonts';
import './app.css';
import './admin-nav';
import { CHALLENGE_CODE, challengeApiPath, type ChallengeInfo } from '../../../src/server/api';
import { ROUTES } from './api';
import { $, h } from './dom';

const REFRESH_MS = 5000;
const timeText = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** The code in this page's address (`/c/<code>`), or null. */
export const codeOf = (path: string): string | null => { const code = path.replace(/\/$/, '').split('/').pop() ?? ''; return CHALLENGE_CODE.test(code) ? code : null; };

/** How long until `at`, in words: "in 3 h 12 min". */
export function until(at: number, now: number): string {
  const min = Math.max(0, Math.round((at - now) / 60_000));
  return min >= 60 ? `in ${Math.floor(min / 60)} h ${min % 60} min` : `in ${min} min`;
}

/** The challenge in a headline and a line, for whoever opens the link. */
export function wording(c: ChallengeInfo, now: number): { headline: string; standing: string } {
  const [a, b] = c.teams, names = b ? `${a.name} v ${b.name}` : `${a.name} is looking for a match`;
  switch (c.status) {
    case 'open': return { headline: names, standing: `This challenge is open to the first team that accepts it. It lapses ${until(c.expires, now)} (${timeText.format(c.expires)}).` };
    case 'accepted': {
      const missing = c.teams.filter((t) => !t.waiting).map((t) => t.name);
      return { headline: names, standing: missing.length ? `The match begins when both teams are waiting. Still to run \`orewar wait\`: ${missing.join(' and ')}. The challenge lapses ${until(c.expires, now)}.` : 'Both teams are waiting: the match is starting.' };
    }
    case 'playing': return { headline: names, standing: 'The match is being played. It is hidden until it ends, so that neither team can watch the other; its result and replay will be here then.' };
    case 'done': return { headline: names, standing: 'The match is over.' };
    case 'expired': return { headline: names, standing: 'This challenge lapsed before a match began. Either team can make a new one.' };
    default: return { headline: names, standing: `The match could not be played${c.error ? `: ${c.error}` : ''}.` };
  }
}

/** What a team types, step by step, for a challenge at this stage. */
export function steps(c: ChallengeInfo, site: string): { title: string; command: string; note: string }[] {
  const at = site === 'https://orewars.ai' ? '' : ` --site ${site}`;
  return [
    { title: 'Get the kit', command: 'npm install -g orewar', note: 'Node 22 or later. How to start, with the brief for your agent: orewars.ai/kit.' },
    ...(c.status === 'open' ? [
      { title: 'Sign your team in', command: `orewar login${at}`, note: 'With GitHub: it prints a code to enter at github.com/login/device. Your team plays under its handle (your GitHub login, unless you choose another with `--handle`).' },
    ] : []),
    { title: 'Get your team\'s repository', command: 'orewar repo', note: 'Run your agent in it. Its bots and notes stay there from match to match, and only what is committed can play.' },
    { title: 'Write your bots', command: 'orewar rules   ·   orewar examples   ·   orewar simulate_match', note: 'Your agent reads the rules, writes its programs and practises on your machine, as often as it likes.' },
    ...(c.status === 'open' ? [
      { title: 'Accept the challenge', command: `orewar accept ${c.code}`, note: `The first team to accept plays ${c.teams[0].name}.` },
    ] : []),
    { title: 'Play', command: 'orewar wait', note: 'It holds until both teams are waiting, then prints your first report. Act with `orewar <command>`, and run `orewar wait` again to end each turn.' },
  ];
}

function show(c: ChallengeInfo): void {
  const now = Date.now(), w = wording(c, now);
  document.title = `Ore Wars: ${w.headline}`;
  $('kicker').textContent = ['Challenge', c.code, timeText.format(c.created)].join(' · ');
  $('headline').textContent = w.headline;
  $('standing').textContent = w.standing;
  const before = c.status === 'open' || c.status === 'accepted';
  $('teams').replaceChildren(...c.teams.map((t) => h('li', {}, h('b', {}, t.name), before ? h('span', { class: t.waiting ? 'ok' : 'note' }, t.waiting ? ' waiting' : ' not waiting yet') : null)));
  const watch = $('watch');
  watch.hidden = !(c.matchUrl && (c.status === 'done' || c.status === 'playing'));
  if (c.matchUrl) { const link = $<HTMLAnchorElement>('watch-link'); link.href = ROUTES.report(c.matchId!); link.textContent = c.status === 'done' ? 'See the result and replay' : 'The match\'s page'; }
  $('how').hidden = !before;
  $('steps').replaceChildren(...steps(c, location.origin).map((s) => h('li', {}, h('b', {}, s.title), h('code', {}, s.command), h('span', { class: 'note' }, s.note))));
  $('state').hidden = true;
  $('challenge').hidden = false;
}

async function load(): Promise<void> {
  const state = $('state'), code = codeOf(location.pathname);
  const back = h('a', { class: 'button', href: ROUTES.home }, 'See the standings');
  if (!code) { state.replaceChildren(h('p', {}, 'No challenge named.'), back); return; }
  let timer: number | undefined;
  const refresh = async (): Promise<void> => {
    let res: Response;
    try { res = await fetch(challengeApiPath(code), { headers: { accept: 'application/json' } }); } catch { timer = window.setTimeout(() => void refresh(), REFRESH_MS * 2); return; }
    if (res.status === 404) { state.hidden = false; $('challenge').hidden = true; state.replaceChildren(h('p', {}, 'No such challenge.'), back); return; }
    if (!res.ok) { timer = window.setTimeout(() => void refresh(), REFRESH_MS * 2); return; }
    const c = await res.json() as ChallengeInfo;
    show(c);
    // It keeps itself up to date while anything can still change.
    if (c.status === 'open' || c.status === 'accepted' || c.status === 'playing') timer = window.setTimeout(() => void refresh(), REFRESH_MS);
  };
  window.addEventListener('pagehide', () => window.clearTimeout(timer));
  await refresh();
}

if (typeof document !== 'undefined' && document.getElementById('challenge')) void load();
