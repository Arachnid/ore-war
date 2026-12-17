// Shots: a directed cut of a match. A shots file is an ordered list of shots, each a stretch of the replay with
// a camera, a speed and a line of narration; the viewer's director plays it and a headless browser records it.
// Here: the file format, its validator, the timing rule, and the director itself as a state machine with no page
// (given the file and the milliseconds played, it says what should be on screen). See viewer/src/director-view.ts
// for the part that drives the viewer. A shots file is written by a model: nothing in it is trusted.

/** Where a shot looks. */
export type ShotCamera =
  | { x: number; y: number; zoom: number }   // fixed: this map cell at the centre
  | { follow: number; zoom: number }         // keep a unit in the middle while it lives, trailing it on a spring (CameraSpring); where it was last, after
  | { fit: 'map' }                           // the whole map
  | { fit: { x: number; y: number; width: number; height: number } }; // these cells, as large as they fit
/** Where the camera stands round the point it looks at, in degrees. `yaw`: 0 looks north from the south, 90 looks
 *  east from the west (-180 to 180; default 0). `tilt`: how high above the ground (20 to 89; default 58). `turn`:
 *  how far it goes round over the length of the shot, from `yaw` (-360 to 360; default 0: it stays). */
export interface ShotAngle { yaw?: number; tilt?: number; turn?: number }
/** The angle of a shot that gives none: the viewer's own to start with (viewer/src/controller.ts). */
export const SHOT_ANGLE = { yaw: 0, tilt: 58 } as const;
export interface Shot {
  from: number;                // first tick shown
  to: number;                  // last tick shown, >= from
  speed: number;               // ticks per second, 1..400; 0 holds on `from` (a still)
  holdMs?: number;             // extra time on the last frame (or the still), at most 20000
  camera: ShotCamera;
  angle?: ShotAngle;           // where the camera stands; default from the south, 58 degrees up, still
  view?: 'truth' | number;     // whose sight the map is drawn in; default the truth
  select?: number;             // unit whose inspector is open
  narration: string;           // at most 400 characters; the caption for the length of the shot
  notes?: number[];            // ids of notes to show while the shot plays
  lines?: Line[];              // spoken commentary, one after another from the start of the shot; see Line
  card?: { faction: number };  // a lower-third card introducing a faction: its name, colour and model
  quote?: Quote;               // a faction's own words on a card over the picture, checked against the record
  callouts?: Callout[];        // short labels pinned to units or cells
  hud?: boolean;               // false hides the scoreboard for this shot
  outro?: Outro;               // the closing card: the result and what each side took from the match; it stays up at the end
}
/** The closing card of a cut, over its last shot: the result, and each side's takeaway in its own words from its
 *  debrief after the match (checked against the record, as a quote is). */
export interface Outro { takeaways: Takeaway[] }
export interface Takeaway { faction: number; text: string }
/** Words a faction's agent or program wrote, quoted exactly. `source` says where: "wake-up at tick 600",
 *  "message to Blue", "program raider". */
export interface Quote { faction: number; text: string; source: string }
/** A label on the picture, pinned to a unit (while it is on the map) or to a cell. */
export interface Callout { unit?: number; cell?: { x: number; y: number }; text: string }
/** One of the commentators who speak the lines of a cut. */
export interface CastMember {
  name: string;                // at most 40 characters; shown beside the caption
  role?: string;               // at most 80, e.g. "play-by-play"
  colour?: string;             // "#rrggbb", for the name
  voice?: string;              // the text-to-speech voice that speaks for them (an ElevenLabs voice id)
}
/** A line of spoken commentary. Lines of a shot are spoken in order from the start of the shot, and the shot lasts
 *  at least as long as they do. Words in square brackets are directions for the voice ("[laughs]") and are not shown. */
export interface Line {
  speaker: number;             // index into the file's cast
  text: string;                // at most 300 characters
  notes?: number[];            // ids of the notes it rests on
  ms?: number;                 // how long its audio runs, once voiced; an estimate from its length until then
  audio?: string;              // the file of its audio, once voiced: a plain file name ("s03-l01.mp3")
}
export interface ShotsFile {
  version: 1;
  replay: string;              // sha-256 hex of the uncompressed replay
  author: string;              // model name, or "hand"
  title: string;               // at most 100 characters
  shots: Shot[];               // played in order; ticks may jump backwards
  cast?: CastMember[];         // who speaks the shots' lines; needed when any shot has lines
}

export const SHOT_LIMITS = {
  title: 100, author: 100, narration: 400, holdMs: 20_000, speedMin: 1, speedMax: 400, zoomMin: 0.1, zoomMax: 8, yawMax: 180, tiltMin: 20, tiltMax: 89, turnMax: 360,
  /** Note ids on one shot. */
  notes: 32,
  /** The whole cut, title card included. */
  cutMs: 15 * 60 * 1000,
  /** No cut within `cutMs` can have more, as each shot takes at least `SHOT_MIN_MS`. */
  shots: 450,
  cast: 4, name: 40, role: 80, voice: 64, line: 300, lines: 16, lineMs: 60_000,
  quote: 280, source: 60, callouts: 4, callout: 40,
  /** A side's takeaway on the closing card. */
  takeaway: 200,
};
/** Spoken lines: a pause before the first, between two, and after the last; and, until a line is voiced, the time
 *  it is taken to need (a commentator speaks some 15 characters a second). */
