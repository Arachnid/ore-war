// The controls around the map. Reads the model, and acts only through the controller.
// Names, logs and program sources in a replay were written by models: they are put on
// the page as text, never as HTML.
import { ICONS, STAT_ICONS, statItem } from './icons';
import { LOW_SHARE, budgetLeft, budgetTitle, busyNow } from './budget';
import { COLOURS } from '../../src/palette';
import { matchClock } from '../../src/replay/bot-names';
import { placeLabel, placesOf, standingsText } from '../../src/replay/format';
import { paint } from './app/highlight';
import { TILT_DEFAULT, type Controller } from './controller';
import { biomeOf, type BiomePalette } from './biomes';
import { Inspector } from './inspector';
import { TSUB, groundTone } from './terrain';
import type { ReplayEvent, ReplayModel, UnitView } from './model';
import { type Scene } from './scene';
import type { SightNow } from './sight';

const SPEEDS = [0.5, 1, 2, 4, 8, 16];
const FACING = ['north', 'east', 'south', 'west', 'north-east', 'south-east', 'south-west', 'north-west'];
const FEED_LINES = 40;
const RADIO_LINES = 60;

type Kid = Node | string | null | undefined | false;
function h(tag: string, attrs: Record<string, string> = {}, ...kids: Kid[]): HTMLElement {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  for (const k of kids) if (k) el.append(k);
  return el;
}
const css = (colour: number) => '#' + colour.toString(16).padStart(6, '0');
const hex = (word: number) => (word >>> 0).toString(16).toUpperCase().padStart(8, '0');
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export class Ui {
  private dirty = true;
  private last = { version: -1, tick: -1, selected: undefined as number | null | undefined, deposit: null as number | null, cam: '', inspector: false, sight: undefined as unknown };
  private terrain: HTMLCanvasElement;
  private scale: number;
  private inspector: Inspector;
  private look: BiomePalette;

  constructor(private model: ReplayModel, private ctl: Controller, private scene: Scene) {
    ctl.onChange(() => { this.dirty = true; });
    // Live, the budget of an agent at work runs down by the second: redraw the cards while one is.
    setInterval(() => { if (this.ctl.live?.agents?.some((a) => a.state === 'working')) this.factions(); }, 1000);
    // The radio window is drawn only while open (frame.ts opens it): draw it as it opens.
    let radioOpen = false;
    new MutationObserver(() => {
      const on = document.body.classList.contains('show-radio');
      if (on && !radioOpen) this.radio();
      radioOpen = on;
    }).observe(document.body, { attributes: true, attributeFilter: ['class'] });
    $('mapname').textContent = `${model.map.name} · ${model.map.width}×${model.map.height}`;
    const scrub = $<HTMLInputElement>('scrub');
    scrub.max = String(model.length - 1);
    scrub.addEventListener('input', () => ctl.goTo(Number(scrub.value)));
    $('play').addEventListener('click', () => ctl.toggle());
    $('restart').innerHTML = ICONS.restart;
    // Blurred once pressed, so that Space goes on playing and pausing rather than pressing it again.
    $('restart').addEventListener('click', () => { ctl.goTo(0); $('restart').blur(); });
    $('fit').innerHTML = ICONS.fit;
    $('fit').addEventListener('click', () => this.fit());
    const speed = $<HTMLSelectElement>('speed');
    for (const s of SPEEDS) speed.append(h('option', { value: String(s), title: `${s * 10} ticks a second` }, `${s}×`));
    speed.addEventListener('change', () => { ctl.setSpeed(Number(speed.value)); speed.blur(); });
    const view = $<HTMLSelectElement>('view');
    view.append(h('option', { value: 'truth', title: 'Everything, whoever could see it' }, 'Truth'));
    model.factions.forEach((f, i) => view.append(h('option', { value: String(i), title: `The match as ${f.name} knew it: fog over what was off its map, and only what its base and linked bots could see` }, f.name)));
    // Blurred once chosen, so that the keys (v, the arrows) go on driving the viewer rather than the list.
    view.addEventListener('change', () => { ctl.setView(view.value === 'truth' ? 'truth' : Number(view.value)); view.blur(); });
    scene.sight.onUpdate(() => { this.dirty = true; });
    $('source-close').addEventListener('click', () => $<HTMLDialogElement>('source').close());
    window.addEventListener('keydown', (e) => this.key(e));
    window.addEventListener('resize', () => { this.dirty = true; });

    this.scale = Math.min(176 / model.map.width, 178 / model.map.height);
    this.look = biomeOf(model.map);
    this.terrain = this.miniTerrain();
    const mini = $<HTMLCanvasElement>('minimap');
    const jump = (e: PointerEvent) => {
      const r = mini.getBoundingClientRect();
      ctl.setCamera((e.clientX - r.left) / this.scale, (e.clientY - r.top) / this.scale, ctl.state.camera.zoom);
    };
    mini.addEventListener('pointerdown', (e) => { mini.setPointerCapture(e.pointerId); jump(e); });
    mini.addEventListener('pointermove', (e) => { if (e.buttons & 1) jump(e); });
    this.inspector = new Inspector(model, ctl);
  }

  fit(): void { this.ctl.setCamera(this.model.map.width / 2, this.model.map.height / 2, this.scene.fitZoom()); }

  private key(e: KeyboardEvent): void {
    if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return; // handled already (Space in Highlights: frame.ts)
    const on = (e.target as HTMLElement | null)?.tagName;
    if (on === 'INPUT' || on === 'TEXTAREA' || on === 'SELECT') return;
    const big = e.shiftKey ? 50 : 1;
    if (e.key === ' ') { if (on === 'BUTTON') return; this.ctl.toggle(); }
    else if (e.key === 'ArrowLeft') this.ctl.step(-big);
    else if (e.key === 'ArrowRight') this.ctl.step(big);
    else if (e.key === 'Home') this.ctl.step(-this.model.length);
    else if (e.key === 'End') this.ctl.follow(true); // the last tick; in a live match, stay with the newest
    else if (e.key === 'f') this.fit();
    else if (e.key === 'q' || e.key === 'e') this.ctl.setAngle(this.ctl.state.camera.yaw + (e.key === 'q' ? -15 : 15));
    else if (e.key === 'r' || e.key === 't') this.ctl.setAngle(this.ctl.state.camera.yaw, this.ctl.state.camera.tilt + (e.key === 'r' ? 8 : -8));
    else if (e.key === 'N') { this.ctl.setAngle(0, TILT_DEFAULT); this.fit(); }
    else if (e.key === 'i') this.ctl.openInspector(!this.ctl.state.inspector);
    else if (e.key === 'v') this.ctl.cycleView();
    else if (e.key === 'Escape') this.ctl.select(null);
    else return;
    e.preventDefault();
  }

  /** Redraw what has changed. Call once per drawn frame. */
  flush(): void {
    if (!this.dirty) return;
    this.dirty = false;
    const s = this.ctl.state, cam = `${s.camera.x},${s.camera.y},${s.camera.zoom},${s.camera.yaw},${s.camera.tilt}`;
    const tickChanged = s.tick !== this.last.tick, selChanged = s.selected !== this.last.selected || s.deposit !== this.last.deposit;
    const play = $('play'), face = s.playing ? 'Pause' : 'Play';
    if (play.getAttribute('aria-label') !== face || !play.firstChild) {
      play.innerHTML = s.playing ? ICONS.pause : ICONS.play;
      play.setAttribute('aria-label', face);
      play.title = `${face} (Space)`;
    }
    const speed = $<HTMLSelectElement>('speed');
    if (speed.value !== String(s.speed)) {
      // A speed set from elsewhere (a cut, a live match catching up) that the list does not have is added to it.
      if (![...speed.options].some((o) => o.value === String(s.speed))) speed.append(h('option', { value: String(s.speed) }, `${s.speed}×`));
      speed.value = String(s.speed);
    }
    // A match in progress: the model has grown since the last draw.
    const grown = this.model.version !== this.last.version;
    if (grown) $<HTMLInputElement>('scrub').max = String(this.model.length - 1);
    if (tickChanged || grown) {
      $<HTMLInputElement>('scrub').value = String(s.tick);
      $('tick').textContent = `${this.model.tickOf(s.tick)} / ${this.model.tickOf(this.model.length - 1)}`;
      if (tickChanged || this.model.replay.end) this.factions();
      if (tickChanged) { this.feed(); this.radio(); }
      this.banner();
    }
    const seen = this.scene.sight.now(), sightKey = seen.faction === null ? null : seen.sight ?? seen.faction;
    if (tickChanged || selChanged || s.inspector !== this.last.inspector || (s.deposit !== null && sightKey !== this.last.sight)) this.panel();
    const view = $<HTMLSelectElement>('view');
    if (view.value !== String(s.view)) view.value = String(s.view);
    view.style.setProperty('--c', s.view === 'truth' ? 'var(--accent)' : css(this.model.factions[s.view]?.colour ?? 0xffffff));
    this.viewNote(seen);
    if (!tickChanged && selChanged) this.radio();
    if (tickChanged || selChanged || cam !== this.last.cam || sightKey !== this.last.sight) this.minimap(seen);
    this.inspector.update();
    this.last = { version: this.model.version, tick: s.tick, selected: s.selected, deposit: s.deposit, cam, inspector: s.inspector, sight: sightKey };
  }

  /** Says whose view the map shows, and what the fog and the grey bots mean. */
  private viewNote(seen: SightNow): void {
    const note = $('viewnote'), f = seen.faction === null ? undefined : this.model.factions[seen.faction];
    note.hidden = !f;
    if (!f) return;
    const text = seen.error ? `cannot be shown: ${seen.error}.`
      : seen.waiting ? 're-simulating…'
      : 'black: not on its map · dimmed: out of sight now (the line is the edge of what it sees) · grey bots: its own, out of contact, where it last knew of them';
    const key = `${seen.faction}|${text}`;
    if (note.dataset.key === key) return;
    note.dataset.key = key;
    note.style.setProperty('--c', css(f.colour));
    note.replaceChildren(h('b', {}, `As ${f.name} knew it`), ' · ', text);
  }

  private place(faction: number): string | null {
    const end = this.model.replay.end;
    if (!end || this.ctl.state.tick < this.model.length - 1) return null;
    const places = placesOf(end);
    return places[faction] === undefined ? null : placeLabel(places, faction);
  }

  /** A team's own viewer: the map only as `faction` knew it, and of the other sides no figures (it has not seen them). */
  forSide(faction: number): void {
    this.side = faction;
    $('view').hidden = true;
    this.dirty = true;
  }
  private side: number | null = null;

  private factions(): void {
    const tick = this.ctl.state.tick, baseHp = this.model.replay.header.rules.base.hp;
    const chips = this.model.standing(tick).map((f, i) => {
      if (this.side !== null && i !== this.side) return h('div', { class: 'faction', style: `--c:${css(f.colour)}`, title: `${f.name}: only what your side has seen of it is on the map` }, h('div', { class: 'row' }, h('span', { class: 'name' }, f.name)), h('div', { class: 'row stats' }, 'what your side has seen of it is on the map'));
      const kills = h('span', { class: 'kills', title: `Enemy bots ${f.name} has shot down, and the ore they had cost: the tiebreak at the tick cap` }, statItem('kills', 'kills', f.kills), statItem('destroyed', 'ore value destroyed', f.destroyed), ...(f.taken ? [statItem('taken', 'bots taken over', f.taken)] : []));
      const chip = h('button', { class: 'faction' + (f.alive ? '' : ' out'), style: `--c:${css(f.colour)}`, title: `Go to ${f.name}'s base` },
        h('div', { class: 'row' }, h('span', { class: 'name' }, f.name), kills,
          // The one-line card of a small screen (frame.css) shows this in place of the row of stats.
          h('span', { class: 'brief' }, ...(f.alive ? [] : ['out ']), statItem('bots', 'bots', f.bots), statItem('kills', 'kills', f.kills)),
          h('span', { class: 'place' }, this.place(i) ?? '')),
        h('div', { class: 'bar' }, h('i', { style: `width:${Math.max(0, Math.min(100, (100 * f.baseHp) / baseHp))}%;background:${css(f.colour)}` })),
        f.alive
          ? h('div', { class: 'row stats' }, statItem('ore', 'ore', f.ore), statItem('crystal', 'crystal', f.crystal), statItem('bots', 'bots', f.bots))
          : h('div', { class: 'row stats' }, `eliminated${f.bots ? ` · ${f.bots} bots still running` : ''}`),
        // The one-line card tapped open (frame.css): the numbers its line leaves out, on a line of their own.
        h('div', { class: 'row more' }, statItem('ore', 'ore', f.ore), statItem('crystal', 'crystal', f.crystal), statItem('destroyed', 'ore value destroyed', f.destroyed), ...(f.taken ? [statItem('taken', 'bots taken over', f.taken)] : [])),
        this.budget(i));
      chip.addEventListener('click', () => {
        const base = this.model.units(this.ctl.state.tick).find((u) => u.kind === 'base' && u.faction === i);
        if (!base) return;
        this.ctl.setCamera(base.x + 0.5, base.y + 0.5, Math.max(this.ctl.state.camera.zoom, 1.5));
        this.ctl.select(base.id);
      });
      return chip;
    });
    $('factions').replaceChildren(...chips);
  }

  /** What the faction's agent has left of its budgets: one meter and figure, the lower share of tokens and time. */
  private budget(faction: number): HTMLElement | null {
    const r = this.model.replay, frame = this.ctl.state.tick, live = this.ctl.live;
    const atEdge = !!live && (live.phase === 'running' || live.phase === 'prep') && frame >= this.model.length - 1;
    const doing = atEdge ? live!.agents?.find((a) => a.faction === faction) : undefined;
    const b = budgetLeft(r.header, r.wakes, faction, this.model.tickOf(frame), busyNow(doing, r.wakes, Date.now()));
    if (!b) return null;
    const pct = Math.round(100 * b.share), awake = doing?.state === 'working';
    const icon = h('span', { class: 'icon' });
    icon.innerHTML = STAT_ICONS.budget; // our own markup
    return h('div', { class: 'row budget' + (b.share < LOW_SHARE ? ' low' : '') + (awake ? ' awake' : ''), title: budgetTitle(b), 'aria-label': `agent budget ${pct}% left` },
      icon, h('span', { class: 'meter' }, h('i', { style: `width:${pct}%` })), h('b', {}, `${pct}%`));
  }

  private banner(): void {
    const end = this.model.replay.end, tick = this.ctl.state.tick;
    $('banner').textContent = end && tick === this.model.length - 1
      ? 'Match over: ' + standingsText(placesOf(end), (f) => this.model.factions[f]?.name ?? String(f)).join(' · ')
      : '';
  }

  private name(faction: number | undefined): string { return this.model.factions[faction ?? -1]?.name ?? 'unknown'; }
  /** A unit as spectators know it: "Claude Opus's base", "Claude Opus's Fighter Kilo". Its id goes in a tooltip. */
  private who(id: number, faction: number | undefined, kind: string | undefined, design?: string): string {
    return `${this.name(faction)}'s ${kind === 'base' ? 'base' : this.model.names.get(id) ? this.model.botName(id) : design ?? 'bot'}`;
  }

  private describe(e: ReplayEvent): string | null { return this.model.eventText(e); }

  private feed(): void {
    const tick = this.ctl.state.tick, ev = this.model.events;
    let lo = 0, hi = ev.length; // first event after this tick
    while (lo < hi) { const mid = (lo + hi) >> 1; if (ev[mid].frame <= tick) lo = mid + 1; else hi = mid; }
    const items: HTMLElement[] = [];
    for (let i = lo - 1; i >= 0 && items.length < FEED_LINES; i--) {
      const e = ev[i], text = this.describe(e);
      if (!text) continue;
      const li = h('li', { style: `--c:${css(this.model.factions[e.faction ?? -1]?.colour ?? COLOURS.wreck)}`, title: 'Go to this moment' },
        h('i'), h('span', { class: 't mono' }, String(this.model.tickOf(e.frame))), text);
      li.addEventListener('click', () => {
        this.ctl.pause();
        this.ctl.goTo(e.frame);
        if (e.x !== undefined && e.y !== undefined) this.ctl.setCamera(e.x + 0.5, e.y + 0.5, Math.max(this.ctl.state.camera.zoom, 1.5));
        if (e.id !== undefined) this.ctl.select(e.id);
      });
      items.push(li);
    }
    // Its own part of the feed: what the agents are doing now, while a live match waits on them, sits above it (activity-view.ts).
    $('feed-events').replaceChildren(h('h3', {}, 'Events'), items.length ? h('ul', {}, ...items) : h('div', { class: 'hint' }, 'Nothing yet.'));
  }

  private showSource(designId: number): void {
    const d = this.model.design(designId);
    if (!d) return;
    $('source-title').textContent = `${d.name} — written by ${this.name(d.faction)}`;
    paint($('source-text'), d.source);
    $<HTMLDialogElement>('source').showModal();
  }

  /** Opens the memory and source inspector on the selected unit. */
  private inspectButton(): HTMLElement | null {
    if (!this.ctl.resimSource) return null;
    const b = h('button', { class: 'inspect', title: 'Memory, variables and source, re-simulated (I)' }, this.ctl.state.inspector ? 'Inspecting' : 'Inspect');
    b.addEventListener('click', () => this.ctl.openInspector(!this.ctl.state.inspector));
    return b;
  }

  private panel(): void {
    const { tick, selected, deposit } = this.ctl.state, panel = $('panel');
    if (deposit !== null) { this.depositPanel(deposit); return; }
    if (selected === null) {
      panel.replaceChildren(
        h('div', { class: 'hint' }, 'Click a unit to inspect it. Drag to move the view, scroll to zoom; drag with the right button (or Shift) to turn and tilt it, or use Q E and R T; Shift+N puts north back at the top. Space plays and pauses; the arrow keys step one tick (with Shift, fifty); Home goes back to the start.'),
        h('div', { class: 'legend' },
          h('span', {}, h('i', { style: `background:${css(COLOURS.ore)}` }), 'ore'),
          h('span', {}, h('i', { style: `background:${css(COLOURS.crystal)}` }), 'crystal'),
          h('span', {}, h('i', { style: 'background:#0e1013;border-color:#cbd5e1;border-radius:50%' }), this.model.openRadio() ? 'cut off: no antenna, or no base' : 'out of contact with its base'),
          h('span', {}, h('i', { style: 'background:#ef4444;border-radius:50%' }), 'battery empty'),
          h('span', {}, 'rings: radio transmissions, in the sender’s colour'),
          h('span', {}, 'in a faction’s view (V): only its own units’ rings, and a tick beside its base towards each signal the base heard; deposits as it last saw them')));
      return;
    }
    const u = this.model.unit(tick, selected);
    if (u) { this.unitPanel(u); return; }
    const k = this.model.known(selected), wreck = this.model.wrecks(tick).find((w) => w.id === selected);
    const title = h('h2', { style: `--c:${css(this.model.factions[k?.faction ?? -1]?.colour ?? COLOURS.wreck)}`, title: `#${selected}`, 'data-unit': String(selected) }, h('span', { class: 'swatch' }),
      `${wreck ? 'Wreck of ' : ''}${this.who(selected, k?.faction, k?.kind, k?.design)}`, k?.kind === 'bot' && k.design ? h('small', {}, `“${k.design}”`) : null);
    if (wreck) {
      const died = this.model.events.find((e) => e.type === 'died' && e.id === selected);
      panel.replaceChildren(title, h('dl', {},
        h('dt', {}, 'Position'), h('dd', {}, `${wreck.x}, ${wreck.y}`),
        h('dt', {}, 'Destroyed'), h('dd', {}, died ? `at ${matchClock(this.model.tickOf(died.frame))}` : 'unknown'),
        h('dt', {}, 'Now'), h('dd', {}, wreck.carriedBy ? `under tow by ${this.model.botName(wreck.carriedBy)}` : 'lying where it fell')),
        h('div', { class: 'hint' }, 'A base that takes in a wreck scraps it for ore, and its agent can read the program and memory it died with. Its former owner is not told.'),
        this.inspectButton() ?? '');
      return;
    }
    const back = h('button', {}, k ? `Go to ${matchClock(this.model.tickOf(k.lastFrame))}, when it was last on the map` : 'Clear');
    back.addEventListener('click', () => { if (k) { this.ctl.pause(); this.ctl.goTo(k.lastFrame); } else this.ctl.select(null); });
    panel.replaceChildren(title, h('div', { class: 'hint' }, 'Not on the map at this moment.'), back);
  }

  /** A deposit: how much is left at this tick, of how much it started with, and when it ran out if it has. In a
   *  faction's view, the amount that faction last saw. */
  private depositPanel(i: number): void {
    const tick = this.ctl.state.tick, d = this.model.deposits(tick)[i], shown = this.scene.depositShown(i), truth = this.scene.sight.now().faction === null;
    if (!d) { $('panel').replaceChildren(); return; }
    const amount = shown?.amount ?? d.amount, frac = d.initial ? Math.min(1, amount / d.initial) : 0;
    const name = d.kind === 'ore' ? 'Ore' : 'Crystal', colour = css(d.kind === 'ore' ? COLOURS.ore : COLOURS.crystal);
    const out = this.model.depositEmptied(i, tick);
    const left = !shown && !d.amount ? (out === null ? 'none' : `none: mined out at tick ${this.model.tickOf(out)}`)
      : `${amount} of ${d.initial}${shown?.remembered ? ', as last seen' : ''}`;
    $('panel').replaceChildren(
      h('h2', { style: `--c:${colour}` }, h('span', { class: 'swatch' }), `${name} deposit`),
      h('dl', {},
        h('dt', {}, 'Left'), h('dd', {}, left, h('div', { class: 'bar' }, h('i', { style: `width:${frac * 100}%;background:${colour}` }))),
        truth && h('dt', {}, 'Mined'), truth && h('dd', {}, `${d.initial - d.amount} so far`),
        h('dt', {}, 'Position'), h('dd', {}, `${d.x}, ${d.y}`)),
      h('div', { class: 'hint' }, d.kind === 'ore'
        ? 'Ore pays for every part. A bot with cargo mines it a load at a time and carries it home.'
        : 'Crystal pays for the top level of a part, on top of its ore.'));
  }

  private unitPanel(u: UnitView): void {
    const tick = this.ctl.state.tick, isBase = u.kind === 'base';
    const steps = this.model.frame(tick).steps.find((s) => s[0] === u.id)?.[1];
    const parts = u.parts ? Object.entries(u.parts).filter(([, v]) => v > 0).map(([k, v]) => `${k} ${v}`).join(' · ') : '';
    const source = h('button', {}, 'Program source');
    source.addEventListener('click', () => this.showSource(u.programDesign));
    const frac = Math.max(0, u.hp / u.maxHp);
    source.className = 'source';
    const open = this.model.openRadio();
    const stats = h('dl', {},
      h('dt', {}, 'Hull'), h('dd', {}, `${u.hp} / ${u.maxHp}`, h('div', { class: 'bar' }, h('i', { style: `width:${frac * 100}%;background:${frac > 0.6 ? '#4ade80' : frac > 0.3 ? '#facc15' : '#f87171'}` }))),
      h('dt', {}, isBase ? 'Crystal' : 'Battery'), h('dd', {}, isBase ? String(u.charge) : `${u.charge} / ${u.battery} Wt`),
      h('dt', {}, isBase ? 'Ore' : 'Carrying'), h('dd', {}, isBase ? String(u.ore) : u.ore || u.cargoCrystal ? [u.ore && `${u.ore} ore`, u.cargoCrystal && `${u.cargoCrystal} crystal`].filter(Boolean).join(', ') : 'nothing'),
      h('dt', {}, 'Position'), h('dd', {}, isBase ? `${u.x}, ${u.y}` : `${u.x}, ${u.y}, facing ${FACING[u.facing] ?? u.facing}`),
      // Range radio (old replays) needs a chain of bots back to base; open radio reaches it from anywhere, so there the
      // only thing worth saying is why a bot is cut off (no antenna, or no base), and the Radio column says that.
      !isBase && !open && h('dt', {}, 'Contact'), !isBase && !open && h('dd', {}, u.linked ? 'linked to its base' : 'out of contact'),
      !isBase && open && !u.linked && h('dt', {}, 'Radio'), !isBase && open && !u.linked && h('dd', {}, this.cutOff(u)),
      u.towing ? h('dt', {}, 'Towing') : null, u.towing ? h('dd', {}, this.model.units(tick).some((v) => v.id === u.towing) ? this.towed(u.towing) : `the wreck of ${this.towed(u.towing)}`) : null,
      h('dt', {}, 'Steps'), h('dd', {}, steps === undefined ? 'did not run' : `${steps} this tick`));

    const lines = this.model.recentLines(u.id, tick, 7).map((l) => h('li', { class: l.kind === 'trap' ? 'mono trap' : 'mono', title: l.text }, h('span', { class: 't' }, String(l.tick)), l.kind === 'trap' ? `stopped: ${l.text}` : l.text));

    $('panel').replaceChildren(
      h('h2', { style: `--c:${css(this.model.factions[u.faction]?.colour ?? 0xffffff)}`, title: `#${u.id}`, 'data-unit': String(u.id) }, h('span', { class: 'swatch' }),
        this.who(u.id, u.faction, u.kind, u.design),
        h('small', {}, isBase ? `running “${u.program}”` : [`“${u.design}”`, u.program !== u.design ? `reflashed, now running “${u.program}”` : '', u.firmware !== u.program ? `carries “${u.firmware}” to flash` : ''].filter(Boolean).join('; ')),
        source, this.inspectButton()),
      ...(parts ? [h('div', { class: 'parts' }, parts)] : []),
      h('div', { class: 'cols' },
        h('div', {}, stats),
        h('div', {}, h('h3', {}, 'Log'), lines.length ? h('ul', {}, ...lines) : h('div', { class: 'hint' }, 'Nothing logged lately.'))));
  }

  /** A towed wreck as spectators know it: "Gemini's Fighter Echo". */
  private towed(id: number): string { const k = this.model.known(id); return this.who(id, k?.faction, k?.kind, k?.design); }

  /** Why a bot is cut off from its side: with open radio, only for want of an antenna, or of a base. */
  private cutOff(u: UnitView): string {
    return (u.parts?.antenna ?? 0) > 0 ? 'cut off: its base is gone' : 'none: no antenna, so it can neither send nor hear';
  }

  /** The radio window: every word sent lately, newest first, by who really sent it (a word carries no sender, so a
   *  faction can only guess), on which channel, and how many of each side heard it. */
  private radio(): void {
    if (!document.body.classList.contains('show-radio')) return;
    const { tick, selected } = this.ctl.state, open = this.model.openRadio();
    const items = this.model.radioLog(tick, RADIO_LINES).map((r) => {
      const f = this.model.factions[r.faction], unit = this.model.known(r.sender);
      const who = unit?.kind === 'base' ? `${this.name(r.faction)} base` : this.model.botName(r.sender);
      const heard = r.heard.map((n, k) => n ? `${this.name(k)} ${n}` : '').filter(Boolean).join(', ') || 'nobody';
      const li = h('li', { class: r.sender === selected ? 'mono picked' : 'mono', style: `--c:${css(f?.colour ?? COLOURS.wreck)}`,
        title: `${who} (${this.name(r.faction)}) sent ${hex(r.word)} on channel ${r.ch} at tick ${r.tick}.`
          + (r.clash ? ` ${r.clash} other${r.clash > 1 ? 's' : ''} sent on that channel the same tick, so listeners heard the words XORed together.` : '')
          + ` Heard next tick by: ${heard}.` + (open ? '' : ' (Range radio: only listeners in reach heard it.)') },
        h('i'), h('span', { class: 't' }, String(r.tick)), `${who} `, h('span', { class: 'w' }, `ch${r.ch} `), hex(r.word),
        r.clash ? h('span', { class: 'clash' }, ` garbled ×${r.clash + 1}`) : '', h('span', { class: 'w' }, ' → '),
        ...(r.heard.some((n) => n) ? r.heard.flatMap((n, k) => n ? [h('b', { class: 'heard', style: `color:${css(this.model.factions[k]?.colour ?? COLOURS.wreck)}` }, String(n))] : [])
          : [h('span', { class: 'w' }, 'nobody')]));
      li.addEventListener('click', () => { this.ctl.pause(); this.ctl.goTo(r.frame); this.ctl.select(r.sender); });
      return li;
    });
    $('radio').replaceChildren(h('h3', {}, 'Radio: who really sent what'),
      items.length ? h('ul', {}, ...items) : h('div', { class: 'hint' }, 'Nothing sent lately.'));
  }

  /** The map's ground, rock, water and forest at the start, in its biome's colours (biomes.ts), as the 3D map has them.
   *  Drawn a pixel a cell, or two down a rock cell (its cap, then the cliff face where the ground drops, the side the
   *  camera looks at), then scaled up unsmoothed: cells drawn one by one at a fractional scale leave seams. */
  private miniTerrain(): HTMLCanvasElement {
    const m = this.model.map, look = biomeOf(m), at = (x: number, y: number) => m.rows[y]?.[x];
    const near = (x: number, y: number, is: (t: string | undefined) => boolean) => [at(x - 1, y), at(x + 1, y), at(x, y - 1), at(x, y + 1)].some(is);
    const cells = document.createElement('canvas');
    cells.width = m.width; cells.height = m.height * 2;
    const img = new ImageData(m.width, m.height * 2);
    const put = (x: number, y: number, colour: number) => { const i = (y * m.width + x) * 4; img.data[i] = colour >> 16; img.data[i + 1] = (colour >> 8) & 255; img.data[i + 2] = colour & 255; img.data[i + 3] = 255; };
    for (let y = 0; y < m.height; y++) for (let x = 0; x < m.width; x++) {
      const t = at(x, y);
      let top: number, bottom: number;
      // Open ground in its patches of tone, as terrain.ts lays them, and the shore by water; trees as the start has them.
      if (t !== '#' && t !== '~') top = bottom = t === '^' ? look.canopy : near(x, y, (n) => n === '~') ? look.shore : groundTone(look, x * TSUB + TSUB / 2, y * TSUB + TSUB / 2);
      else if (t === '#') { top = look.cap; bottom = at(x, y + 1) === '#' ? look.cap : look.strata[0]; }
      // Water: shallow at the edge, deep where only water is around.
      else top = bottom = near(x, y, (n) => n !== '~' && n !== undefined) ? look.shallow : look.deep;
      put(x, 2 * y, top); put(x, 2 * y + 1, bottom);
    }
    cells.getContext('2d')!.putImageData(img, 0, 0);
    const c = document.createElement('canvas'), g = c.getContext('2d')!;
    c.width = 176; c.height = 178;
    g.fillStyle = '#0e1013'; g.fillRect(0, 0, c.width, c.height);
    g.imageSmoothingEnabled = false;
    g.drawImage(cells, 0, 0, m.width * this.scale, m.height * this.scale);
    return c;
  }

  private minimap(seen: SightNow): void {
    const g = $<HTMLCanvasElement>('minimap').getContext('2d')!, s = this.scale, { tick, camera, selected } = this.ctl.state;
    const m = this.model.map, truth = seen.faction === null, v = seen.sight;
    g.drawImage(this.terrain, 0, 0);
    if (!truth) { // the same fog as the map: dark where the faction's map has nothing, dimmer where it is not looking
      for (let y = 0; y < m.height; y++) for (let x = 0; x < m.width; x++) {
        const c = y * m.width + x;
        if (v?.visible[c]) continue;
        g.fillStyle = v?.known[c] ? 'rgba(6,8,10,0.55)' : 'rgba(6,8,10,0.94)';
        g.fillRect(x * s, y * s, s, s);
      }
    }
    const deposits = truth ? this.model.deposits(tick) : v?.deposits ?? [];
    for (const d of deposits) {
      if (truth && !d.amount) continue;
      g.fillStyle = css(d.kind === 'ore' ? this.look.ore : this.look.crystal);
      g.fillRect(d.x * s, d.y * s, Math.ceil(s), Math.ceil(s));
    }
    const shown = v && new Set(v.units);
    // Out of sight, where last known: grey for its own bots, the other faction's colour for theirs.
    for (const gh of v?.ghosts ?? []) { g.strokeStyle = gh.faction === undefined ? '#9aa5b4' : css(this.model.factions[gh.faction]?.colour ?? 0x9aa5b4); g.lineWidth = 1; g.strokeRect((gh.x + 0.5) * s - 1.5, (gh.y + 0.5) * s - 1.5, 3, 3); }
    for (const u of this.model.units(tick)) {
      if (!truth && !shown?.has(u.id)) continue;
      const k = u.kind === 'base' ? 2.4 : 1.2, size = Math.max(3, s * k);
      // A dark edge, so a unit reads on light ground (snow, sand) as on dark.
      g.fillStyle = 'rgba(0,0,0,0.7)'; g.fillRect((u.x + 0.5) * s - size / 2 - 1, (u.y + 0.5) * s - size / 2 - 1, size + 2, size + 2);
      g.fillStyle = css(this.model.factions[u.faction]?.colour ?? 0xffffff);
      g.fillRect((u.x + 0.5) * s - size / 2, (u.y + 0.5) * s - size / 2, size, size);
      if (u.id === selected) { g.strokeStyle = '#fff'; g.lineWidth = 1; g.strokeRect((u.x + 0.5) * s - size / 2 - 1.5, (u.y + 0.5) * s - size / 2 - 1.5, size + 3, size + 3); }
    }
    // The part of the ground in view: wider at the far side, as the camera looks across the map from above.
    g.strokeStyle = '#ffffff'; g.lineWidth = 1;
    g.beginPath();
    for (const p of this.scene.viewOnGround()) g.lineTo(Math.round(p.x * s) + 0.5, Math.round(p.y * s) + 0.5);
    g.closePath();
    g.stroke();
  }
}
