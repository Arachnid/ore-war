// The controls around the map. Reads the model, and acts only through the controller.
// Names, logs and program sources in a replay were written by models: they are put on
// the page as text, never as HTML.
import { COLOURS } from '../../src/palette';
import { placeLabel, placesOf, standingsText } from '../../src/replay/format';
import type { Controller } from './controller';
import { Inspector } from './inspector';
import type { ReplayEvent, ReplayModel, UnitView } from './model';
import type { Scene } from './scene';
import { CELL } from './sprites';

const SPEEDS = [0.5, 1, 2, 4, 8, 16];
const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
const FACING = ['north', 'east', 'south', 'west'];
const FEED_LINES = 40;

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
  private last = { tick: -1, selected: undefined as number | null | undefined, cam: '', inspector: false };
  private terrain: HTMLCanvasElement;
  private scale: number;
  private inspector: Inspector;

  constructor(private model: ReplayModel, private ctl: Controller, private scene: Scene) {
    ctl.onChange(() => { this.dirty = true; });
    $('mapname').textContent = `${model.map.name} · ${model.map.width}×${model.map.height}`;
    const scrub = $<HTMLInputElement>('scrub');
    scrub.max = String(model.length - 1);
    scrub.addEventListener('input', () => ctl.goTo(Number(scrub.value)));
    $('play').addEventListener('click', () => ctl.toggle());
    $('back').addEventListener('click', () => ctl.step(-1));
    $('fwd').addEventListener('click', () => ctl.step(1));
    $('fit').addEventListener('click', () => this.fit());
    for (const s of SPEEDS) {
      const b = h('button', { 'data-speed': String(s), title: `${s * 10} ticks a second` }, `${s}×`);
      b.addEventListener('click', () => ctl.setSpeed(s));
      $('speeds').append(b);
    }
    $('source-close').addEventListener('click', () => $<HTMLDialogElement>('source').close());
    window.addEventListener('keydown', (e) => this.key(e));
    window.addEventListener('resize', () => { this.marks(); this.dirty = true; });

    this.scale = Math.min(176 / model.map.width, 178 / model.map.height);
    this.terrain = this.miniTerrain();
    const mini = $<HTMLCanvasElement>('minimap');
    const jump = (e: PointerEvent) => {
      const r = mini.getBoundingClientRect();
      ctl.setCamera((e.clientX - r.left) / this.scale, (e.clientY - r.top) / this.scale, ctl.state.camera.zoom);
    };
    mini.addEventListener('pointerdown', (e) => { mini.setPointerCapture(e.pointerId); jump(e); });
    mini.addEventListener('pointermove', (e) => { if (e.buttons & 1) jump(e); });
    this.marks();
    this.inspector = new Inspector(model, ctl);
  }

  fit(): void { this.ctl.setCamera(this.model.map.width / 2, this.model.map.height / 2, this.scene.fitZoom()); }

  private key(e: KeyboardEvent): void {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const on = (e.target as HTMLElement | null)?.tagName;
    if (on === 'INPUT' || on === 'TEXTAREA') return;
    const big = e.shiftKey ? 50 : 1;
    if (e.key === ' ') { if (on === 'BUTTON') return; this.ctl.toggle(); }
    else if (e.key === 'ArrowLeft') this.ctl.step(-big);
    else if (e.key === 'ArrowRight') this.ctl.step(big);
    else if (e.key === 'Home') this.ctl.step(-this.model.length);
    else if (e.key === 'End') this.ctl.step(this.model.length);
    else if (e.key === 'f') this.fit();
    else if (e.key === 'i') this.ctl.openInspector(!this.ctl.state.inspector);
    else if (e.key === 'Escape') this.ctl.select(null);
    else return;
    e.preventDefault();
  }

  /** Redraw what has changed. Call once per drawn frame. */
  flush(): void {
    if (!this.dirty) return;
    this.dirty = false;
    const s = this.ctl.state, cam = `${s.camera.x},${s.camera.y},${s.camera.zoom}`;
    const tickChanged = s.tick !== this.last.tick, selChanged = s.selected !== this.last.selected;
    $('play').textContent = s.playing ? 'Pause' : 'Play';
    for (const b of $('speeds').children) b.classList.toggle('on', Number((b as HTMLElement).dataset.speed) === s.speed);
    if (tickChanged) {
      $<HTMLInputElement>('scrub').value = String(s.tick);
      $('tick').textContent = `${this.model.tickOf(s.tick)} / ${this.model.tickOf(this.model.length - 1)}`;
      this.factions();
      this.feed();
      this.banner();
    }
    if (tickChanged || selChanged || s.inspector !== this.last.inspector) this.panel();
    if (tickChanged || selChanged || cam !== this.last.cam) this.minimap();
    this.inspector.update();
    this.last = { tick: s.tick, selected: s.selected, cam, inspector: s.inspector };
  }

  private place(faction: number): string | null {
    const end = this.model.replay.end;
    if (!end || this.ctl.state.tick < this.model.length - 1) return null;
    const places = placesOf(end);
    return places[faction] === undefined ? null : placeLabel(places, faction);
  }

  private factions(): void {
    const tick = this.ctl.state.tick, baseHp = this.model.replay.header.rules.base.hp;
    const chips = this.model.standing(tick).map((f, i) => {
      const chip = h('button', { class: 'faction' + (f.alive ? '' : ' out'), style: `--c:${css(f.colour)}`, title: `Go to ${f.name}'s base` },
        h('div', { class: 'row' }, h('span', { class: 'name' }, f.name), h('span', { class: 'model' }, f.model), h('span', { class: 'place' }, this.place(i) ?? '')),
        h('div', { class: 'bar' }, h('i', { style: `width:${Math.max(0, Math.min(100, (100 * f.baseHp) / baseHp))}%;background:${css(f.colour)}` })),
        f.alive
          ? h('div', { class: 'row stats' }, h('span', {}, 'base ', h('b', {}, String(f.baseHp))), h('span', {}, 'ore ', h('b', {}, String(f.ore))), h('span', {}, 'fuel ', h('b', {}, String(f.fuel))), h('span', {}, 'bots ', h('b', {}, String(f.bots))))
          : h('div', { class: 'row stats' }, `eliminated${f.bots ? ` · ${f.bots} bots still running` : ''}`));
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

  private banner(): void {
    const end = this.model.replay.end, tick = this.ctl.state.tick;
    $('banner').textContent = end && tick === this.model.length - 1
      ? 'Match over: ' + standingsText(placesOf(end), (f) => this.model.factions[f]?.name ?? String(f)).join(' · ')
      : '';
  }

  private name(faction: number | undefined): string { return this.model.factions[faction ?? -1]?.name ?? 'unknown'; }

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
    $('feed').replaceChildren(h('h3', {}, 'Events'), items.length ? h('ul', {}, ...items) : h('div', { class: 'hint' }, 'Nothing yet.'));
  }

  private showSource(designId: number): void {
    const d = this.model.design(designId);
    if (!d) return;
    $('source-title').textContent = `${d.name} — written by ${this.name(d.faction)}`;
    $('source-text').textContent = d.source;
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
    const { tick, selected } = this.ctl.state, panel = $('panel');
    if (selected === null) {
      panel.replaceChildren(
        h('div', { class: 'hint' }, 'Click a unit to inspect it. Drag to move the view, scroll to zoom. Space plays and pauses; the arrow keys step one tick (with Shift, fifty).'),
        h('div', { class: 'legend' },
          h('span', {}, h('i', { style: `background:${css(COLOURS.ore)}` }), 'ore'),
          h('span', {}, h('i', { style: `background:${css(COLOURS.fuel)}` }), 'fuel'),
          h('span', {}, h('i', { style: 'background:#0e1013;border-color:#cbd5e1;border-radius:50%' }), 'out of contact with its base'),
          h('span', {}, h('i', { style: 'background:#ef4444;border-radius:50%' }), 'out of fuel'),
          h('span', {}, 'rings: radio transmissions, in the sender’s colour')));
      return;
    }
    const u = this.model.unit(tick, selected);
    if (u) { this.unitPanel(u); return; }
    const k = this.model.known(selected), wreck = this.model.wrecks(tick).find((w) => w.id === selected);
    const title = h('h2', { style: `--c:${css(this.model.factions[k?.faction ?? -1]?.colour ?? COLOURS.wreck)}` }, h('span', { class: 'swatch' }),
      wreck ? `Wreck of ${this.name(k?.faction)} ${k?.design ?? ''} #${selected}` : `${this.name(k?.faction)} ${k?.design ?? ''} #${selected}`);
    if (wreck) {
      const died = this.model.events.find((e) => e.type === 'died' && e.id === selected);
      panel.replaceChildren(title, h('dl', {},
        h('dt', {}, 'Position'), h('dd', {}, `${wreck.x}, ${wreck.y}`),
        h('dt', {}, 'Destroyed'), h('dd', {}, died ? `tick ${this.model.tickOf(died.frame)}` : 'unknown'),
        h('dt', {}, 'Now'), h('dd', {}, wreck.carriedBy ? `under tow by #${wreck.carriedBy}` : 'lying where it fell')),
        h('div', { class: 'hint' }, 'A base that takes in a wreck scraps it for ore, and its agent can read the program and memory it died with. Its former owner is not told.'),
        this.inspectButton() ?? '');
      return;
    }
    const back = h('button', {}, k ? `Go to tick ${this.model.tickOf(k.lastFrame)}, when it was last on the map` : 'Clear');
    back.addEventListener('click', () => { if (k) { this.ctl.pause(); this.ctl.goTo(k.lastFrame); } else this.ctl.select(null); });
    panel.replaceChildren(title, h('div', { class: 'hint' }, 'Not on the map at this tick.'), back);
  }

  private unitPanel(u: UnitView): void {
    const tick = this.ctl.state.tick, isBase = u.kind === 'base';
    const steps = this.model.frame(tick).steps.find((s) => s[0] === u.id)?.[1];
    const parts = u.parts ? Object.entries(u.parts).filter(([, v]) => v > 0).map(([k, v]) => `${k} ${v}`).join(' · ') : '';
    const source = h('button', {}, 'Program source');
    source.addEventListener('click', () => this.showSource(u.programDesign));
    const frac = Math.max(0, u.hp / u.maxHp);
    source.className = 'source';
    const stats = h('dl', {},
      h('dt', {}, 'Hull'), h('dd', {}, `${u.hp} / ${u.maxHp}`, h('div', { class: 'bar' }, h('i', { style: `width:${frac * 100}%;background:${frac > 0.6 ? '#4ade80' : frac > 0.3 ? '#facc15' : '#f87171'}` }))),
      h('dt', {}, 'Fuel'), h('dd', {}, isBase ? String(u.fuel) : `${u.fuel} / ${u.tank}`),
      h('dt', {}, isBase ? 'Ore' : 'Carrying'), h('dd', {}, isBase ? String(u.ore) : u.ore || u.cargoFuel ? [u.ore && `${u.ore} ore`, u.cargoFuel && `${u.cargoFuel} fuel`].filter(Boolean).join(', ') : 'nothing'),
      h('dt', {}, 'Position'), h('dd', {}, isBase ? `${u.x}, ${u.y}` : `${u.x}, ${u.y}, facing ${FACING[u.facing] ?? u.facing}`),
      !isBase && h('dt', {}, 'Contact'), !isBase && h('dd', {}, u.linked ? 'linked to its base' : 'out of contact'),
      u.towing ? h('dt', {}, 'Towing') : null, u.towing ? h('dd', {}, `${this.model.unit(tick, u.towing) ? 'dry bot' : 'wreck'} #${u.towing}`) : null,
      h('dt', {}, 'Steps'), h('dd', {}, steps === undefined ? 'did not run' : `${steps} this tick`));

    const radio = this.model.recentRadio(u.id, tick, 7).map((r) => h('li', { class: 'mono' }, h('span', { class: 't' }, String(r.tick)),
      r.dir === 'tx' ? `sent  ch${r.ch} ${hex(r.word)} power ${r.power}` : `heard ch${r.ch} ${hex(r.word)} ${COMPASS[r.bearing ?? 0]} ${r.strength}`));
    for (const li of radio) li.title = 'sent: channel, word, power. heard: channel, word, direction it came from, strength.';
    const lines = this.model.recentLines(u.id, tick, 7).map((l) => h('li', { class: l.kind === 'trap' ? 'mono trap' : 'mono', title: l.text }, h('span', { class: 't' }, String(l.tick)), l.kind === 'trap' ? `stopped: ${l.text}` : l.text));

    $('panel').replaceChildren(
      h('h2', { style: `--c:${css(this.model.factions[u.faction]?.colour ?? 0xffffff)}` }, h('span', { class: 'swatch' }),
        isBase ? `${this.name(u.faction)} base #${u.id}` : `${this.name(u.faction)} ${u.design} #${u.id}`,
        h('small', {}, isBase ? `running “${u.program}”` : [u.program !== u.design ? `reflashed, now running “${u.program}”` : '', u.firmware !== u.program ? `carries “${u.firmware}” to flash` : ''].filter(Boolean).join('; ')),
        source, this.inspectButton()),
      ...(parts ? [h('div', { class: 'parts' }, parts)] : []),
      h('div', { class: 'cols' },
        h('div', {}, stats),
        h('div', {}, h('h3', {}, 'Radio'), radio.length ? h('ul', {}, ...radio) : h('div', { class: 'hint' }, 'Nothing sent or heard lately.')),
        h('div', {}, h('h3', {}, 'Log'), lines.length ? h('ul', {}, ...lines) : h('div', { class: 'hint' }, 'Nothing logged lately.'))));
  }

  private miniTerrain(): HTMLCanvasElement {
    const m = this.model.map, c = document.createElement('canvas');
    c.width = 176; c.height = 178;
    const g = c.getContext('2d')!, s = this.scale;
    g.fillStyle = '#0e1013'; g.fillRect(0, 0, c.width, c.height);
    g.fillStyle = '#2b3038'; g.fillRect(0, 0, m.width * s, m.height * s);
    g.fillStyle = '#28608f';
    for (let y = 0; y < m.height; y++) for (let x = 0; x < m.width; x++) if (m.rows[y][x] === '~') g.fillRect(x * s, y * s, Math.ceil(s), Math.ceil(s));
    g.fillStyle = '#6b7480';
    for (let y = 0; y < m.height; y++) for (let x = 0; x < m.width; x++) if (m.rows[y][x] === '#') g.fillRect(x * s, y * s, Math.ceil(s), Math.ceil(s));
    return c;
  }

  private minimap(): void {
    const g = $<HTMLCanvasElement>('minimap').getContext('2d')!, s = this.scale, { tick, camera, selected } = this.ctl.state;
    g.drawImage(this.terrain, 0, 0);
    for (const d of this.model.deposits(tick)) {
      if (!d.amount) continue;
      g.fillStyle = css(d.kind === 'ore' ? COLOURS.ore : COLOURS.fuel);
      g.fillRect(d.x * s, d.y * s, Math.ceil(s), Math.ceil(s));
    }
    for (const u of this.model.units(tick)) {
      g.fillStyle = css(this.model.factions[u.faction]?.colour ?? 0xffffff);
      const k = u.kind === 'base' ? 2.4 : 1.2, size = Math.max(3, s * k);
      g.fillRect((u.x + 0.5) * s - size / 2, (u.y + 0.5) * s - size / 2, size, size);
      if (u.id === selected) { g.strokeStyle = '#fff'; g.lineWidth = 1; g.strokeRect((u.x + 0.5) * s - size / 2 - 1.5, (u.y + 0.5) * s - size / 2 - 1.5, size + 3, size + 3); }
    }
    const { width, height } = this.scene.app.screen, w = width / (CELL * camera.zoom), hgt = height / (CELL * camera.zoom);
    g.strokeStyle = '#ffffff'; g.lineWidth = 1;
    g.strokeRect(Math.round((camera.x - w / 2) * s) + 0.5, Math.round((camera.y - hgt / 2) * s) + 0.5, Math.round(w * s), Math.round(hgt * s));
  }

  /** Ticks on the timeline where a unit was lost (short) or a faction eliminated (tall). */
  private marks(): void {
    const c = $<HTMLCanvasElement>('marks'), w = c.clientWidth, hgt = c.clientHeight, dpr = window.devicePixelRatio || 1;
    c.width = Math.max(1, Math.round(w * dpr)); c.height = Math.max(1, Math.round(hgt * dpr));
    const g = c.getContext('2d')!, pad = 8, span = Math.max(1, this.model.length - 1);
    g.scale(dpr, dpr);
    for (const e of this.model.events) {
      if (e.type !== 'died' && e.type !== 'eliminated') continue;
      const x = pad + (e.frame / span) * (w - 2 * pad), tall = e.type === 'eliminated';
      g.fillStyle = css(this.model.factions[e.faction ?? -1]?.colour ?? 0xffffff);
      g.globalAlpha = tall ? 1 : 0.7;
      g.fillRect(Math.round(x), tall ? 0 : hgt - 7, tall ? 2 : 1, tall ? hgt : 7);
    }
  }
}
