// The sound of a match: guns (each faction's its own), hits, blasts, trees, mining and new bots, over the sound
// of the place (wind and birds on a meadow, a cold wind on frost, cicadas on a mesa). The clips were made by a
// sound-effects model (ElevenLabs Sound Effects v3; prompts in scripts/sounds.txt) and are played by Web Audio.
//
// What is heard follows the replay, like fx.ts: a sound is due when playback passes the moment its event
// happened, at a loudness and on a side from where it is on the screen. Live, each frame plays what it passed.
// For a video (`record`), each frame instead notes what it passed against the cut's clock, and `track` plays
// the lot into a WAV as long as the cut, through an OfflineAudioContext, so the video sounds as the page would.
import type { ReplayModel } from './model';

/** What makes a sound. */
export type CueKind = 'shot' | 'hit' | 'blast' | 'fall' | 'detonate' | 'arming' | 'chop' | 'felled' | 'built' | 'basehit' | 'ore' | 'crystal';
/** A sound due at `at` (a moment of the match, in ticks) at cell (x, y). `faction`: whose gun, for a shot. */
export interface Cue { at: number; kind: CueKind; x: number; y: number; faction: number; seed: number }

/** When a bolt lands after it is fired, in ticks (as fx.ts draws it). */
const LANDS = 0.6;
/** Ticks of a jump that is a seek, not playback: nothing is played for it. */
export const JUMP_TICKS = 30;
/** At most this many sounds start in one frame, loudest first; past this speed only blasts are heard. */
export const MOST_AT_ONCE = 10, BUSY_SPEED = 8;

/** The clip each sound plays, how loud, and whether its pitch wanders a little from one to the next. */
export const CLIPS: Record<CueKind, { clip: string; level: number; vary: boolean }> = {
  shot: { clip: 'gun_laser', level: 0.42, vary: true }, // the clip is chosen by faction: see gunOf
  hit: { clip: 'impact', level: 0.3, vary: true },
  blast: { clip: 'explode_bot', level: 0.85, vary: true },
  fall: { clip: 'explode_base', level: 1.4, vary: false }, // a base: over the gunfire round it
  detonate: { clip: 'self_destruct', level: 1, vary: true }, // a bomber's self-destruct (rules.blast)
  arming: { clip: 'arm_beep', level: 0.55, vary: false },
  chop: { clip: 'chop', level: 0.5, vary: true },
  felled: { clip: 'tree_fall', level: 0.7, vary: false },
  built: { clip: 'build', level: 0.3, vary: false },
  basehit: { clip: 'base_hit', level: 0.6, vary: true },
  ore: { clip: 'mine_ore', level: 0.1, vary: true },
  crystal: { clip: 'mine_crystal', level: 0.14, vary: true },
};
/** Each faction's guns: the first four factions each sound different; a fifth sounds like the first. */
export const GUNS = ['gun_laser', 'gun_cannon', 'gun_rail', 'gun_plasma'];
export function gunOf(faction: number): string { return GUNS[((faction % GUNS.length) + GUNS.length) % GUNS.length]; }
/** The clip a cue plays. */
export function clipOf(c: Cue): string { return c.kind === 'shot' ? gunOf(c.faction) : CLIPS[c.kind].clip; }
/** The sound of the place, by biome; and how loud it is. */
export function ambienceOf(biome: string | undefined): string { return `amb_${biome === 'frost' || biome === 'mesa' ? biome : 'meadow'}`; }
export const AMBIENCE_LEVEL = 0.45;

