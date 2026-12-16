// Direct messages as speech bubbles over the map: each message one faction's agent sends another rises from the
// sender's base for a few seconds of play, so a truce offer, a threat or a bluff is seen as it is made (the match
// review, P3: nothing enforces them, but even ignored offers are entertaining). Every word in a bubble is the
// agent's own and goes on the page as text.
import type { Controller } from './controller';
import { TICKS_PER_SECOND } from './controller';
import type { AgentFeed, Dm } from './feed';
import type { ReplayModel } from './model';
import type { Scene } from './scene';

/** The most of a message a bubble shows; the agent panel has the rest. */
export const BUBBLE_CHARS = 160;
/** How long a bubble stays up, in ticks of play: longer for a longer message, within these bounds. */
export const BUBBLE_MIN = 5 * TICKS_PER_SECOND;
export const BUBBLE_MAX = 12 * TICKS_PER_SECOND;
/** Ticks at each end over which a bubble fades in and out. */
const FADE = 6;
/** How long a concession's parting words stay up: past the end of the match they end, so to its last frame. */
export const PARTING_TICKS = 5;
/** Bubbles shown at once from one base; the newest win. */
const PER_BASE = 2;

export function bubbleTicks(text: string): number {
  return Math.round(Math.max(BUBBLE_MIN, Math.min(BUBBLE_MAX, BUBBLE_MIN + (Math.min(text.length, BUBBLE_CHARS) / 20) * TICKS_PER_SECOND)));
}

export function clipText(text: string, n = BUBBLE_CHARS): string {
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length <= n ? one : one.slice(0, n - 1).trimEnd() + '…';
}

export interface Bubble { dm: Dm; /** 0 to 1 */ opacity: number; /** 0 for the newest from its base, 1 for the one before */ slot: number }

/** The bubbles up at a tick: messages sent at or before it that have not run their time, at most PER_BASE per
 *  sender, newest in slot 0. `dms` in tick order (as AgentFeed keeps them). */
export function bubblesAt(dms: readonly Dm[], tick: number): Bubble[] {
  const out: Bubble[] = [], per = new Map<number, number>();
  for (let i = dms.length - 1; i >= 0; i--) {
    const dm = dms[i];
    if (dm.tick > tick) continue;
    const age = tick - dm.tick;
    // A concession's parting words stay up, at full strength, to the end of the match, which is a tick away.
    if (dm.parting) {
      if (age > PARTING_TICKS) continue;
      if (out.some((b) => b.dm.from === dm.from && b.dm.parting)) continue; // one bubble, whoever it went to
      const slot = per.get(dm.from) ?? 0;
      per.set(dm.from, slot + 1);
      out.push({ dm, slot, opacity: 1 });
      continue;
    }
    if (age >= BUBBLE_MAX) break; // nothing older can be up
    const life = bubbleTicks(dm.text);
    if (age >= life) continue;
    const slot = per.get(dm.from) ?? 0;
    if (slot >= PER_BASE) continue;
    per.set(dm.from, slot + 1);
    out.push({ dm, slot, opacity: Math.max(0, Math.min(1, (age + 1) / FADE, (life - age) / FADE)) });
  }
  return out;
}

const hex = (n: number) => `#${n.toString(16).padStart(6, '0')}`;

const STYLE = `
  #bubbles { position: absolute; inset: 0; z-index: 1; pointer-events: none; overflow: hidden; }
  #bubbles .bubble { position: absolute; transform: translate(-50%, calc(-100% - 34px)); max-width: 280px; width: max-content;
    background: rgba(250, 250, 247, 0.96); color: #14171b; border: 2px solid var(--c); border-radius: 10px; padding: 5px 10px 6px;
    font-size: 13px; line-height: 1.3; overflow-wrap: anywhere; box-shadow: 0 2px 8px rgba(0, 0, 0, 0.45); }
  #bubbles .bubble::after { content: ''; position: absolute; left: 50%; top: 100%; margin-left: -7px; border: 7px solid transparent; border-top-color: var(--c); }
  #bubbles .bubble.older { font-size: 12px; }
  #bubbles .bubble.parting { font-size: 15px; max-width: 340px; }
  #bubbles .bubble .to { display: block; font-size: 10.5px; font-weight: 700; letter-spacing: 0.03em; text-transform: uppercase; color: #4b5563; }
  #bubbles .bubble .to b { color: var(--c2); }
  body.layout-small #bubbles, body.record #bubbles { display: none; }
`;

