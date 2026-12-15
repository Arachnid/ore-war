// The broadcast graphics of a cut, over the map while it plays: a scoreboard (each base's hit points, ore, crystal
// and bots at the tick on screen), a lower third introducing a faction, a card with a faction's own words, and
// short labels pinned to units or cells, and, on a shot drawn as one faction saw the match, a badge saying whose eyes
// these are. The director says which are up (DirectorState: hud, card, quote, callouts, view); this draws them. Every word here that a model or a player wrote goes on the page as text.
import { RULES } from '../../src/config';
import { statItem, type Stat } from './icons';
import { cardModelLine, quoteByline, quoteSource, quoteText } from '../../src/commentary/cards';
import type { DirectorState, Outro } from '../../src/commentary/shots';
import { placesOf } from '../../src/replay/format';
import { matchClock } from '../../src/replay/bot-names';
import type { ReplayModel } from './model';
import type { Scene } from './scene';

const STYLE = `
  #cut-score { position: absolute; top: 14px; left: 50%; transform: translateX(-50%); z-index: 5; display: flex; gap: 10px; pointer-events: none; }
  #cut-score .side { min-width: 210px; background: rgba(14, 16, 19, 0.88); border: 1px solid var(--edge-hi); border-top: 4px solid var(--c); border-radius: 3px; padding: 6px 10px 7px; }
  #cut-score .name { font-weight: 700; font-size: 15px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 260px; }
  #cut-score .hp { position: relative; height: 8px; margin: 5px 0 4px; background: #2a3038; border-radius: 2px; overflow: hidden; }
  #cut-score .hp i { position: absolute; inset: 0 auto 0 0; background: var(--c); }
  #cut-score .stats { display: flex; flex-wrap: wrap; gap: 0 10px; max-width: 300px; font-size: 13px; color: var(--dim); font-variant-numeric: tabular-nums; white-space: nowrap; }
  #cut-score .stats .stat { display: inline-flex; align-items: center; gap: 3px; }
  #cut-score .stats svg { flex: none; }
  #cut-score .stats b { color: var(--fg, #e8eaed); font-weight: 600; }
  #cut-score .stats .fallen { color: #ef4444; font-weight: 600; }
  #cut-score .side.out { opacity: 0.55; }
  #cut-lower { position: absolute; left: 40px; bottom: 150px; z-index: 5; display: grid; gap: 2px; background: rgba(14, 16, 19, 0.9); border-left: 8px solid var(--c); padding: 10px 22px 12px 16px; pointer-events: none; max-width: 46%; }
  #cut-lower .name { font-size: 30px; font-weight: 800; letter-spacing: 0.01em; overflow-wrap: anywhere; }
  #cut-lower .model { font-size: 15px; color: var(--dim); overflow-wrap: anywhere; }
  #cut-quote { position: absolute; top: 18%; left: 50%; transform: translateX(-50%); z-index: 6; width: min(820px, 70%); background: rgba(14, 16, 19, 0.93); border: 1px solid var(--edge-hi); border-left: 8px solid var(--c); border-radius: 3px; padding: 18px 26px 16px; pointer-events: none; }
  #cut-quote blockquote { margin: 0; font-size: 24px; line-height: 1.4; font-style: italic; white-space: pre-wrap; overflow-wrap: anywhere; }
  #cut-quote.below-eyes { top: 190px; }
  #cut-quote .from { margin-top: 10px; font-size: 14px; color: var(--dim); overflow-wrap: anywhere; }
  #cut-quote .from b { color: var(--c); }
  #cut-callouts { position: absolute; inset: 0; z-index: 4; pointer-events: none; }
  #cut-callouts .call { position: absolute; transform: translate(-50%, calc(-100% - 26px)); background: rgba(14, 16, 19, 0.92); border: 1px solid #ffc107; color: #fff; border-radius: 3px; padding: 3px 9px; font-size: 14px; font-weight: 600; white-space: nowrap; }
  #cut-callouts .call::after { content: ''; position: absolute; left: 50%; top: 100%; width: 2px; height: 22px; margin-left: -1px; background: #ffc107; }
  #cut-eyes { position: absolute; top: 118px; left: 50%; transform: translateX(-50%); z-index: 5; display: grid; justify-items: center; gap: 1px; background: rgba(14, 16, 19, 0.9); border: 1px solid var(--edge-hi); border-top: 4px solid var(--c); border-radius: 3px; padding: 5px 14px 6px; pointer-events: none; max-width: 60%; }
  #cut-eyes.alone { top: 14px; }
  #cut-eyes .who { font-size: 16px; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 100%; }
  #cut-eyes .key { font-size: 12px; color: var(--dim); white-space: nowrap; }
  #cut-outro { position: absolute; inset: 0; z-index: 6; display: grid; place-content: center; justify-items: center; gap: 18px; padding: 90px 8% 120px; text-align: center; background: radial-gradient(ellipse at center, rgba(26, 20, 16, 0.78), rgba(26, 20, 16, 0.92)); pointer-events: none; animation: cut-outro-in 0.9s ease-out both; }
  @keyframes cut-outro-in { from { opacity: 0; } to { opacity: 1; } }
  #cut-outro .logo { height: 44px; width: auto; }
  #cut-outro h2 { margin: 0; font-size: 40px; line-height: 1.15; color: var(--c, #FAFAF8); overflow-wrap: anywhere; text-wrap: balance; }
  #cut-outro .when { margin-top: -10px; font-size: 15px; color: var(--dim); }
  #cut-outro .takes { display: grid; gap: 12px; width: min(820px, 100%); text-align: left; }
  #cut-outro .take { background: rgba(14, 16, 19, 0.85); border-left: 6px solid var(--c); border-radius: 3px; padding: 10px 18px 12px; }
  #cut-outro .take .who { font-size: 14px; font-weight: 700; color: var(--c); text-transform: uppercase; letter-spacing: 0.06em; }
  #cut-outro .take blockquote { margin: 4px 0 0; font-size: 20px; line-height: 1.35; font-style: italic; overflow-wrap: anywhere; text-wrap: pretty; }
  #cut-outro .site { font-size: 15px; letter-spacing: 0.08em; color: #D4651D; font-weight: 700; }
  #cut-score[hidden], #cut-lower[hidden], #cut-eyes[hidden], #cut-quote[hidden], #cut-outro[hidden], #cut-callouts .call[hidden] { display: none; }
  body.record #cut-score { top: 18px; }
  /* Upright and wide enough to lay cards over the map (an upright video; a phone has its own layout, frame.css): the
     cards take the width. */
  @media (orientation: portrait) and (min-width: 600px) {
    #cut-score { width: 94%; justify-content: center; }
    #cut-score .side { min-width: 0; flex: 1 1 0; }
    #cut-quote { width: 90%; top: 22%; }
    #cut-quote.below-eyes { top: 24%; }
    #cut-lower { left: 4%; max-width: 86%; bottom: 16%; }
    #cut-eyes { max-width: 90%; }
    #cut-eyes .who { white-space: normal; text-align: center; overflow-wrap: anywhere; text-wrap: balance; }
    #cut-eyes { width: max-content; }
  }
  /* An upright recording is watched at the width of a phone: about half its own size, so the type is larger. */
  @media (orientation: portrait) and (min-width: 600px) {
    body.record #cut-score { top: 28px; }
    body.record #cut-score .side { padding: 5px 10px 6px; }
    body.record #cut-score .name { font-size: 21px; max-width: none; }
    body.record #cut-score .hp { height: 10px; margin: 4px 0 4px; }
    body.record #cut-score .stats { font-size: 17px; max-width: none; gap: 0 12px; }
    body.record #cut-quote blockquote { font-size: 34px; }
    body.record #cut-quote .from { font-size: 20px; }
    body.record #cut-lower .name { font-size: 46px; }
    body.record #cut-lower .model { font-size: 22px; }
    body.record #cut-eyes { top: 140px; padding: 4px 14px 5px; }
    body.record #cut-eyes .who { font-size: 22px; }
    body.record #cut-eyes .key { font-size: 15px; white-space: normal; text-wrap: balance; text-align: center; }
    body.record #cut-callouts .call { font-size: 22px; padding: 4px 12px; }
    body.record #cut-outro { gap: 26px; padding: 160px 6% 260px; }
    body.record #cut-outro .logo { height: 70px; }
    body.record #cut-outro h2 { font-size: 56px; }
    body.record #cut-outro .when { font-size: 22px; }
    body.record #cut-outro .take .who { font-size: 20px; }
    body.record #cut-outro .take blockquote { font-size: 30px; }
    body.record #cut-outro .site { font-size: 24px; }
  }
`;

