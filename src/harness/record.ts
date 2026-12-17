// What a faction may learn about its own match in its debrief, read from the finished replay.
//
// The record is the truth of the match as seen from one side: everything about its own units, and about other
// factions only what touched them (who shot them, for how much) and how each side's economy went. Other factions'
// designs stay unnamed, their parts unknown, unless this side hauled in a wreck built that way and studied it.
// Programs of other factions are never shown. No re-runs: what would have happened is not answered here.
//
//   const r = new MatchRecord(replay, faction);
//   r.summary();  r.unitLife({ unit: 412 });  r.events({ from_tick: 400, to_tick: 500, type: 'died' });

import { Analyst } from '../commentary/analyst';
import { placesOf, standingsText, type Replay } from '../replay/format';
import { stopText, trapText } from '../bot/srcmap';

const ID = 0, KIND = 1, FACTION = 2, HP = 5, CHARGE = 6, ORE = 7, LINKED = 11, PROGRAM = 12, PARTS = 13, FIRMWARE = 14;
/** Rows of a table in the summary, and of the economy curve. */
const ROWS = 10, CURVE = 8;
/** The fleet row of the base's own gun. */
const GUN = -2;
const plural = (n: number, one: string, many = one + 's'): string => `${n} ${n === 1 ? one : many}`;
const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();
const clip = (text: string, n: number): string => (text.length > n ? text.slice(0, n - 1) + '…' : text);
const pct = (a: number, b: number): string => (b ? `${Math.round((100 * a) / b)}%` : '0%');

export class MatchRecord {
  /** The designs of other factions this side may name: those of wrecks it studied (parts, program, firmware). */
  readonly known = new Set<number>();
  private analyst: Analyst;
  private units = new Map<number, { faction: number; parts: number; kind: number }>();

  /** `truth`: a practice match (src/devbox/sims.ts), told whole: every design named, every unit followed, every
   *  event listed. Practice opponents are the examples or the agent's own setups, with nothing worth hiding. */
  constructor(readonly replay: Replay, readonly faction: number, readonly o: { truth?: boolean } = {}) {
    for (const t of replay.ticks) for (const r of t.units) if (!this.units.has(r[ID])) this.units.set(r[ID], { faction: r[FACTION], parts: r[PARTS], kind: r[KIND] });
    if (o.truth) for (const d of replay.designs) this.known.add(d.id);
    else for (const w of replay.wakes) if (w.faction === faction) for (const s of w.studied ?? []) {
      const r = this.lastRow(s.id);
      if (r) for (const d of [r[PARTS], r[PROGRAM], r[FIRMWARE]]) if (d >= 0) this.known.add(d);
    }
    this.analyst = new Analyst(replay, undefined, o.truth ? undefined : { faction, known: this.known });
  }
  /** The analyst behind the answers, for questions asked of a practice match as data. */
  get analysis(): Analyst { return this.analyst; }

  private lastRow(id: number): number[] | undefined {
    for (let t = this.replay.ticks.length - 1; t >= 0; t--) { const r = this.replay.ticks[t].units.find((u) => u[ID] === id); if (r) return r; }
    return undefined;
  }
  private name(f: number): string { return this.replay.header.factions[f]?.name ?? `faction ${f}`; }
  /** `parts`: with the parts of another side's studied design. Its own design saved more than once is labelled by
   *  version as the wake report labels it (v1, v2…, or @commit for one from a repository): review of 2026-12-15, the
   *  fleet table listed one name once per version, unlabelled. */
  private designName(id: number, parts = false): string {
    const d = this.replay.designs.find((x) => x.id === id);
    if (!d) return id < 0 ? 'no program' : `design ${id}`;
    if (d.faction === this.faction) {
      const all = this.replay.designs.filter((x) => x.faction === d.faction && x.name === d.name);
      const which = d.origin ? `@${d.origin.commit.slice(0, 7)}` : all.length > 1 ? ` v${all.indexOf(d) + 1}` : '';
      return `"${clip(d.name, 40)}"${all.length > 1 ? which : ''}`;
    }
    if (!this.known.has(id)) return `a design of ${this.name(d.faction)}'s`;
    const list = parts && d.parts ? Object.entries(d.parts).filter(([, n]) => n > 0).map(([k, n]) => `${k} ${n}`).join(', ') : '';
    return `"${clip(d.name, 40)}"${list ? ` (${list})` : ''}`;
  }
  /** A unit for this side: its own by design, others' as "Faction bot #id", or by design where studied. */
  private unit(id: number): string {
    const u = this.units.get(id);
    if (!u) return `#${id}`;
    if (u.kind) return `${this.name(u.faction)}'s base #${id}`;
    if (u.faction === this.faction || this.known.has(u.parts)) return `#${id} ${this.designName(u.parts)}`;
    return `${this.name(u.faction)} bot #${id}`;
  }
  private factionAt(t: number, id: number): number { return this.replay.ticks[t]?.units.find((r) => r[ID] === id)?.[FACTION] ?? this.units.get(id)?.faction ?? -1; }