/** Draws the bubbles over the map each frame, at the sender's base as it is on the screen. */
export class Bubbles {
  readonly root = document.createElement('div');
  private shown = new Map<string, HTMLElement>();

  constructor(private model: ReplayModel, private ctl: Controller, private scene: Scene, private feed: AgentFeed, stage: HTMLElement) {
    const style = document.createElement('style');
    style.textContent = STYLE;
    document.head.append(style);
    this.root.id = 'bubbles';
    stage.append(this.root);
  }

  /** What is up now, for tests and scripts. */
  current(): { from: number; to: number; tick: number; text: string; opacity: number }[] {
    return this.list().map((b) => ({ from: b.dm.from, to: b.dm.to, tick: b.dm.tick, text: clipText(b.dm.text), opacity: b.opacity }));
  }

  private list(): Bubble[] {
    return this.model.length ? bubblesAt(this.feed.dms, this.model.tickOf(this.ctl.state.tick)) : [];
  }

  /** Where a faction's base last stood, in the few frames before this one. */
  private lastBase(faction: number): { x: number; y: number } | undefined {
    for (let i = this.ctl.state.tick, stop = Math.max(0, i - PARTING_TICKS - 2); i >= stop; i--) {
      const b = this.model.units(i).find((u) => u.kind === 'base' && u.faction === faction);
      if (b) return b;
    }
    return undefined;
  }

  flush(): void {
    const list = this.list(), keep = new Set<string>();
    const bases = new Map<number, { x: number; y: number }>();
    if (list.length) for (const u of this.model.units(this.ctl.state.tick)) if (u.kind === 'base') bases.set(u.faction, u);
    const origin = this.root.getBoundingClientRect(), newest = new Map<number, HTMLElement>();
    for (const b of list) {
      // A base that is gone says nothing more, but for the words it conceded with, said where it stood.
      const base = bases.get(b.dm.from) ?? (b.dm.parting ? this.lastBase(b.dm.from) : undefined);
      if (!base) continue;
      const key = `${b.dm.tick}|${b.dm.from}|${b.dm.to}|${b.dm.text.length}|${b.dm.text.slice(0, 40)}`;
      keep.add(key);
      let e = this.shown.get(key);
      if (!e) {
        e = document.createElement('div');
        e.className = 'bubble';
        const from = this.model.factions[b.dm.from], to = this.model.factions[b.dm.to];
        e.style.setProperty('--c', hex(from?.colour ?? 0xffffff));
        e.style.setProperty('--c2', hex(to?.colour ?? 0x4b5563));
        const head = document.createElement('span'), name = document.createElement('b');
        head.className = 'to';
        if (b.dm.parting) { e.classList.add('parting'); head.append(`${from?.name ?? 'unknown'} concedes`); }
        else {
          name.textContent = to?.name ?? `faction ${b.dm.to}`;
          head.append(`${from?.name ?? 'unknown'} to `, name);
        }
        e.append(head, clipText(b.dm.text));
        e.title = b.dm.text;
        this.root.append(e);
        this.shown.set(key, e);
      }
      const p = this.scene.screenOf(base.x, base.y);
      e.classList.toggle('older', b.slot > 0);
      e.style.left = `${p.x - origin.left}px`;
      // An older bubble sits above the newer one, as in a chat.
      const below = b.slot ? newest.get(b.dm.from) : undefined;
      e.style.top = `${p.y - origin.top - (below ? below.offsetHeight + 12 : 0)}px`;
      if (!b.slot) newest.set(b.dm.from, e);
      e.style.opacity = String(b.opacity);
    }
    for (const [key, e] of this.shown) if (!keep.has(key)) { e.remove(); this.shown.delete(key); }
  }
}