const hex = (n: number) => `#${n.toString(16).padStart(6, '0')}`;
const el = (tag: string, cls?: string, text?: string): HTMLElement => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};

export class CutGraphics {
  private score = el('div');
  private lower = el('div');
  private quote = el('div');
  private calls = el('div');
  private eyes = el('div');
  private eyesKey = '';
  private outro = el('div');
  private outroKey = '';
  private sides: { root: HTMLElement; bar: HTMLElement; stats: HTMLElement; key: string }[] = [];
  private lowerKey = '';
  private quoteKey = '';
  private callKey = '';
  private bannerKey = '';
  private maxHp: number;

  /** `unitAt`: where a unit is at a playback time, in cells (the director's own reckoning), or null if never. */
  constructor(private model: ReplayModel, private scene: Scene, private stage: HTMLElement, private unitAt: (id: number, time: number) => { x: number; y: number } | null) {
    const style = document.createElement('style');
    style.textContent = STYLE;
    document.head.append(style);
    this.maxHp = model.replay.header.rules?.base?.hp ?? RULES.base.hp;
    this.score.id = 'cut-score'; this.score.hidden = true;
    for (const f of model.factions) {
      const root = el('div', 'side'), bar = el('i'), hp = el('div', 'hp'), stats = el('div', 'stats');
      root.style.setProperty('--c', hex(f.colour));
      hp.append(bar);
      root.append(el('div', 'name', f.name), hp, stats);
      this.score.append(root);
      this.sides.push({ root, bar, stats, key: '' });
    }
    this.lower.id = 'cut-lower'; this.lower.hidden = true;
    this.quote.id = 'cut-quote'; this.quote.hidden = true;
    this.calls.id = 'cut-callouts';
    this.eyes.id = 'cut-eyes'; this.eyes.hidden = true;
    this.outro.id = 'cut-outro'; this.outro.hidden = true;
    stage.append(this.score, this.lower, this.quote, this.calls, this.eyes, this.outro);
  }

