// A match as one team may see it while it is played: the lines of its replay cut down to what that side knows, for
// the team's own viewer (the centaur arena's fogged team viewer: docs/decisions-centaur.md).
//
// The cut is made here, on the server, and not in the browser: a browser that was sent the whole match and hid most of
// it would show anyone with developer tools where the other side is. What the side knows is the harness's own
// FactionView, the memory its agent's reports are drawn from, by way of `factionSight` (faction.ts), the same picture
// as "as faction N knew it" in a replay.
//
// Lines are let through by kind, and anything not named here is dropped:
//   header   the map (terrain, sites and deposits as the map file has them: public), rules; each faction's name, site
//            and model, nothing else
//   design   the side's own in full but for its binary; another side's only once one of its units is in sight, and
//            then only its body (kind, parts, look), never its name or code
//   style    every side's livery: what its units look like
//   cmd      the side's own orders
//   tick     cut down (below)
//   wake, setup, debrief   the side's own
//   end      as it is
// Each tick is followed by a `sight` line (SightLine): the cells the side knows and sees, what it sees, its ghosts and
// the deposits it knows. In a tick:
//   units    its base, its linked bots and whatever is in sight; another side's unit with only what can be seen of it
//            (where, hit points, facing, what it tows, its body), nothing of its battery, cargo, links or programs
//   wrecks   those in sight; deposits: the amounts the side knows, when they change
//   tx, rx, touch, steps, logs, traps   the side's own units'; shots with both ends in sight
//   trees    cells in sight (with a tree as it stands now, when a cell comes back into sight); chops in sight
//   ev       about the side's own units, or units or cells in sight
import { b64encode, type DesignLine, type HeaderLine, type ReplayLine, type TickLine } from './format';
import { factionSight, type FactionSight, type Ghost, type KnownDeposit } from './faction';
import type { FactionView } from '../harness/observe';
import type { Match } from '../sim/sim';

/** What a side knows after one tick. `known` is the whole map the first time, then only the cells that changed. */
export interface SightLine {
  k: 'sight'; frame: number; tick: number;
  /** `[cell, value]` pairs since the last sight line; with `knownAll`, the whole of it (base64 of one byte a cell). */
  known?: [number, number][]; knownAll?: string;
  /** One bit a cell, row by row, base64. */
  visible: string;
  units: number[]; wrecks: number[]; ghosts: Ghost[];
  /** Left out when no deposit's known amount has changed since the last sight line. */
  deposits?: KnownDeposit[];
}
export type TeamLine = ReplayLine | SightLine;

const WHOLE = (row: number[]) => row;

export class TeamFilter {
  private designs = new Map<number, DesignLine>();
  private sentDesigns = new Set<number>();
  private held: TickLine | null = null;
  private known: Uint8Array | null = null;
  private deposits = '';
  /** Deposit amounts last told the team, by cell; and tree hit points last told it, by cell. */
  private amounts = new Map<number, number>();
  private trees = new Map<number, number>();
  /** The map's forest cells, from the header: where a tree may stand. */
  private forest: boolean[] = [];

  constructor(readonly faction: number) {}

  /** A line of the replay as it is written. Answers the lines the team may have now; a tick waits for its sight. */
  line(line: ReplayLine): TeamLine[] {
    const F = this.faction;
    switch (line.k) {
      case 'header': {
        const h = line as HeaderLine;
        this.forest = h.map.rows.join('').split('').map((c) => c === '^');
        return [{ ...h, factions: h.factions.map((f) => ({ name: f.name, site: f.site, model: f.model })) }];
      }
      case 'design':
        this.designs.set(line.id, line);
        if (line.faction !== F) return [];
        this.sentDesigns.add(line.id);
        return [{ ...line, wasm: '' }];
      case 'style': return [line];
      case 'cmd': {
        const commands = line.commands.filter((c) => c.faction === F);
        return commands.length ? [{ ...line, commands }] : [];
      }
      case 'tick': this.held = line; return [];
      case 'wake': case 'setup': case 'debrief': return line.faction === F ? [line] : [];
      case 'end': return [line];
      default: return [];
    }
  }