export const LINE_TIMING = { leadMs: 300, gapMs: 250, tailMs: 400, msPerChar: 65, minMs: 900 };
/** A line as it is said and shown: without its directions in square brackets. */
export const spoken = (text: string): string => text.replace(/\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim();
/** How long a line is spoken for: its audio's length once voiced, an estimate until then. */
export function lineMs(line: Line): number { return line.ms ?? Math.max(LINE_TIMING.minMs, spoken(line.text).length * LINE_TIMING.msPerChar); }
/** When each of a shot's lines starts, in milliseconds from the start of the shot. */
export function lineStarts(shot: Shot): number[] {
  let at = LINE_TIMING.leadMs;
  return (shot.lines ?? []).map((l) => { const start = at; at += lineMs(l) + LINE_TIMING.gapMs; return start; });
}
/** How long a shot's lines take to say, pauses included: nothing for a shot without lines. */
export function talkMs(shot: Shot): number {
  const lines = shot.lines ?? [];
  return lines.length ? LINE_TIMING.leadMs + lines.reduce((sum, l) => sum + lineMs(l), 0) + LINE_TIMING.gapMs * (lines.length - 1) + LINE_TIMING.tailMs : 0;
}
/** Reading time: this long for each character of narration (or of the title), and never less than SHOT_MIN_MS. */
export const MS_PER_CHARACTER = 50, SHOT_MIN_MS = 2000;

const readMs = (text: string) => Math.max(SHOT_MIN_MS, text.length * MS_PER_CHARACTER);
/** How long a shot's ticks take to play: nothing for a still. */
export function playMs(shot: Shot): number { return shot.speed > 0 ? ((shot.to - shot.from + 1) / shot.speed) * 1000 : 0; }
/** How long a shot is on screen: its ticks at its speed, then its hold; and at least long enough to say its lines,
 *  or, for a shot without lines, to read its narration (a shot with lines shows them as its caption, not the narration). */
export function shotMs(shot: Shot): number { return Math.max(playMs(shot) + (shot.holdMs ?? 0), shot.lines?.length ? 0 : readMs(shot.narration), talkMs(shot)); }
/** How much longer than its speed says a moving shot's ticks may take, so that the picture keeps moving while its
 *  lines are said (or its narration read) instead of stopping on its last frame: half as long again at most, so the
 *  slowest it plays is two thirds of its speed. Time still left over after that is spent on the last frame. */
export const SLOW_MAX = 1.5;
/** The speed a shot's ticks play at, in ticks a second: its own; or, when the shot is on screen longer than its
 *  ticks and its hold take, slower, so that they fill that time, down to `speed / SLOW_MAX`. 0 for a still. The
 *  director plays by this, so the viewer and a recording slow a shot alike, and a shot is never made longer by it. */
export function playSpeed(shot: Shot): number {
  if (shot.speed <= 0) return 0;
  const play = playMs(shot), room = shotMs(shot) - (shot.holdMs ?? 0);
  return room <= play ? shot.speed : (shot.speed * play) / Math.min(room, play * SLOW_MAX);
}
/** How long the title card is up before the first shot: reading time, as for narration. Nothing without a title. */
export function titleMs(file: ShotsFile): number { return file.title.trim() ? readMs(file.title) : 0; }
/** When each shot starts, in milliseconds from the start of the cut (the title card comes first). */
export function shotStarts(file: ShotsFile): number[] {
  let at = titleMs(file);
  return file.shots.map((s) => { const start = at; at += shotMs(s); return start; });
}
/** The length of the whole cut: the title card and every shot. */
/** The shot that shows a tick: the first one whose stretch holds it, or else the first to start after it, or
 *  else the last shot. For a viewer that goes back to the cut from a moment of the match. */
export function shotAtTick(file: ShotsFile, tick: number): number {
  const holds = file.shots.findIndex((s) => s.from <= tick && tick <= s.to);
  if (holds >= 0) return holds;
  let best = -1;
  file.shots.forEach((s, i) => { if (s.from > tick && (best < 0 || s.from < file.shots[best]!.from)) best = i; });
  return best >= 0 ? best : Math.max(0, file.shots.length - 1);
}
export function cutMs(file: ShotsFile): number { return file.shots.reduce((sum, s) => sum + shotMs(s), titleMs(file)); }

// ---- the finale ----

/** Where and when a base fell on the last tick of a match: what a cut must end on, and give time to blow up. */
export interface Finale { tick: number; x: number; y: number }
/** The base that fell on the last tick of these ticks (as a replay has them), if one did: a match won by
 *  destroying a base ends on the tick the base falls. */
export function finaleOf(ticks: readonly { units: readonly (readonly number[])[]; ev: readonly { type: string; id?: number; x?: number; y?: number }[] }[]): Finale | null {
  const end = ticks.length - 1;
  if (end < 1) return null;
  // A base that falls is 'eliminated' (its faction with it), where it stood the tick before.
  for (const e of ticks[end].ev) {
    if ((e.type !== 'eliminated' && e.type !== 'died') || e.id === undefined) continue;
    const row = ticks[end - 1].units.find((r) => r[0] === e.id);
    if (row && row[1] === 1) return { tick: end, x: row[3], y: row[4] };
  }
  return null;
}
/** How long a cut stays on a fallen base once its last tick is reached, at the least, before the closing card or
 *  the end: long enough for the base to blow up and burn (viewer/src/fx.ts baseFall) and its sound to be heard. */
export const FINALE_MS = 4500;
/** How close the base sits to the finale's camera when the cut does not choose one. */
export const FINALE_CAMERA = { zoom: 2.2, tilt: 46 };
/** A camera that has the base at (x, y) well in the picture, not lost in the whole map. */
function near(camera: ShotCamera, x: number, y: number): boolean {
  if ('fit' in camera) {
    if (camera.fit === 'map') return false;
    const f = camera.fit;
    return Math.max(f.width, f.height) <= 26 && x >= f.x && y >= f.y && x < f.x + f.width && y < f.y + f.height;
  }
  return 'x' in camera && camera.zoom >= 1.2 && Math.hypot(camera.x - x, camera.y - y) <= 6 / Math.min(2, camera.zoom);
}

/**
 * The shots of a cut with time made, if it has too little, to watch the base fall: from the moment the cut reaches
 * the last tick, FINALE_MS on the base, before any closing card. Where the shots that reach it do not look at the
 * base for that long, a still of the last tick is put in after them (in their camera, if they were looking at it,
 * so that it runs on unbroken; else close on the base). A cut that never reaches the last tick gets the still at its end.
 */
export function withFinale(shots: readonly Shot[], finale: Finale): Shot[] {
  const end = finale.tick, out = [...shots];
  const still = (s: Shot) => s.from === end && (s.speed === 0 || s.to === end);
  let k = out.length;
  while (k > 0 && still(out[k - 1])) k--;
  const arrival = k > 0 && out[k - 1].to === end && out[k - 1].speed > 0 ? k - 1 : k;
  let watched = 0, i = arrival;
  for (; i < out.length; i++) {
    const s = out[i];
    if (s.outro || !near(s.camera, finale.x, finale.y)) break;
    const speed = playSpeed(s);
    watched += shotMs(s) - (i === arrival && speed > 0 ? ((end - s.from) / speed) * 1000 : 0);
  }
  if (watched >= FINALE_MS) return out;
  const before = i > arrival ? out[i - 1] : null, a = before?.angle;
  // After the shot that plays into the fall, whatever it looked at.
  if (i === arrival && arrival === k - 1) i++;
  const angle: ShotAngle = before ? { ...(a?.yaw !== undefined || a?.turn ? { yaw: (a?.yaw ?? SHOT_ANGLE.yaw) + (a?.turn ?? 0) } : {}), ...(a?.tilt !== undefined ? { tilt: a.tilt } : {}) } : { tilt: FINALE_CAMERA.tilt };
  const yaw = angle.yaw === undefined ? undefined : ((angle.yaw % 360) + 540) % 360 - 180;
  out.splice(i, 0, {
    from: end, to: end, speed: 0, holdMs: Math.round(FINALE_MS - watched),
    camera: before ? before.camera : { x: finale.x, y: finale.y, zoom: FINALE_CAMERA.zoom },
    ...(Object.keys(angle).length ? { angle: { ...angle, ...(yaw !== undefined ? { yaw } : {}) } } : {}),
    ...(before?.view !== undefined ? { view: before.view } : {}), ...(before?.hud === false ? { hud: false } : {}),
    narration: '',
  });
  return out;
}

// ---- validation ----

export type ShotsResult = { ok: true; file: ShotsFile; warnings: string[] } | { ok: false; errors: string[] };
type Fields = Record<string, unknown>;
const isObject = (v: unknown): v is Fields => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isIndex = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;
const minutes = (ms: number) => `${Math.floor(ms / 60000)} min ${Math.round((ms % 60000) / 1000)} s`;

/**
 * Check a shots file that has been parsed from JSON, and give back a clean copy: only the fields of the format,
 * every one within its bounds. One message for each fault, saying where it is. Fields that are not in the format
 * are dropped, with a warning each. `replay`: how many ticks and factions the replay has, when it is to hand, so
 * that ticks and views that are not in it are faults too; with its `finale` (`finaleOf`), the cut is given the time to
 * watch the base fall that it needs (`withFinale`), so that the cut played is the same wherever it is checked.
 */
export function validateShots(input: unknown, replay?: { length: number; factions: number; finale?: Finale | null }): ShotsResult {
  const errors: string[] = [], warnings: string[] = [];
  /** Warn of the fields of `o` that are not in `known`. */
  const extras = (o: Fields, known: string[], where: string) => {
    for (const k of Object.keys(o)) if (!known.includes(k)) warnings.push(`${where}: unknown field ${JSON.stringify(k.slice(0, 40))} dropped`);
  };
  const text = (v: unknown, where: string, max: number): string => {
    if (typeof v !== 'string') { errors.push(`${where}: must be a string`); return ''; }
    if (v.length > max) errors.push(`${where}: ${v.length} characters; at most ${max}`);
    return v;
  };
  if (!isObject(input)) return { ok: false, errors: ['a shots file must be a JSON object'] };
  extras(input, ['version', 'replay', 'author', 'title', 'shots', 'cast'], 'file');
  if (input.version !== 1) errors.push('version: must be 1');
  let replayName = '';
  if (typeof input.replay !== 'string' || !/^[0-9a-f]{64}$/i.test(input.replay)) errors.push('replay: must be the SHA-256 of the replay, as 64 hex digits');
  else replayName = input.replay.toLowerCase();
  const author = text(input.author, 'author', SHOT_LIMITS.author), title = text(input.title, 'title', SHOT_LIMITS.title);
  if (typeof input.author === 'string' && !author.trim()) errors.push('author: must not be empty (a model name, or "hand")');

  let cast: CastMember[] | undefined;
  if (input.cast !== undefined) {
    if (!Array.isArray(input.cast) || input.cast.length < 1 || input.cast.length > SHOT_LIMITS.cast) errors.push(`cast: must be a list of 1 to ${SHOT_LIMITS.cast} commentators`);
    else cast = input.cast.flatMap((raw: unknown, i: number) => {
      const where = `cast[${i}]`;
      if (!isObject(raw)) { errors.push(`${where}: must be an object`); return []; }
      extras(raw, ['name', 'role', 'colour', 'voice'], where);
      const name = text(raw.name, `${where}.name`, SHOT_LIMITS.name);
      if (typeof raw.name === 'string' && !name.trim()) errors.push(`${where}.name: must not be empty`);
      const role = raw.role === undefined ? undefined : text(raw.role, `${where}.role`, SHOT_LIMITS.role);
      if (raw.colour !== undefined && (typeof raw.colour !== 'string' || !/^#[0-9a-f]{6}$/i.test(raw.colour))) errors.push(`${where}.colour: must be a colour as "#rrggbb"`);
      if (raw.voice !== undefined && (typeof raw.voice !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(raw.voice))) errors.push(`${where}.voice: must be a voice id (letters, digits, "-" and "_")`);
      return [{ name, ...(role !== undefined ? { role } : {}), ...(typeof raw.colour === 'string' ? { colour: raw.colour.toLowerCase() } : {}), ...(typeof raw.voice === 'string' ? { voice: raw.voice } : {}) }];
    });
  }

  const shots: Shot[] = [];
  if (!Array.isArray(input.shots)) errors.push('shots: must be a list');
  else if (!input.shots.length) errors.push('shots: must have at least one shot');
  else if (input.shots.length > SHOT_LIMITS.shots) errors.push(`shots: ${input.shots.length} shots; at most ${SHOT_LIMITS.shots}`);
  else input.shots.forEach((raw: unknown, i: number) => {
    const where = `shots[${i}]`, before = errors.length;
    if (!isObject(raw)) { errors.push(`${where}: must be an object`); return; }
    extras(raw, ['from', 'to', 'speed', 'holdMs', 'camera', 'angle', 'view', 'select', 'narration', 'notes', 'lines', 'card', 'quote', 'callouts', 'hud', 'outro'], where);
    const { from, to, speed, holdMs, view, select, notes } = raw;
    const last = replay ? replay.length - 1 : Infinity;
    if (!isIndex(from)) errors.push(`${where}.from: must be a tick (a whole number, 0 or more)`);
    else if (from > last) errors.push(`${where}.from: tick ${from} is past the end of the replay (its last tick is ${last})`);
    if (!isIndex(to)) errors.push(`${where}.to: must be a tick (a whole number, 0 or more)`);
    else if (to > last) errors.push(`${where}.to: tick ${to} is past the end of the replay (its last tick is ${last})`);
    else if (isIndex(from) && to < from) errors.push(`${where}.to: tick ${to} is before from (${from}); to replay a moment, add another shot`);
    if (!isNumber(speed) || (speed !== 0 && (speed < SHOT_LIMITS.speedMin || speed > SHOT_LIMITS.speedMax))) errors.push(`${where}.speed: must be 0 (a still) or from ${SHOT_LIMITS.speedMin} to ${SHOT_LIMITS.speedMax} ticks a second`);
    else if (speed === 0 && to !== from && isIndex(from) && isIndex(to)) warnings.push(`${where}: speed 0 is a still on from (${from}); to (${to}) is not shown`);
    if (holdMs !== undefined && (!isNumber(holdMs) || holdMs < 0 || holdMs > SHOT_LIMITS.holdMs)) errors.push(`${where}.holdMs: must be from 0 to ${SHOT_LIMITS.holdMs}`);
    const camera = cameraOf(raw.camera, `${where}.camera`, errors, extras);
    let angle: ShotAngle | undefined;
    if (raw.angle !== undefined) {
      const a = raw.angle, L = SHOT_LIMITS;
      if (!isObject(a)) errors.push(`${where}.angle: must be {yaw, tilt, turn}, each optional, in degrees`);
      else {
        extras(a, ['yaw', 'tilt', 'turn'], `${where}.angle`);
        if (a.yaw !== undefined && (!isNumber(a.yaw) || Math.abs(a.yaw) > L.yawMax)) errors.push(`${where}.angle.yaw: must be from -${L.yawMax} to ${L.yawMax} degrees (0 looks north, 90 looks east)`);
        if (a.tilt !== undefined && (!isNumber(a.tilt) || a.tilt < L.tiltMin || a.tilt > L.tiltMax)) errors.push(`${where}.angle.tilt: must be from ${L.tiltMin} (low over the ground) to ${L.tiltMax} (straight down) degrees`);
        if (a.turn !== undefined && (!isNumber(a.turn) || Math.abs(a.turn) > L.turnMax)) errors.push(`${where}.angle.turn: must be from -${L.turnMax} to ${L.turnMax} degrees over the shot`);
        angle = { ...(a.yaw !== undefined ? { yaw: a.yaw as number } : {}), ...(a.tilt !== undefined ? { tilt: a.tilt as number } : {}), ...(a.turn !== undefined ? { turn: a.turn as number } : {}) };
      }
    }
    if (view !== undefined && view !== 'truth' && !isIndex(view)) errors.push(`${where}.view: must be "truth" or a faction's number`);
    else if (replay && typeof view === 'number' && view >= replay.factions) errors.push(`${where}.view: there is no faction ${view} (the replay has ${replay.factions})`);
    if (select !== undefined && !isIndex(select)) errors.push(`${where}.select: must be a unit's id`);
    const narration = text(raw.narration, `${where}.narration`, SHOT_LIMITS.narration);
    if (notes !== undefined) {
      if (!Array.isArray(notes) || !notes.every((n) => isIndex(n) && n >= 1)) errors.push(`${where}.notes: must be a list of note ids (whole numbers from 1)`);
      else if (notes.length > SHOT_LIMITS.notes) errors.push(`${where}.notes: ${notes.length} notes; at most ${SHOT_LIMITS.notes}`);
    }
    const lines = raw.lines === undefined ? undefined : linesOf(raw.lines, `${where}.lines`, cast, errors, extras, text);
    const faction = (v: unknown, at: string) => {
      if (!isIndex(v)) errors.push(`${at}: must be a faction's number`);
      else if (replay && v >= replay.factions) errors.push(`${at}: there is no faction ${v} (the replay has ${replay.factions})`);
    };
    let card: { faction: number } | undefined, quote: Quote | undefined, callouts: Callout[] | undefined, outro: Outro | undefined;
    if (raw.card !== undefined) {
      if (!isObject(raw.card)) errors.push(`${where}.card: must be {faction}`);
      else { extras(raw.card, ['faction'], `${where}.card`); faction(raw.card.faction, `${where}.card.faction`); card = { faction: raw.card.faction as number }; }
    }
    if (raw.quote !== undefined) {
      const q = raw.quote;
      if (!isObject(q)) errors.push(`${where}.quote: must be {faction, text, source}`);
      else {
        extras(q, ['faction', 'text', 'source'], `${where}.quote`);
        faction(q.faction, `${where}.quote.faction`);
        const said = text(q.text, `${where}.quote.text`, SHOT_LIMITS.quote), from = text(q.source, `${where}.quote.source`, SHOT_LIMITS.source);
        if (typeof q.text === 'string' && !said.trim()) errors.push(`${where}.quote.text: must not be empty`);
        quote = { faction: q.faction as number, text: said, source: from };
      }
    }
    if (raw.callouts !== undefined) {
      if (!Array.isArray(raw.callouts) || raw.callouts.length > SHOT_LIMITS.callouts) errors.push(`${where}.callouts: must be a list of at most ${SHOT_LIMITS.callouts}`);
      else callouts = raw.callouts.flatMap((c: unknown, j: number) => {
        const at = `${where}.callouts[${j}]`;
        if (!isObject(c)) { errors.push(`${at}: must be {unit or cell, text}`); return []; }
        extras(c, ['unit', 'cell', 'text'], at);
        const label = text(c.text, `${at}.text`, SHOT_LIMITS.callout);
        if (typeof c.text === 'string' && !label.trim()) errors.push(`${at}.text: must not be empty`);
        const hasUnit = c.unit !== undefined, hasCell = c.cell !== undefined;
        if (hasUnit === hasCell) { errors.push(`${at}: give a unit or a cell, not both`); return []; }
        if (hasUnit && !isIndex(c.unit)) { errors.push(`${at}.unit: must be a unit's id`); return []; }
        if (hasCell && (!isObject(c.cell) || !isIndex(c.cell.x) || !isIndex(c.cell.y))) { errors.push(`${at}.cell: must be {x, y}, a map cell`); return []; }
        return [hasUnit ? { unit: c.unit as number, text: label } : { cell: { x: (c.cell as Fields).x as number, y: (c.cell as Fields).y as number }, text: label }];
      });
    }
    if (raw.hud !== undefined && typeof raw.hud !== 'boolean') errors.push(`${where}.hud: must be true or false`);
    if (raw.outro !== undefined) {
      const o = raw.outro;
      if (!isObject(o) || !Array.isArray(o.takeaways) || o.takeaways.length > 8) errors.push(`${where}.outro: must be {takeaways: [{faction, text}]}, one for each side at most`);
      else {
        extras(o, ['takeaways'], `${where}.outro`);
        const seen = new Set<number>();
        outro = { takeaways: o.takeaways.flatMap((t: unknown, j: number) => {
          const at = `${where}.outro.takeaways[${j}]`;
          if (!isObject(t)) { errors.push(`${at}: must be {faction, text}`); return []; }
          extras(t, ['faction', 'text'], at);
          faction(t.faction, `${at}.faction`);
          if (seen.has(t.faction as number)) errors.push(`${at}.faction: faction ${t.faction} has a takeaway already`);
          seen.add(t.faction as number);
          const said = text(t.text, `${at}.text`, SHOT_LIMITS.takeaway);
          if (typeof t.text === 'string' && !said.trim()) errors.push(`${at}.text: must not be empty`);
          return [{ faction: t.faction as number, text: said }];
        }) };
      }
    }
    if (errors.length > before || !camera) return;
    shots.push({
      from: from as number, to: to as number, speed: speed as number, ...(holdMs !== undefined ? { holdMs: holdMs as number } : {}), camera, ...(angle ? { angle } : {}),
      ...(view !== undefined ? { view: view as 'truth' | number } : {}), ...(select !== undefined ? { select: select as number } : {}),
      narration, ...(notes !== undefined ? { notes: [...(notes as number[])] } : {}), ...(lines ? { lines } : {}),
      ...(card ? { card } : {}), ...(quote ? { quote } : {}), ...(callouts ? { callouts } : {}), ...(raw.hud === false ? { hud: false } : {}),
      ...(outro ? { outro } : {}),
    });
  });
  if (errors.length) return { ok: false, errors };
  // The base that fell at the end is given its time to blow up, whatever the cut's own shots did (`withFinale`).
  const played = replay?.finale ? withFinale(shots, replay.finale) : shots;
  const file: ShotsFile = { version: 1, replay: replayName, author, title, shots: played, ...(cast ? { cast } : {}) };
  const total = cutMs(file);
  if (total > SHOT_LIMITS.cutMs) return { ok: false, errors: [`the cut is ${minutes(total)} long; at most ${minutes(SHOT_LIMITS.cutMs)}`] };
  return { ok: true, file, warnings };
}

/** A clean copy of a shot's lines (with the faults added to `errors`). */
function linesOf(raw: unknown, where: string, cast: CastMember[] | undefined, errors: string[], extras: (o: Fields, known: string[], where: string) => void, text: (v: unknown, where: string, max: number) => string): Line[] {
  if (!Array.isArray(raw) || raw.length > SHOT_LIMITS.lines) { errors.push(`${where}: must be a list of at most ${SHOT_LIMITS.lines} lines`); return []; }
  return raw.flatMap((l: unknown, j: number) => {
    const at = `${where}[${j}]`;
    if (!isObject(l)) { errors.push(`${at}: must be an object`); return []; }
    extras(l, ['speaker', 'text', 'notes', 'ms', 'audio'], at);
    if (!isIndex(l.speaker)) errors.push(`${at}.speaker: must be a commentator's number in the cast (from 0)`);
    else if (!cast) errors.push(`${at}.speaker: the file has no cast, so no one can speak`);
    else if (l.speaker >= cast.length) errors.push(`${at}.speaker: there is no commentator ${l.speaker} (the cast has ${cast.length})`);
    const said = text(l.text, `${at}.text`, SHOT_LIMITS.line);
    if (typeof l.text === 'string' && !spoken(said)) errors.push(`${at}.text: has nothing to say`);
    if (l.notes !== undefined && (!Array.isArray(l.notes) || l.notes.length > SHOT_LIMITS.notes || !l.notes.every((n) => isIndex(n) && n >= 1))) errors.push(`${at}.notes: must be a list of note ids (whole numbers from 1)`);
    if (l.ms !== undefined && (!isNumber(l.ms) || l.ms <= 0 || l.ms > SHOT_LIMITS.lineMs)) errors.push(`${at}.ms: must be more than 0 and at most ${SHOT_LIMITS.lineMs}`);
    if (l.audio !== undefined && (typeof l.audio !== 'string' || !/^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,99}\.(mp3|wav|ogg|opus)$/.test(l.audio) || l.audio.includes('..'))) errors.push(`${at}.audio: must be a plain file name ending .mp3, .wav, .ogg or .opus`);
    return [{ speaker: l.speaker as number, text: said, ...(l.notes !== undefined ? { notes: [...(l.notes as number[])] } : {}), ...(l.ms !== undefined ? { ms: l.ms as number } : {}), ...(l.audio !== undefined ? { audio: l.audio as string } : {}) }];
  });
}

/** A clean copy of a camera, or null (with the faults added to `errors`). */
function cameraOf(c: unknown, where: string, errors: string[], extras: (o: Fields, known: string[], where: string) => void): ShotCamera | null {
  const before = errors.length;
  const zoom = (v: unknown) => {
    if (!isNumber(v) || v < SHOT_LIMITS.zoomMin || v > SHOT_LIMITS.zoomMax) errors.push(`${where}.zoom: must be from ${SHOT_LIMITS.zoomMin} to ${SHOT_LIMITS.zoomMax}`);
    return v as number;
  };
  if (!isObject(c)) { errors.push(`${where}: must be {x, y, zoom}, {follow, zoom}, {fit: "map"} or {fit: {x, y, width, height}}`); return null; }
  if ('fit' in c) {
    extras(c, ['fit'], where);
    const fit = c.fit;
    if (fit === 'map') return { fit: 'map' };
    if (!isObject(fit)) { errors.push(`${where}.fit: must be "map" or {x, y, width, height}`); return null; }
    extras(fit, ['x', 'y', 'width', 'height'], `${where}.fit`);
    const { x, y, width, height } = fit;
    if (!isNumber(x) || !isNumber(y)) errors.push(`${where}.fit: x and y must be numbers (a map cell)`);
    if (!isNumber(width) || !isNumber(height) || width <= 0 || height <= 0) errors.push(`${where}.fit: width and height must be more than 0 (in cells)`);
    return errors.length > before ? null : { fit: { x: x as number, y: y as number, width: width as number, height: height as number } };
  }
  if ('follow' in c) {
    extras(c, ['follow', 'zoom'], where);
    if (!isIndex(c.follow)) errors.push(`${where}.follow: must be a unit's id`);
    const z = zoom(c.zoom);
    return errors.length > before ? null : { follow: c.follow as number, zoom: z };
  }
  extras(c, ['x', 'y', 'zoom'], where);
  if (!isNumber(c.x) || !isNumber(c.y)) errors.push(`${where}: x and y must be numbers (a map cell)`);
  const z = zoom(c.zoom);
  return errors.length > before ? null : { x: c.x as number, y: c.y as number, zoom: z };
}

// ---- the camera ----

/**
 * How far to turn every shot's camera for this view, in degrees: a quarter turn when the view stands upright (a phone
 * held the way people hold one, or an upright video) and the map lies wide, so the map's long side runs up the
 * screen and fills it, rather than a thin strip across the middle; else none. The cut's own angles are kept, turned
 * with it.
 */
export function uprightTurn(view: { width: number; height: number }, map: { width: number; height: number }): number {
  return view.height > view.width * 1.15 && map.width > map.height * 1.15 ? 90 : 0;
}

/** How near an edge of the map a camera on a cell or a unit may look, as a share of the ground in view: at a quarter,
 *  at most a quarter of the picture is past the edge (a follow on a bot at the very edge was half void). */
export const EDGE_SLACK = 0.25;
/** The most whole-map shots a commentator may put in a cut: past the establishing shot and perhaps a closing one, every bot is a speck. */
export const WHOLE_MAP_SHOTS = 2;

/** The viewer's camera: the map position at the centre of the view, in cells (a cell's centre is at +0.5), and the zoom. */
export interface CameraAt { x: number; y: number; zoom: number }
/** How much of the map's width a whole-map shot on an upright view must keep in the picture: the rest, a sliver off
 *  each side, is given up so the map fills more of the tall frame (the bases stand well in from the edges). */
export const UPRIGHT_KEEP = 0.78;
/** The part of the map a fitted view leaves as margin, as the viewer's own Fit does. */
const FIT_MARGIN = 0.96;

/**
 * Turn a shot's camera into the viewer's. `viewport`: the size of the map's part of the page in pixels, and how
 * many pixels a cell is at zoom 1, and optionally its own rule for the zoom that fits so many cells. `unit`: where the followed unit is (its cell, with fraction while it moves),
 * or null if it is nowhere to be found, in which case the view is centred on the map.
 */
export function resolveCamera(camera: ShotCamera, viewport: { width: number; height: number; cell: number; fit?: (cols: number, rows: number) => number }, map: { width: number; height: number }, unit: { x: number; y: number } | null = null): CameraAt {
  const clamp = (zoom: number) => Math.max(SHOT_LIMITS.zoomMin, Math.min(SHOT_LIMITS.zoomMax, zoom));
  /** The zoom at which so many cells fit the view: the viewport's own answer if it has one (the viewer's map is seen
   *  at a tilt, so it knows better), or else as for a map seen flat from above. */
  const fit = (cols: number, rows: number) => (viewport.width <= 0 || viewport.height <= 0 ? 1
    : clamp(viewport.fit ? viewport.fit(cols, rows) : Math.min(viewport.width / (cols * viewport.cell), viewport.height / (rows * viewport.cell)) * FIT_MARGIN));
  /** Keep the view on the map: move the centre in from an edge so the ground fills most of the view (EDGE_SLACK). How much ground the view
   *  takes in is asked of the viewport's own fit where it has one (the square of cells that fits at this zoom, which
   *  holds however the camera is turned), or else reckoned as for a flat look from above by the narrower side of the
   *  view. Only a camera on a cell or a unit moves: a region was asked for as it is. A view wider than the map has void beside it wherever it stands, so it is left where it was asked. */
  const onMap = (x: number, y: number, zoom: number): CameraAt => {
    if (viewport.width <= 0 || viewport.height <= 0) return { x, y, zoom };
    let span = Math.min(viewport.width, viewport.height) / (viewport.cell * zoom);
    if (viewport.fit) {
      let lo = 0.5, hi = 4 * Math.max(map.width, map.height, span);
      for (let k = 0; k < 30; k++) { const mid = (lo + hi) / 2; if (viewport.fit(mid, mid) > zoom) lo = mid; else hi = mid; }
      span = lo;
    }
    const edge = span * EDGE_SLACK, keep = (v: number, size: number) => (span >= size ? v : Math.max(edge, Math.min(size - edge, v)));
    return { x: keep(x, map.width), y: keep(y, map.height), zoom };
  };
  if ('fit' in camera) {
    if (camera.fit === 'map') {
      // An upright view is taller than any map turned to it, so a map fitted whole leaves bands of void above and
      // below it: there, trim a little off whichever side runs across the view to fill more of the height.
      const upright = viewport.height > viewport.width * 1.15;
      const zoom = upright ? Math.max(fit(map.width * UPRIGHT_KEEP, map.height), fit(map.width, map.height * UPRIGHT_KEEP)) : fit(map.width, map.height);
      return { x: map.width / 2, y: map.height / 2, zoom };
    }
    const r = camera.fit;
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, zoom: fit(r.width, r.height) }; // a region asked for is on the map already
  }
  if ('follow' in camera) return unit ? onMap(unit.x + 0.5, unit.y + 0.5, clamp(camera.zoom)) : { x: map.width / 2, y: map.height / 2, zoom: clamp(camera.zoom) };
  return onMap(camera.x + 0.5, camera.y + 0.5, clamp(camera.zoom));
}

/** How far behind a followed unit the camera runs, in milliseconds of the cut (`CameraSpring`): a unit at a steady
 *  pace sits this much of its travel behind the middle of the view, and a stop, start or turn is eased over about
 *  twice it, so a unit that moves in fits and starts does not jerk the picture. */
export const FOLLOW_LAG_MS = 300;
/** A jump in the cut's clock longer than this is a seek, not a frame: the camera goes straight to where it should be. */
export const FOLLOW_JUMP_MS = 250;

/**
 * A camera that follows a moving point on a critically damped spring: it closes on the point as fast as it can
 * without overshooting, so a unit that stops, starts or turns is followed smoothly. It is stepped by the cut's
 * own clock, never the wall's, so a video rendered frame by frame comes out the same every time; and each step is
 * the spring's exact solution over that time (for a point that holds still meanwhile), so how the time is cut into
 * frames hardly matters.
 */
export class CameraSpring {
  private at: CameraAt | null = null;
  private vx = 0;
  private vy = 0;
  constructor(readonly lagMs = FOLLOW_LAG_MS) {}
  /** Stand at a place at rest: the first frame of a shot, a seek, or a camera that does not follow anything. */
  snap(to: CameraAt): CameraAt { this.at = { ...to }; this.vx = 0; this.vy = 0; return { ...to }; }
  /** Let `ms` of the cut pass while the camera closes on `to`. The zoom is taken as asked: a shot keeps one zoom. */
  step(to: CameraAt, ms: number): CameraAt {
    if (!this.at || !(ms >= 0) || ms > FOLLOW_JUMP_MS || this.lagMs <= 0) return this.snap(to);
    const w = 2000 / this.lagMs, t = ms / 1000, e = Math.exp(-w * t);
    const axis = (x: number, v: number, target: number): [number, number] => {
      const c1 = x - target, c2 = v + w * c1;
      return [target + (c1 + c2 * t) * e, (c2 - w * (c1 + c2 * t)) * e];
    };
    const [x, vx] = axis(this.at.x, this.vx, to.x), [y, vy] = axis(this.at.y, this.vy, to.y);
    this.at = { x, y, zoom: to.zoom };
    this.vx = vx; this.vy = vy;
    return { ...this.at };
  }
}

// ---- the director ----

/** What should be on screen at a moment of the cut. */
export interface DirectorState {
  /** The title card is up; a shot is on; or the cut has ended (its last frame stays). */
  phase: 'title' | 'shot' | 'done';
  /** Which shot, from 0: the first during the title card, the last once done. */
  shot: number;
  /** Milliseconds into the cut, and its whole length. */
  ms: number; total: number;
  /** Milliseconds into this shot, and its length. */
  shotMs: number; shotLength: number;
  /** The tick to show; `time` is the same with the fraction of the way to the next, for smooth movement. */
  tick: number; time: number;
  /** On the match's last tick (the director's `end`): for how many milliseconds the cut has stood on it without a
   *  break, so that what happens then (a base blowing up) plays on while the match itself is over. 0 elsewhere. */
  after: number;
  /** The shot's ticks are running: false on a still, during a hold, on the title card and at the end. */
  moving: boolean;
  /** The shot's ticks per second as it plays: its speed, or slower where its lines run long (see `playSpeed`); 0 for a still. */
  speed: number;
  camera: ShotCamera;
  /** Where the camera stands now, in degrees: a shot that turns is part of the way round. Yaw is kept to -180..180. */
  yaw: number; tilt: number;
  view: 'truth' | number;
  /** The unit whose inspector is open, or null. */
  select: number | null;
  /** The title to show as a card, or '' when no card is up. */
  title: string;
  /** The narration to show, or '' (as during the title card). In a shot with lines, the line being said, as shown. */
  caption: string;
  /** The line being said, if any: which (shot's line number), who says it, and their name and colour. */
  line: { index: number; speaker: number; name: string; colour: string | null } | null;
  /** Ids of the notes to show with this shot. */
  notes: number[];
  /** Graphics over the picture: the faction card, the quote card, the callouts, and whether the scoreboard is up. */
  card: { faction: number } | null; quote: Quote | null; callouts: Callout[]; hud: boolean;
  /** The closing card, from its shot on and after the end; null before. */
  outro: Outro | null;
  playing: boolean; done: boolean;
}

/**
 * Plays a cut, as a clock and nothing more: tell it how much time has passed (`advance`) and read `state`.
 * It starts paused at the beginning, on the title card if the file has a title.
 */
export class Director {
  /** When each shot starts, and how long the whole cut is, in milliseconds. */
  readonly starts: number[];
  /** The cut has a script (lines spoken by its cast): then the lines are its only words on screen, beside a quote; a
   *  shot left silent shows no narration, and the notes are left to the explorer, so the picture is not buried in text. */
  readonly scripted: boolean;
  readonly total: number;
  private ms = 0;
  private running = false;

  /** The match's last tick, where the cut keeps time after the ticks stop (`after`); null when not told. */
  readonly end: number | null;

  /** `file`: a validated shots file (see `validateShots`). `end`: the match's last tick. */
  constructor(readonly file: ShotsFile, opts: { end?: number } = {}) {
    this.end = opts.end ?? null;
    this.starts = shotStarts(file);
    this.scripted = file.shots.some((sh) => !!sh.lines?.length);
    this.total = cutMs(file);
  }

  get playing(): boolean { return this.running; }
  /** Play from where the cut stands; from the start, if it has ended. */
  play(): void { if (this.ms >= this.total) this.ms = 0; this.running = true; }
  pause(): void { this.running = false; }
  toggle(): void { if (this.running) this.pause(); else this.play(); }
  /** Go back to the start and play. */
  restart(): void { this.ms = 0; this.running = true; }
  /** Go to the start of a shot (the nearest there is, for a number out of range). Playing or paused, it stays so. */
  seek(shot: number): void { this.seekMs(this.starts[Math.max(0, Math.min(this.starts.length - 1, Math.round(shot) || 0))]); }
  /** Go to a moment of the cut, in milliseconds from its start. */
  seekMs(ms: number): void { this.ms = Math.max(0, Math.min(this.total, ms || 0)); }
  /** Time has passed: move on by so many milliseconds if playing, and stop at the end. Gives the new state. */
  advance(ms: number): DirectorState {
    if (this.running && ms > 0) {
      this.ms = Math.min(this.total, this.ms + ms);
      if (this.ms >= this.total) this.running = false;
    }
    return this.state;
  }
  get state(): DirectorState { return { ...this.at(this.ms), playing: this.running }; }

  /** What is on screen at a moment of the cut, whatever the director is doing now. */
  at(ms: number): DirectorState {
    const { shots, title } = this.file, total = this.total;
    const now = Math.max(0, Math.min(total, ms)), done = now >= total, onTitle = !done && now < this.starts[0];
    let i = shots.length - 1;
    while (i > 0 && this.starts[i] > now) i--;
    const shot = shots[i], length = shotMs(shot), into = onTitle ? 0 : Math.min(length, now - this.starts[i]);
    // Each tick is on for 1/speed seconds (slowed to fill a shot whose lines run long); the last one stays until the shot is over.
    const speed = playSpeed(shot), time = speed > 0 ? Math.min(shot.to, shot.from + (into * speed) / 1000) : shot.from;
    // A shot that turns goes round evenly over its whole length, hold and reading time included.
    const a = shot.angle ?? {}, yaw = (a.yaw ?? SHOT_ANGLE.yaw) + (a.turn ?? 0) * (length > 0 ? into / length : 0);
    // A line is on from its start until the next begins (or the shot ends), so the caption does not blink between lines.
    let line: DirectorState['line'] = null, caption = onTitle || this.scripted ? '' : shot.narration;
    if (!onTitle && !done && shot.lines?.length) {
      const starts = lineStarts(shot);
      let k = -1;
      while (k + 1 < starts.length && starts[k + 1] <= into) k++;
      const l = shot.lines[Math.max(0, k)], who = this.file.cast?.[l.speaker];
      line = k < 0 ? null : { index: k, speaker: l.speaker, name: who?.name ?? '', colour: who?.colour ?? null };
      caption = k < 0 ? '' : spoken(l.text);
    }
    return {
      yaw: ((yaw % 360) + 540) % 360 - 180, tilt: a.tilt ?? SHOT_ANGLE.tilt,
      phase: done ? 'done' : onTitle ? 'title' : 'shot', shot: i, ms: now, total, shotMs: into, shotLength: length,
      tick: Math.floor(time + 1e-9), time, after: onTitle ? 0 : this.after(i, now, time), moving: !onTitle && !done && time < shot.to, speed,
      camera: shot.camera, view: shot.view ?? 'truth', select: shot.select ?? null,
      card: onTitle || done ? null : shot.card ?? null, quote: onTitle || done ? null : shot.quote ?? null, callouts: onTitle || done ? [] : shot.callouts ?? [],
      hud: !onTitle && shot.hud !== false,
      outro: onTitle ? null : shot.outro ?? null,
      title: onTitle ? title : '', caption, line, notes: shot.notes && !this.scripted ? [...shot.notes] : [],
      playing: false, done,
    };
  }

  /** For how long the cut has been on the last tick, at `now` in shot `i` showing `time`: back to the moment it
   *  got there, through the shots before that were on it too. */
  private after(i: number, now: number, time: number): number {
    const end = this.end, shots = this.file.shots;
    if (end === null || time < end) return 0;
    /** When shot `k` gets to the last tick, from the start of the cut; null if it never shows it. */
    const reaches = (k: number): number | null => {
      const s = shots[k], speed = playSpeed(s);
      if (s.to !== end && !(speed === 0 && s.from === end)) return null;
      return this.starts[k] + (speed > 0 ? ((end - s.from) / speed) * 1000 : 0);
    };
    let at = reaches(i);
    if (at === null) return 0;
    for (let k = i - 1; k >= 0 && at === this.starts[k + 1]; k--) {
      const s = shots[k], from = reaches(k);
      // The shot before ended on the last tick too: it was on it from when it got there to its end.
      if (from === null || s.to !== end) break;
      at = from;
    }
    return Math.max(0, now - at);
  }
}