  /** Show what the director wants at this moment. `time`: the playback position, with fraction, for callouts on moving units. */
  show(s: DirectorState, time: number): void {
    this.scoreboard(s);
    this.lowerThird(s);
    this.quoteCard(s);
    this.callouts(s, time);
    this.whoseEyes(s);
    this.closing(s.outro);
    // A quote under the scoreboard and the badge saying whose eyes these are goes below the badge, never over it.
    this.quote.classList.toggle('below-eyes', !this.eyes.hidden && !this.eyes.classList.contains('alone'));
  }

  /** The closing card: the logo, the result, each side's takeaway in its own words, and where to see more. */
  private closing(o: Outro | null): void {
    const key = o ? JSON.stringify(o) : '';
    if (key === this.outroKey) return;
    this.outroKey = key;
    this.outro.hidden = !o;
    this.outro.replaceChildren();
    if (!o) return;
    const logo = document.createElement('img');
    logo.className = 'logo'; logo.src = '/brand/logo.svg'; logo.alt = 'Ore Wars';
    const end = this.model.replay.end, factions = this.model.factions, head = el('h2');
    if (end) {
      const places = placesOf(end), winners = factions.flatMap((f, i) => (places[i] === 0 ? [f] : []));
      if (winners.length === 1) { head.textContent = `${winners[0].name} wins`; head.style.setProperty('--c', hex(winners[0].colour)); }
      else head.textContent = 'A draw';
    } else head.textContent = 'Full time';
    const takes = el('div', 'takes');
    for (const t of o.takeaways) {
      const f = factions[t.faction];
      if (!f) continue;
      const take = el('div', 'take');
      take.style.setProperty('--c', hex(f.colour));
      take.append(el('div', 'who', `${f.name} takes away`), el('blockquote', undefined, `“${quoteText(t.text)}”`));
      takes.append(take);
    }
    this.outro.append(logo, head, ...(end ? [el('div', 'when', `after ${matchClock(end.tick)}`)] : []), ...(takes.children.length ? [takes] : []), el('div', 'site', 'orewars.ai'));
  }

  /** On a shot drawn as a faction saw it, say whose view it is and how to read it: the map is that faction's own. */
  private whoseEyes(s: DirectorState): void {
    const f = typeof s.view === 'number' && s.phase === 'shot' ? this.model.factions[s.view] : undefined, key = f ? `${s.view}|${s.hud}` : '';
    if (key === this.eyesKey) return;
    this.eyes.classList.toggle('alone', !s.hud); // under the scoreboard, or in its place when it is off
    this.eyesKey = key;
    this.eyes.hidden = !f;
    this.eyes.replaceChildren();
    if (!f) return;
    this.eyes.style.setProperty('--c', hex(f.colour));
    this.eyes.append(el('div', 'who', `As ${f.name} saw it`), el('div', 'key', 'dark: out of its sight · grey: where it last saw them'));
  }