  /** The match from this side: result, economy, its fleet by design, what killed its units and base, its radio,
   *  its programs' traps and the log lines that never reached it, and its agent's wake-ups. */
  summary(): string {
    const me = this.faction, h = this.replay.header, ticks = this.replay.ticks, end = this.replay.end, n = ticks.length;
    const out: string[] = [];
    out.push(`Your match as ${this.name(me)}, on map "${clip(h.map.name, 60)}": ${plural(n, 'tick')} recorded.`);
    out.push(end ? `Result at tick ${end.tick}: ${standingsText(placesOf(end), (f) => this.name(f)).join(', ')}${end.stopped ? ` (ended early: ${clip(end.stopped, 120)})` : ''}.` : 'Result: none recorded.');
    // A concession, and the words sent with it: the side it was sent to never woke again to read them.
    ticks.forEach((r, t) => { for (const e of r.ev) if (e.type === 'conceded' && e.faction !== undefined) {
      const words = this.replay.wakes.flatMap((w) => (w.faction === e.faction ? w.dms ?? [] : [])).find((d) => d.parting && (d.to === me || e.faction === me));
      out.push(`${e.faction === me ? 'You' : this.name(e.faction)} conceded at tick ${t}${words ? `, saying: "${clip(oneLine(words.text), 300)}"` : ''}.`);
    } });

    // Economy, every side: what anyone could count from the map after the match.
    if (n) {
      out.push('', 'Economy, per side: bots alive / ore at base / crystal at base / base hit points ("out": no base).');
      const fs = h.factions, steps = Math.min(CURVE, n), at = [...new Set(Array.from({ length: steps }, (_x, i) => (steps === 1 ? n - 1 : Math.round((i * (n - 1)) / (steps - 1)))))];
      out.push('  tick'.padEnd(8) + fs.map((f, i) => clip(f.name + (i === me ? ' (you)' : ''), 18).padEnd(20)).join('').trimEnd());
      for (const t of at) {
        const rows = ticks[t].units;
        out.push(`  ${String(t).padEnd(6)}` + fs.map((_f, i) => {
          const base = rows.find((r) => r[KIND] === 1 && r[FACTION] === i);
          return (base ? `${rows.filter((r) => r[KIND] === 0 && r[FACTION] === i).length}/${base[ORE]}/${base[CHARGE]}/${base[HP]}` : 'out').padEnd(20);
        }).join('').trimEnd());
      }
    }

    // One pass over the ticks for everything else.
    type Fleet = { built: number; lost: number; taken: number; shots: number; damage: number; kills: number; baseDamage: number };
    const fleet = new Map<number, Fleet>(), row = (d: number) => { let f = fleet.get(d); if (!f) fleet.set(d, (f = { built: 0, lost: 0, taken: 0, shots: 0, damage: 0, kills: 0, baseDamage: 0 })); return f; };
    const killers = new Map<number, { hits: number; damage: number; perHit: number; kills: number; base: number }>();
    const traps = new Map<string, { n: number; first: number; units: Set<number> }>();
    let heard = 0, garbled = 0, garbledOwn = 0, sent = 0, collided = 0, logs = 0, unlinkedLogs = 0, enemyLost = 0;
    const baseHits: [number, number][] = [];
    const firstUnlinked: string[] = [];
    let flashedAway = 0, flashedIn = 0, mined = 0;
    for (let t = 0; t < n; t++) {
      const rec = ticks[t], mine = (id: number) => this.factionAt(t, id) === me;
      const rowOf = new Map(rec.units.map((r) => [r[ID], r]));
      for (const [from, to, dmg] of rec.shots) {
        if (mine(from) && !mine(to)) {
          const r = rowOf.get(from), f = row(!r ? -1 : r[KIND] ? GUN : r[PARTS]);
          f.shots++; f.damage += dmg;
          if (this.units.get(to)?.kind) f.baseDamage += dmg;
        } else if (mine(to) && !mine(from)) {
          const k = killers.get(from) ?? { hits: 0, damage: 0, perHit: 0, kills: 0, base: 0 };
          k.hits++; k.damage += dmg; k.perHit = dmg;
          if (this.units.get(to)?.kind) { k.base += dmg; baseHits.push([t, from]); }
          killers.set(from, k);
        }
      }
      for (const e of rec.ev) {
        if (e.type === 'built' && e.faction === me) row(e.designId ?? -1).built++;
        if (e.type === 'died' && e.id !== undefined) {
          const by = rec.shots.filter((s) => s[1] === e.id).map((s) => s[0]);
          if (e.faction === me) {
            row(this.units.get(e.id)?.parts ?? -1).lost++;
            for (const s of new Set(by)) if (!mine(s)) { const k = killers.get(s); if (k) k.kills++; }
          } else {
            enemyLost++;
            const mineBy = by.filter(mine);
            if (mineBy.length) { const r = rowOf.get(mineBy[mineBy.length - 1]); row(r ? r[PARTS] : -1).kills++; }
          }
        }
        if (e.type === 'flashed' && e.from !== undefined && e.from !== e.faction) {
          if (e.from === me) { flashedAway++; row(this.units.get(e.id ?? -1)?.parts ?? -1).taken++; }
          if (e.faction === me) flashedIn++;
        }
      }
      for (const [from, ch] of rec.tx) if (mine(from)) { sent++; if (rec.tx.filter((x) => x[1] === ch).length > 1) collided++; }
      for (const [to, ch] of rec.rx) if (mine(to)) {
        const r = rowOf.get(to);
        if (r && !r[KIND] && !r[LINKED]) continue;
        heard++;
        const on = rec.tx.filter((x) => x[1] === ch);
        if (on.length > 1) { garbled++; if (on.some((x) => mine(x[0]))) garbledOwn++; }
      }
      for (const [id, text] of rec.logs) if (mine(id)) {
        logs++;
        const r = rowOf.get(id);
        if (r && !r[KIND] && !r[LINKED]) { unlinkedLogs++; if (firstUnlinked.length < 3) firstUnlinked.push(`tick ${t}, ${this.unit(id)}: ${clip(oneLine(text), 100)}`); }
      }
      for (const [id, why, line, inCall] of rec.traps) if (mine(id)) {
        // By program and by the line it stopped on, so that the agent knows where to look.
        const prog = rowOf.get(id)?.[PROGRAM] ?? -1, file = this.replay.designs.find((d) => d.id === prog)?.origin?.path;
        const at = line ? { line, inCall: !!inCall } : undefined;
        const said = why === 'budget' ? `ran out of steps in that tick${at ? ` ${stopText(at, file)}` : ''}` : trapText(clip(oneLine(why), 120), at, file);
        const key = `${prog >= 0 ? `${this.designName(prog)}: ` : ''}${said}`, x = traps.get(key) ?? { n: 0, first: t, units: new Set<number>() };
        x.n++; x.units.add(id); traps.set(key, x);
      }
      if (t) {
        const was = ticks[t - 1].units.find((r) => r[KIND] === 1 && r[FACTION] === me), now = rec.units.find((r) => r[KIND] === 1 && r[FACTION] === me);
        if (was && now && now[ORE] > was[ORE]) mined += now[ORE] - was[ORE];
      }
    }

    out.push('', `Ore your base took in over the match: ${mined}.` + (flashedAway || flashedIn ? ` Bots that changed sides: ${flashedAway} of yours were flashed by an enemy, ${flashedIn} of theirs by you.` : ''));
    // A bot flashed away is not destroyed: said apart, as the wake report says it (review of 2026-12-15).
    out.push('', 'Your fleet, by the design each bot was built as (built, destroyed, taken over by flashing if any were, shots fired at other sides\' units and the damage they did, of it at bases, kills):');
    const mineDesigns = [...fleet.entries()].sort((a, b) => b[1].built - a[1].built || b[1].shots - a[1].shots);
    if (!mineDesigns.length) out.push('  none: you built nothing and fired no shot.');
    for (const [d, f] of mineDesigns.slice(0, ROWS))
      out.push(`  ${d === GUN ? 'your base\'s gun' : d < 0 ? 'unknown' : this.designName(d)}: built ${f.built}, destroyed ${f.lost}${f.taken ? `, taken over ${f.taken}` : ''}, shots ${f.shots} for ${f.damage} damage (${f.baseDamage} at bases), kills ${f.kills}`);
    out.push(`Units of other sides destroyed, by anyone: ${enemyLost}.`);

    const ks = [...killers.entries()].sort((a, b) => b[1].damage - a[1].damage);
    out.push('', `Shots that hit you: ${ks.reduce((a, [, k]) => a + k.hits, 0)} from ${plural(ks.length, 'unit')} of other sides. By shooter, most damage first (hits, damage, per hit at its last, your units it destroyed, damage to your base):`);
    for (const [id, k] of ks.slice(0, ROWS)) out.push(`  ${this.unit(id)}: ${k.hits} hits, ${k.damage} damage, ${k.perHit} per hit, destroyed ${k.kills}, at your base ${k.base}`);
    if (ks.length > ROWS) out.push(`  and ${ks.length - ROWS} more`);
    const fell = this.replay.ticks.findIndex((r) => r.ev.some((e) => e.type === 'eliminated' && e.faction === me));
    if (fell >= 0) {
      const last = baseHits.filter(([t]) => t > fell - 100), by = new Map<number, number>();
      for (const [, s] of last) by.set(s, (by.get(s) ?? 0) + 1);
      out.push(`Your base fell at tick ${fell}.` + (last.length ? ` In its last 100 ticks it was hit ${last.length} times, by ${[...by].map(([s, c]) => `${this.unit(s)} (${c})`).join(', ')}.` : ' It was not shot in its last 100 ticks (a concession, or the tick limit).'));
    }

    out.push('', `Radio: your units sent ${plural(sent, 'word')}; ${collided} of them went out on a channel someone else was also using that tick, and were heard garbled. Your base and linked bots heard ${heard}, of which ${garbled} (${pct(garbled, heard)}) were garbled, ${garbledOwn} of those with one of your own words in the mix.`);
    out.push(`Log lines from your units: ${logs}; ${unlinkedLogs} written by bots out of radio contact, which your reports never showed.` + (firstUnlinked.length ? ` The first: ${firstUnlinked.join(' · ')}.` : ''));
    // A trap ends only that tick's run, save "stopped for good": "budget" read as a program that had stopped
    // (review of 2026-12-15).
    const tr = [...traps.entries()].sort((a, b) => b[1].n - a[1].n);
    out.push(tr.length ? `Program runs cut short (trapped): ${tr.reduce((a, [, x]) => a + x.n, 0)} times. Each ended only that tick's run, and the program ran again the next tick, unless it says "stopped for good".` : 'None of your programs trapped.');
    for (const [why, x] of tr.slice(0, 5)) out.push(`  ${x.n}x from tick ${x.first} in ${plural(x.units.size, 'unit')}, ${why}`);

    const wakes = this.replay.wakes.filter((w) => w.faction === me), skipped = wakes.filter((w) => w.skipped);
    if (!this.o.truth) out.push('', `Your agent woke ${plural(wakes.length, 'time')}; ${skipped.length} of those failed (no answer, nothing done)${skipped.length ? `: ticks ${skipped.slice(0, 8).map((w) => w.tick).join(', ')}${skipped.length > 8 ? ', …' : ''}` : ''}.`);
    const studied = wakes.flatMap((w) => w.studied ?? []);
    if (this.o.truth) out.push('', 'This is practice: every side\'s bots are named.');
    else if (studied.length) {
      const built = [...new Set(studied.map((s) => this.units.get(s.id)?.parts ?? -1))].filter((d) => d >= 0);
      out.push(`Wrecks you studied: ${studied.map((s) => `#${s.id} (${this.name(s.from)}'s)`).join(', ')}. Bots built as they were are named in these answers: ${built.map((d) => this.designName(d, true)).join('; ')}. Other sides' other designs are not.`);
    }
    else out.push('You studied no enemy wreck in this match, so other sides\' bots are not named here, and their parts are not known.');
    const m = this.o.truth ? '' : ' --match';
    out.push('', `\`orewar sim unit <id>${m}\` follows one of your units; \`orewar sim events${m}\` lists what happened to your side, tick by tick; \`orewar sim report --at <tick>${m}\` shows a wake-up report.`);
    return out.join('\n');
  }

  /** This side's wake-up report at a tick, as its agent read it: the last one at or before `at` (left out: the last). */
  report(a: Record<string, unknown>): string {
    const wakes = this.replay.wakes.filter((w) => w.faction === this.faction).sort((x, y) => x.tick - y.tick);
    if (!wakes.length) return 'error: your agent was never woken in this match, so there is no report to show';
    const at = a.at === undefined ? Infinity : Number(a.at);
    if (!Number.isFinite(at) && a.at !== undefined) return 'error: at must be a tick, a whole number';
    const w = [...wakes].reverse().find((x) => x.tick <= at) ?? wakes[0];
    const i = wakes.indexOf(w);
    return `Your wake-up report at tick ${w.tick} (wake-up ${i + 1} of ${wakes.length}; the others were at ticks ${clip(wakes.filter((x) => x !== w).map((x) => x.tick).join(', '), 300) || 'none'}):\n${w.observation.text}`;
  }

  unitLife(a: Record<string, unknown>): string { return this.analyst.unitLife(a); }
  events(a: Record<string, unknown>): string { return this.analyst.events(a); }
}