  /** Every side's memory has been brought up to the tick just played: the tick that waited, cut down, and its sight. */
  tracked(m: Match, view: FactionView): TeamLine[] {
    const tick = this.held;
    if (!tick) return [];
    this.held = null;
    const F = this.faction, s = factionSight(m, view), W = s.width;
    const units = new Set(s.units), wrecks = new Set(s.wrecks), own = (id: number) => m.unit(id)?.faction === F;
    const seen = (x: number, y: number) => x >= 0 && y >= 0 && x < W && y < s.height && s.visible[y * W + x] === 1;
    const out: TeamLine[] = [];

    // Units: another side's with only what can be seen; its body's design, the first time one is seen.
    const rows = tick.units.filter((u) => units.has(u[0])).map((u) => {
      if (u[2] === F) return WHOLE(u);
      const parts = u[13];
      if (!this.sentDesigns.has(parts)) {
        this.sentDesigns.add(parts);
        const d = this.designs.get(parts);
        if (d) out.push({ k: 'design', id: d.id, faction: d.faction, name: '', kind: d.kind, parts: d.parts, source: '', wasm: '', ...(d.look ? { look: d.look } : {}) });
      }
      // [id, kind, faction, x, y, hp, charge, ore, cargoCrystal, facing, towing, linked, programDesign, partsDesign, firmware]
      return [u[0], u[1], u[2], u[3], u[4], u[5], 0, 0, 0, u[9], u[10], 0, parts, parts, 0];
    });

    // Deposits: the amounts the side knows, when they change for it.
    const deposits: number[][] = [], still = new Set<number>();
    for (const d of s.deposits) {
      const cell = d.y * W + d.x;
      still.add(cell);
      if (this.amounts.get(cell) !== d.amount) { this.amounts.set(cell, d.amount); deposits.push([d.x, d.y, d.amount]); }
    }
    // A deposit the side has seen mined out leaves its memory: empty, as far as it knows.
    for (const [cell, amount] of this.amounts) if (!still.has(cell) && amount !== 0) { this.amounts.set(cell, 0); deposits.push([cell % W, Math.floor(cell / W), 0]); }
    // Trees: shots at cells in sight; and a cell coming back into sight with its tree not as last told.
    const trees: number[][] = [];
    for (const [x, y, hp] of tick.trees ?? []) if (seen(x, y)) { trees.push([x, y, hp]); this.trees.set(y * W + x, hp); }
    const standing = Math.min(255, Math.max(1, m.rules.forestHp)); // a tree no one has shot (Match's constructor)
    for (let c = 0; c < s.visible.length; c++) {
      if (!s.visible[c] || !this.forest[c]) continue;
      const now = m.map.forest[c];
      if (now !== (this.trees.get(c) ?? standing)) { trees.push([c % W, Math.floor(c / W), now]); this.trees.set(c, now); }
    }
    const mine = (r: number[]) => own(r[0]);
    out.push({
      k: 'tick', t: tick.t,
      units: rows,
      wrecks: tick.wrecks.filter((w) => wrecks.has(w[0])),
      deposits,
      tx: tick.tx.filter(mine), rx: tick.rx.filter(mine),
      touch: tick.touch.filter((r) => own(r[0]) || own(r[1])),
      shots: tick.shots.filter((r) => units.has(r[0]) && units.has(r[1])),
      ...(trees.length ? { trees } : {}),
      ...(tick.chops ? { chops: tick.chops.filter((r) => units.has(r[0]) && seen(r[1], r[2])) } : {}),
      ev: tick.ev.filter((e) => e.faction === F || (e.id !== undefined && units.has(e.id)) || (e.x !== undefined && e.y !== undefined && seen(e.x, e.y))),
      logs: tick.logs.filter(([id]) => own(id) && units.has(id)),
      traps: tick.traps.filter((r) => own(r[0])),
      steps: tick.steps.filter(mine),
    });
    out.push(this.sight(s));
    return out;
  }

  private sight(s: FactionSight): SightLine {
    let known: Pick<SightLine, 'known' | 'knownAll'>;
    if (!this.known) known = { knownAll: b64encode(s.known) };
    else {
      const changed: [number, number][] = [];
      for (let c = 0; c < s.known.length; c++) if (s.known[c] !== this.known[c]) changed.push([c, s.known[c]]);
      known = changed.length ? { known: changed } : {};
    }
    this.known = s.known.slice();
    const bits = new Uint8Array(Math.ceil(s.visible.length / 8));
    for (let c = 0; c < s.visible.length; c++) if (s.visible[c]) bits[c >> 3] |= 1 << (c & 7);
    const deposits = JSON.stringify(s.deposits);
    const changed = deposits !== this.deposits;
    this.deposits = deposits;
    return { k: 'sight', frame: s.frame, tick: s.tick, ...known, visible: b64encode(bits), units: s.units, wrecks: s.wrecks, ghosts: s.ghosts, ...(changed ? { deposits: s.deposits } : {}) };
  }
}

/** The other way: a team viewer's record of the sight lines it was sent, giving back the FactionSight of any frame. */
export class SightBook {
  private frames: FactionSight[] = [];
  private known: Uint8Array | null = null;
  private deposits: KnownDeposit[] = [];
  constructor(readonly faction: number, private width: number, private height: number, private decode: (b64: string) => Uint8Array) {}
  add(line: SightLine): void {
    const n = this.width * this.height;
    if (line.knownAll !== undefined) this.known = this.decode(line.knownAll).slice(0, n);
    this.known ??= new Uint8Array(n);
    if (line.known) { this.known = this.known.slice(); for (const [c, v] of line.known) this.known[c] = v; }
    if (line.deposits) this.deposits = line.deposits;
    const bits = this.decode(line.visible), visible = new Uint8Array(n);
    for (let c = 0; c < n; c++) visible[c] = (bits[c >> 3] >> (c & 7)) & 1;
    this.frames[line.frame] = {
      faction: this.faction, frame: line.frame, tick: line.tick, width: this.width, height: this.height,
      known: this.known, visible, units: line.units, wrecks: line.wrecks, ghosts: line.ghosts, deposits: this.deposits,
    };
  }
  /** The latest frame there is a sight for. */
  get last(): number { return this.frames.length - 1; }
  /** What the side knew at `frame`: that frame's sight, or the last one before it. */
  at(frame: number): FactionSight | null {
    for (let f = Math.min(frame, this.frames.length - 1); f >= 0; f--) if (this.frames[f]) return this.frames[f];
    return null;
  }
}