  private scoreboard(s: DirectorState): void {
    this.score.hidden = !s.hud;
    if (!s.hud) return;
    const standing = this.model.standing(Math.max(0, Math.min(this.model.length - 1, s.tick)));
    standing.forEach((f, i) => {
      const side = this.sides[i], key = `${f.alive}|${f.baseHp}|${f.ore}|${f.crystal}|${f.bots}|${f.kills}|${f.destroyed}|${f.taken}`;
      if (!side || side.key === key) return;
      side.key = key;
      side.root.classList.toggle('out', !f.alive);
      side.bar.style.width = `${Math.max(0, Math.min(100, (f.baseHp / this.maxHp) * 100))}%`;
      side.stats.replaceChildren();
      // Icons and numbers: the base's health is the bar, so it is not said again; a fallen base says so.
      if (!f.alive) side.stats.append(el('span', 'fallen', 'base destroyed'));
      const items: [Stat, string, number][] = [['ore', 'ore', f.ore], ['crystal', 'crystal', f.crystal], ['bots', 'bots', f.bots], ['kills', 'kills', f.kills], ['destroyed', 'ore value destroyed', f.destroyed]];
      if (f.taken) items.push(['taken', 'bots taken over', f.taken]); // only once there are some: most matches have none
      for (const [icon, label, value] of items) side.stats.append(statItem(icon, label, value));
    });
  }

  private lowerThird(s: DirectorState): void {
    const f = s.card ? this.model.factions[s.card.faction] : undefined, key = f ? `${s.card!.faction}` : '';
    if (key === this.lowerKey) return;
    this.lowerKey = key;
    this.lower.hidden = !f;
    this.lower.replaceChildren();
    if (!f) return;
    this.lower.style.setProperty('--c', hex(f.colour));
    this.lower.append(el('div', 'name', f.name), el('div', 'model', cardModelLine(f.name, f.model)));
  }

  private quoteCard(s: DirectorState): void {
    const q = s.quote, f = q ? this.model.factions[q.faction] : undefined, key = q && f ? JSON.stringify(q) : '';
    if (key === this.quoteKey) return;
    this.quoteKey = key;
    this.quote.hidden = !key;
    this.quote.replaceChildren();
    if (!q || !f) return;
    this.quote.style.setProperty('--c', hex(f.colour));
    const from = el('div', 'from');
    // Spectator words: the model's short name, and where the words are from in match time.
    const first = this.model.replay.wakes.find((w) => w.faction === q.faction)?.tick, source = quoteSource(q.source, first);
    const [who, ...rest] = quoteByline(f.name, f.model, source);
    from.append(el('b', undefined, who), document.createTextNode(rest.map((r) => ` · ${r}`).join('')));
    this.quote.append(el('blockquote', undefined, `“${quoteText(q.text)}”`), from);
  }

  private callouts(s: DirectorState, time: number): void {
    const key = JSON.stringify(s.callouts);
    if (key !== this.callKey) {
      this.callKey = key;
      this.calls.replaceChildren(...s.callouts.map((c) => el('div', 'call', c.text)));
    }
    // A unit with a banner on show loses its ground tag meanwhile (scene.ts), so it is not named twice. The banners
    // are hidden in the timeline view (frame.css), and then the tags are back.
    const banners = s.callouts.length && this.calls.offsetParent !== null ? s.callouts.flatMap((c) => (c.unit !== undefined ? [c.unit] : [])) : [];
    if (banners.join() !== this.bannerKey) { this.bannerKey = banners.join(); this.scene.bannered = new Set(banners); }
    if (!s.callouts.length) return;
    const origin = this.stage.getBoundingClientRect();
    s.callouts.forEach((c, i) => {
      const label = this.calls.children[i] as HTMLElement | undefined;
      if (!label) return;
      const at = c.unit !== undefined ? this.unitAt(c.unit, time) : c.cell ?? null;
      label.hidden = !at;
      if (!at) return;
      const p = this.scene.screenOf(at.x, at.y);
      label.style.left = `${p.x - origin.left}px`;
      label.style.top = `${p.y - origin.top}px`;
    });
  }

  destroy(): void { for (const e of [this.score, this.lower, this.quote, this.calls, this.eyes, this.outro]) e.remove(); this.scene.bannered = new Set(); }
}