function chance(a: number, b: number): number {
  let h = (a * 374761393 + b * 668265263) | 0;
  h = (h ^ (h >>> 13)) * 1274126177;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
/** How fast a cue's clip plays: 0.92 to 1.08 for those that vary, so a burst of fire is not one sound over and over. */
export function rateOf(c: Cue): number { return CLIPS[c.kind].vary ? 0.92 + 0.16 * chance(c.seed, 17) : 1; }

/** The sounds due after `from` and up to `to` (moments of the match, in ticks), in order. `heard`: can the view shown hear a cell? */
export function cuesBetween(model: ReplayModel, from: number, to: number, heard: (x: number, y: number) => boolean = () => true): Cue[] {
  const out: Cue[] = [];
  if (!(to > from)) return out;
  const add = (c: Cue) => { if (c.at > from && c.at <= to && heard(c.x, c.y)) out.push(c); };
  const width = model.map.width, kinds = new Map(model.map.deposits.map((d) => [d.y * width + d.x, d.kind]));
  for (let f = Math.max(0, Math.floor(from - LANDS)); f <= Math.min(Math.floor(to), model.length - 1); f++) {
    const fr = model.frame(f);
    const blasted = new Set(model.eventsAt(f).filter((e) => e.type === 'blast').map((e) => e.id));
    for (const [from_, to_] of fr.shots) {
      if (blasted.has(from_)) continue; // a self-destruct is heard as its explosion, not as shots
      const a = model.unit(f, from_) ?? model.unit(Math.max(0, f - 1), from_), b = model.unit(f, to_) ?? model.unit(Math.max(0, f - 1), to_);
      if (a) add({ at: f, kind: 'shot', x: a.x, y: a.y, faction: a.faction, seed: f * 7919 + from_ });
      if (b) add({ at: f + LANDS, kind: b.kind === 'base' ? 'basehit' : 'hit', x: b.x, y: b.y, faction: b.faction, seed: f * 104729 + to_ });
    }
    for (const [from_, x, y] of fr.chops ?? []) {
      const a = model.unit(f, from_);
      if (a) add({ at: f, kind: 'shot', x: a.x, y: a.y, faction: a.faction, seed: f * 7919 + from_ });
      add({ at: f + LANDS, kind: 'chop', x, y, faction: -1, seed: f * 31 + y * width + x });
    }
    for (const [x, y, hp] of fr.trees ?? []) if (hp === 0) add({ at: f + LANDS, kind: 'felled', x, y, faction: -1, seed: y * width + x });
    for (const e of model.eventsAt(f)) {
      if (e.type === 'died' && e.x !== undefined && e.y !== undefined) {
        add({ at: f, kind: blasted.has(e.id) ? 'detonate' : 'blast', x: e.x, y: e.y, faction: e.faction ?? -1, seed: e.id ?? f });
      } else if (e.type === 'eliminated' && e.id !== undefined) {
        // A base falls with its faction ('eliminated', without a place: where it stood the tick before).
        const was = model.unit(Math.max(0, f - 1), e.id);
        if (was?.kind === 'base') add({ at: f, kind: 'fall', x: was.x, y: was.y, faction: e.faction ?? was.faction, seed: e.id });
      } else if (e.type === 'arming' && e.x !== undefined && e.y !== undefined) {
        add({ at: f, kind: 'arming', x: e.x, y: e.y, faction: e.faction ?? -1, seed: e.id ?? f });
      } else if (e.type === 'built' && e.id !== undefined) {
        const u = model.unit(f, e.id);
        if (u) add({ at: f, kind: 'built', x: u.x, y: u.y, faction: u.faction, seed: e.id });
      }
    }
    // Mining is steady work: a sound every third tick at most, for each deposit worked.
    if (f % 3 === 0) for (const [x, y] of fr.deposits) add({ at: f, kind: kinds.get(y * width + x) === 'crystal' ? 'crystal' : 'ore', x, y, faction: -1, seed: f * 13 + y * width + x });
  }
  return out.sort((a, b) => a.at - b.at);
}

/** Where the camera looks (x, y in cells), and how many cells the screen is across. */
export interface Ear { x: number; y: number; across: number }
/** How loud a cue is (0 to 1) and where it sits from left (-1) to right (1), heard from the camera. */
export function placeCue(c: { x: number; y: number }, ear: Ear): { gain: number; pan: number } {
  const half = Math.max(1, ear.across / 2), dx = c.x + 0.5 - ear.x, dy = c.y + 0.5 - ear.y;
  const off = Math.hypot(dx, dy * 1.4) / half; // 1 at the edge of the screen, side to side
  const near = Math.min(1, 14 / ear.across);   // zoomed out, everything is further away
  return { gain: Math.max(0, 1 - 0.65 * off) * (0.35 + 0.65 * near), pan: Math.max(-1, Math.min(1, (dx / half) * 0.8)) };
}

/** The busiest frame's sounds, loudest first, at most MOST_AT_ONCE; past BUSY_SPEED, blasts and falls alone. */
export function choose(cues: readonly Cue[], ear: Ear, speed: number): { cue: Cue; gain: number; pan: number }[] {
  return cues.filter((c) => speed <= BUSY_SPEED || c.kind === 'blast' || c.kind === 'fall' || c.kind === 'detonate')
    .map((cue) => ({ cue, ...placeCue(cue, ear) })).map((p) => ({ ...p, gain: p.gain * CLIPS[p.cue.kind].level }))
    .filter((p) => p.gain > 0.005).sort((a, b) => b.gain - a.gain).slice(0, MOST_AT_ONCE);
}

/** The clips, as built into the viewer: name -> URL. */
const URLS = Object.fromEntries(Object.entries(import.meta.glob('./sounds/*.mp3', { eager: true, query: '?url', import: 'default' }) as Record<string, string>)
  .map(([path, url]) => [path.slice('./sounds/'.length, -'.mp3'.length), url]));
export const CLIP_NAMES = Object.keys(URLS).sort();

/** Fetch and decode every clip for a context. */
async function load(ctx: BaseAudioContext): Promise<Map<string, AudioBuffer>> {
  const out = new Map<string, AudioBuffer>();
  await Promise.all(Object.entries(URLS).map(async ([name, url]) => {
    const bytes = await (await fetch(url)).arrayBuffer();
    out.set(name, await ctx.decodeAudioData(bytes));
  }));
  return out;
}
function start(ctx: BaseAudioContext, out: AudioNode, buffer: AudioBuffer | undefined, at: number, gain: number, pan: number, rate: number, loop = false): AudioBufferSourceNode | null {
  if (!buffer) return null;
  const s = ctx.createBufferSource(), g = ctx.createGain(), p = ctx.createStereoPanner();
  s.buffer = buffer; s.loop = loop; s.playbackRate.value = rate; g.gain.value = gain; p.pan.value = pan;
  s.connect(g).connect(p).connect(out);
  s.start(Math.max(0, at));
  return s;
}
/** The end of the chain: a compressor, so that a pile of blasts does not clip. */
function master(ctx: BaseAudioContext): AudioNode {
  const c = ctx.createDynamicsCompressor();
  c.threshold.value = -12; c.ratio.value = 4;
  c.connect(ctx.destination);
  return c;
}

/** The game's sound in the page. `on`: what the listener chose (kept between visits). */
export class GameSound {
  readonly button = document.createElement('button');
  private ctx: AudioContext | null = null;
  private out: AudioNode | null = null;
  private clips: Map<string, AudioBuffer> | null = null;
  private loading = false;
  private bed: AudioBufferSourceNode | null = null;
  private last: number | null = null;
  /** The last frame was playing: the frame that stops at the end (of a cut's shot, or of the match) still sounds
   *  what it passed on the way there, a base that fell on the last tick above all. */
  private wasPlaying = false;
  private on: boolean;
  /** For a video: what each frame passed, against the cut's clock (milliseconds). */
  private log: Note[] | null = null;

  constructor(private model: ReplayModel, private store: Pick<Storage, 'getItem' | 'setItem'> | null = safeStorage()) {
    this.on = store?.getItem('orewar.sound') !== 'off';
    this.button.id = 'sound';
    this.button.title = 'Game sound on or off';
    this.button.addEventListener('click', () => { this.on = !this.on; this.store?.setItem('orewar.sound', this.on ? 'on' : 'off'); this.wake(); this.label(); });
    this.label();
    // A browser lets a page make sound only after a press on it.
    const first = () => { this.wake(); removeEventListener('pointerdown', first); removeEventListener('keydown', first); };
    addEventListener('pointerdown', first);
    addEventListener('keydown', first);
  }
  get enabled(): boolean { return this.on; }
  /** Sound on or off as the viewer's own controls say (frame.ts), without keeping it as the listener's choice. */
  set(on: boolean): void { if (on === this.on) return; this.on = on; this.wake(); this.label(); }
  private label(): void { this.button.textContent = this.on ? 'Sound on' : 'Sound off'; this.button.setAttribute('aria-pressed', String(this.on)); }
  private wake(): void {
    if (this.log || !this.on) { if (!this.on) this.quiet(); return; }
    if (!this.ctx) { this.ctx = new AudioContext(); this.out = master(this.ctx); }
    void this.ctx.resume();
  }
  private quiet(): void { this.bed?.stop(); this.bed = null; }

  /** Note that a video is being made: from now on frames are noted against the cut's clock, not played. */
  record(): void { this.log = []; this.quiet(); }

  /**
   * Called for each frame drawn: `time` the moment of the match shown (ticks), `playing` and `speed` the
   * playback, `ear` the camera, `heard` whether the view shown hears a cell, `ms` the cut's clock when recording.
   */
  frame(time: number, playing: boolean, speed: number, ear: Ear, heard: (x: number, y: number) => boolean, ms?: number): void {
    const last = this.last, was = this.wasPlaying;
    this.last = time;
    this.wasPlaying = playing;
    const live = !this.log;
    if (live) {
      // The clips are fetched the first time there is something to hear: not for a page only looked at, or left at once.
      if (this.on && playing && this.ctx?.state === 'running' && !this.loading) {
        this.loading = true;
        load(this.ctx).then((c) => { this.clips = c; }, () => { this.clips = new Map(); });
      }
      const ready = this.on && this.ctx?.state === 'running' && this.clips;
      if (ready && playing && !this.bed) this.bed = start(this.ctx!, this.out!, this.clips!.get(ambienceOf(this.model.map.biome)), this.ctx!.currentTime, AMBIENCE_LEVEL, 0, 1, true);
      if (this.bed && !playing) this.quiet();
      if (!ready) return;
    }
    if (time < this.model.length - 1) this.fell = false;
    if (!(playing || was) || last === null || time <= last || time - last > JUMP_TICKS) return;
    this.sound(choose(cuesBetween(this.model, last, time, heard), ear, speed), ms);
  }

  /**
   * Called for each frame drawn with the aftermath of the match (Controller.aftermath, ms): a cut that comes to the
   * last tick by a cut rather than by playing into it still hears the base fall, once, as its aftermath begins. A
   * page that opens in the middle of the aftermath (a part of a video drawn in parts) hears nothing new.
   */
  aftermath(ms: number, ear: Ear, heard: (x: number, y: number) => boolean, cutMs?: number): void {
    const before = this.afterBefore;
    this.afterBefore = ms;
    if (this.fell || before !== 0 || ms <= 0) return;
    const end = this.model.length - 1;
    this.sound(choose(cuesBetween(this.model, end - 1, end, heard).filter((c) => c.kind === 'fall'), ear, 1), cutMs);
  }
  /** The aftermath the last frame had; null before the first. */
  private afterBefore: number | null = null;
  /** The base's fall on the last tick has been heard since the last tick was reached. */
  private fell = false;

  private sound(due: { cue: Cue; gain: number; pan: number }[], ms: number | undefined): void {
    if (due.some((d) => d.cue.kind === 'fall')) this.fell = true;
    if (this.log) { if (ms !== undefined) for (const d of due) this.log.push({ ms, ...d }); return; }
    if (!this.on || this.ctx?.state !== 'running' || !this.out || !this.clips) return;
    const now = this.ctx.currentTime;
    for (const d of due) start(this.ctx, this.out, this.clips.get(clipOf(d.cue)), now, d.gain, d.pan, rateOf(d.cue));
  }

  /** How many sounds have been noted for the video: for tests. */
  get noted(): number { return this.log?.length ?? 0; }
  /** The sounds noted for the video, each at its moment of the cut: for a video drawn in parts, one page for each. */
  get notes(): Note[] { return [...(this.log ?? [])]; }

  /** The noted sounds (or `notes`, as other pages noted them), over the sound of the place, as a 16-bit stereo WAV
   *  `ms` long, in base64: for a video. */
  async track(ms: number, notes: Note[] | null = this.log): Promise<string> {
    const rate = 44100, ctx = new OfflineAudioContext(2, Math.max(1, Math.ceil((rate * ms) / 1000)), rate);
    const out = master(ctx), clips = await load(ctx);
    start(ctx, out, clips.get(ambienceOf(this.model.map.biome)), 0, AMBIENCE_LEVEL, 0, 1, true);
    for (const n of notes ?? []) start(ctx, out, clips.get(clipOf(n.cue)), n.ms / 1000, n.gain, n.pan, rateOf(n.cue));
    return base64(wav(await ctx.startRendering()));
  }
}

/** A sound noted for a video: when in the cut (milliseconds), what, how loud and where from. */
export interface Note { ms: number; cue: Cue; gain: number; pan: number }

function safeStorage(): Storage | null { try { return localStorage; } catch { return null; } }

/** An audio buffer as a 16-bit stereo WAV file. */
export function wav(b: AudioBuffer): Uint8Array {
  const n = b.length, d = new DataView(new ArrayBuffer(44 + n * 4));
  const text = (o: number, s: string) => { for (let i = 0; i < s.length; i++) d.setUint8(o + i, s.charCodeAt(i)); };
  text(0, 'RIFF'); d.setUint32(4, 36 + n * 4, true); text(8, 'WAVE'); text(12, 'fmt ');
  d.setUint32(16, 16, true); d.setUint16(20, 1, true); d.setUint16(22, 2, true); d.setUint32(24, b.sampleRate, true);
  d.setUint32(28, b.sampleRate * 4, true); d.setUint16(32, 4, true); d.setUint16(34, 16, true); text(36, 'data'); d.setUint32(40, n * 4, true);
  const l = b.getChannelData(0), r = b.numberOfChannels > 1 ? b.getChannelData(1) : l;
  for (let i = 0; i < n; i++) {
    d.setInt16(44 + i * 4, Math.max(-1, Math.min(1, l[i])) * 32767, true);
    d.setInt16(46 + i * 4, Math.max(-1, Math.min(1, r[i])) * 32767, true);
  }
  return new Uint8Array(d.buffer);
}
function base64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
