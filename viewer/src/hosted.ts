// What the page of a hosted match adds for its commentary: a "Highlights" link once the match has shots, and
// the wait, after a match followed live has ended, for the server to say what became of its commentary.
// The link opens this same page on the finished match with `?shots=` and `&notes=` (director-view.ts plays it).
import { cutPath, matchPath, type MatchInfo } from '../../src/server/api';

const STYLE = `
  #watch-cut { align-self: center; margin-left: 10px; padding: 3px 10px; background: #2a3038; border: 1px solid var(--accent); border-radius: 3px; color: var(--accent); text-decoration: none; white-space: nowrap; }
  #watch-cut:hover { background: #343c47; }
  body.record #watch-cut { display: none !important; }
`;

/** Put the link in the top bar. `notes`: the match has a notes file too, which the cut shows its notes from. */
export function offerCut(id: string, notes: boolean, voice = false): HTMLAnchorElement {
  const old = document.getElementById('watch-cut');
  if (old) return old as HTMLAnchorElement;
  const style = document.createElement('style');
  style.textContent = STYLE;
  document.head.append(style);
  const a = document.createElement('a');
  a.id = 'watch-cut';
  a.href = cutPath(encodeURIComponent(id), notes, voice);
  a.textContent = 'Highlights';
  a.title = 'Play the commentator\'s cut of this match: its shots, with captions';
  (document.getElementById('stop') ?? document.getElementById('live') ?? document.getElementById('brand')!).after(a);
  return a;
}

export async function matchInfo(id: string): Promise<MatchInfo | null> {
  try {
    const res = await fetch(matchPath(encodeURIComponent(id)), { cache: 'no-store' });
    return res.ok ? await res.json() as MatchInfo : null;
  } catch { return null; }
}

/** The match as the server has it once it is over there too (the runner's last word comes a little before the
 *  server has saved the files). Null if that does not come within `tries` askings. */
export async function settled(id: string, tries = 40, waitMs = 1500): Promise<MatchInfo | null> {
  for (let i = 0; i < tries; i++) {
    const info = await matchInfo(id);
    if (info && (info.status === 'done' || info.status === 'failed')) return info;
    await new Promise((ok) => setTimeout(ok, waitMs));
  }
  return null;
}

/** While a live match is not under way yet (its agents writing their programs), show its voxel overview behind the
 *  words in `box`: now if the server has it, or once it has (it is made as the match begins), asking every `everyMs`
 *  while the box shows. Never the map drawn flat. */
export function showOpening(box: HTMLElement, id: string, info: MatchInfo | null, everyMs = 15_000): void {
  const put = (url: string) => { box.style.backgroundImage = `url("${CSS.escape(url)}")`; box.classList.add('pictured'); };
  if (info?.overviewUrl) { put(info.overviewUrl); return; }
  const timer = setInterval(() => {
    if (box.hidden) { clearInterval(timer); return; }
    void matchInfo(id).then((now) => {
      if (!now?.overviewUrl || box.hidden) return;
      clearInterval(timer);
      put(now.overviewUrl);
    });
  }, everyMs);
}
