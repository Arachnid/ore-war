// Spectator names for bots: "Miner Alpha", "Fighter Charlie". The game knows a bot by its id (64857), which means
// nothing to a person watching. Here each bot gets a name from its role (what its parts make it) and its place in
// its faction's build order (a letter of the phonetic alphabet, or of the Greek for the second side), so a viewer can follow "Fighter Charlie" across a
// match. Names are for text people read: captions, labels, quote cards, the match story. Tools, notes' units, shots
// and evidence keep ids, so the commentator and the writers' room can still find every bot.
//
// A name depends only on the record up to the tick the bot first appears, so the live viewer, the finished replay
// and the commentator all give the same bot the same name, and a name never changes. Shared by the viewer and the
// commentary.
import type { Parts } from '../config';
import type { Replay } from './format';

export type Role = 'Miner' | 'Fighter' | 'Tug' | 'Scout';

/** What a bot is for, by its parts: cargo makes a miner (armed or not), a weapon a fighter, a hitch alone a tug. */
export function roleOf(parts: Parts | null | undefined): Role {
  if (!parts) return 'Scout';
  if (parts.cargo > 0) return 'Miner';
  if (parts.weapon > 0) return 'Fighter';
  if (parts.hitch > 0) return 'Tug';
  return 'Scout';
}

export const PHONETIC = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot', 'Golf', 'Hotel', 'India', 'Juliett', 'Kilo', 'Lima', 'Mike',
  'November', 'Oscar', 'Papa', 'Quebec', 'Romeo', 'Sierra', 'Tango', 'Uniform', 'Victor', 'Whiskey', 'X-ray', 'Yankee', 'Zulu'] as const;

/** The second side's call signs: Greek letters, leaving out the two the phonetic alphabet also has (Alpha, Delta), so
 *  no bot of one side shares a name with a bot of the other, even once it has been taken and fights for its captor. */
export const GREEK = ['Beta', 'Gamma', 'Epsilon', 'Zeta', 'Eta', 'Theta', 'Iota', 'Kappa', 'Lambda', 'Mu', 'Nu', 'Xi', 'Omicron',
  'Pi', 'Rho', 'Sigma', 'Tau', 'Upsilon', 'Phi', 'Chi', 'Psi', 'Omega'] as const;
/** Each faction's alphabet, by faction number: the first side's is phonetic, the second's Greek, and so on in turn. */
const ALPHABETS: readonly (readonly string[])[] = [PHONETIC, GREEK];

/** The nth call sign of a faction: Alpha to Zulu for the first side (Beta to Omega for the second), then round again with a number. */
export function callSign(n: number, faction = 0): string {
  const words = ALPHABETS[faction % ALPHABETS.length], word = words[n % words.length], round = Math.floor(n / words.length);
  return round ? `${word} ${round + 1}` : word;
}

const ORDINALS = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth', 'eleventh', 'twelfth'];
/** 1 "first", 2 "second", ... 13 "13th", 22 "22nd". */
export function ordinal(n: number): string {
  if (n >= 1 && n <= ORDINALS.length) return ORDINALS[n - 1];
  const teen = n % 100 >= 11 && n % 100 <= 13, last = n % 10;
  return `${n}${teen ? 'th' : last === 1 ? 'st' : last === 2 ? 'nd' : last === 3 ? 'rd' : 'th'}`;
}

/** A bot's spectator name and where it came from. `faction`: the faction that built it, kept if it is later taken. */
export interface BotName {
  id: number; faction: number; role: Role;
  /** "Fighter Charlie": unique within its faction. */
  name: string;
  /** Its place among its faction's bots of this role, from 1: 3 for "the third miner". */
  nth: number;
  /** The tick it was first on the map. */
  tick: number;
}

/** "Gemini's third miner", for prose. */
export function botPhrase(b: Pick<BotName, 'role' | 'nth'>, factionName: string): string {
  return `${factionName}'s ${ordinal(b.nth)} ${b.role.toLowerCase()}`;
}

/** Names bots as ticks are read, in order. `partsOf`: a design's parts, by design id (null if not known). */
export class BotNamer {
  private names = new Map<number, BotName>();
  private count = new Map<number, number>();
  private roles = new Map<string, number>();

  constructor(private partsOf: (design: number) => Parts | null | undefined) {}

  /** Read one tick's unit rows ([id, kind, faction, ..., partsDesign at 13]); new bots get names, in id order. */
  see(tick: number, units: readonly (readonly number[])[]): void {
    const fresh = units.filter((r) => r[1] === 0 && !this.names.has(r[0])).sort((a, b) => a[0] - b[0]);
    for (const r of fresh) {
      const [id, , faction] = r, role = roleOf(this.partsOf(r[13]));
      const n = this.count.get(faction) ?? 0, key = `${faction}|${role}`, nth = (this.roles.get(key) ?? 0) + 1;
      this.count.set(faction, n + 1);
      this.roles.set(key, nth);
      this.names.set(id, { id, faction, role, name: `${role} ${callSign(n, faction)}`, nth, tick });
    }
  }

  get(id: number): BotName | undefined { return this.names.get(id); }
  /** The name, or `#id` for a unit with none (a base, or one not seen yet). */
  label(id: number): string { return this.names.get(id)?.name ?? `#${id}`; }
  /** Every bot named so far, in the order named. */
  all(): BotName[] { return [...this.names.values()]; }
}

/** Every bot of a whole replay, named. */
export function nameBots(replay: Pick<Replay, 'designs' | 'ticks'>): BotNamer {
  const parts = new Map(replay.designs.map((d) => [d.id, d.parts]));
  const namer = new BotNamer((d) => parts.get(d));
  for (const t of replay.ticks) namer.see(t.t, t.units);
  return namer;
}

/** Ticks a second at the viewer's normal speed, which is what match time counts. */
export const MATCH_TICKS_PER_SECOND = 10;

/** Match time at a tick, as a clock: tick 0 "0:00", tick 650 "1:05", tick 36000 "1:00:00". */
export function matchClock(tick: number): string {
  const s = Math.max(0, Math.floor(tick / MATCH_TICKS_PER_SECOND)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}
