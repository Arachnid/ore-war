// Checks run on a design when it is saved or its parts change: mistakes the compiler cannot see, between what the program
// asks for and what the parts can do. Each check reads the source text (comments left out), so it can be fooled by a
// name in a string; it only warns, and never stops a design being saved.
//
// Test match 3: Gemini's defenders compared distances with 9 (3 cells) on a 2-cell gun and missed every shot all match.
// Test match 4: GLM's base ran a program that never built anything, and its 400 ore sat unspent for 100 ticks.
import { PARTS, designStats, type Parts } from '../config';

/** The source without comments, so that a call named in one does not count. */
function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
}
const calls = (src: string, name: string) => new RegExp(`\\b${name}\\s*\\(`).test(src);

/** Warnings about a bot design: its program against its parts. */
export function botChecks(parts: Parts, source: string): string[] {
  const src = code(source), s = designStats(parts), out: string[] = [];
  const shoots = calls(src, 'fire') || calls(src, 'fireAt');
  if (shoots && !s.weaponRange && !calls(src, 'weaponRange')) out.push('it calls fire() but has no weapon (weapon 0): it will never shoot');
  if (shoots && s.weaponRange && !calls(src, 'weaponRange'))
    out.push(`it shoots but never calls weaponRange(): its gun reaches ${s.weaponRange} cells (dx*dx + dy*dy <= ${s.weaponRange * s.weaponRange}). A shot from further away does nothing; compare with weaponRange() rather than a number`);
  if (calls(src, 'mine') && !s.cargo) out.push('it calls mine() but has no cargo hold (cargo 0): it cannot carry what it mines');
  if (!s.txRange && (calls(src, 'transmit') || calls(src, 'radioCount')))
    out.push(`it uses the radio (${calls(src, 'transmit') ? 'transmit()' : 'radioCount()'}) but has no antenna (antenna 0): it can neither send nor hear`);
  if (calls(src, 'tow') && !s.hitch) out.push('it calls tow() but has no hitch (hitch 0): it cannot tow a wreck');
  if (calls(src, 'touchByte') && !calls(src, 'touchFaction') && !calls(src, 'touchFrom'))
    out.push('it reads touch packets without checking touchFaction() or touchFrom(): any unit beside it, an enemy included, can give it orders');
  // Power: what the plant keeps up once the battery is spent.
  const moves = calls(src, 'move') || calls(src, 'pathDir');
  if (moves && !s.moveEvery) out.push('it calls move() but has no drive (drive 0): it never moves by itself, only when another bot tows it');
  const drive = s.moveEvery ? 100 / s.moveEvery : 0;
  if (moves && s.moveEvery && drive >= 1.5 * s.plant && s.plant > 0) {
    const steps = Math.floor(s.battery / (100 - s.plant * s.moveEvery));
    out.push(`its plant (${s.plant} W) cannot keep its drive (a step every ${s.moveEvery} tick(s), ${Math.round(drive)} W) going: about ${Math.max(0, steps)} steps at full speed on a full battery, then a step every ${Math.ceil(100 / s.plant)} ticks`);
  }
  if (shoots && s.weaponRange && s.plant > 0) {
    const every = Math.ceil(s.weaponEnergy / s.plant);
    if (every >= 10) out.push(`each shot takes ${s.weaponEnergy} Wt: a full battery holds ${Math.floor(s.battery / s.weaponEnergy)} shot(s), then its plant (${s.plant} W) pays for one every ${every} ticks`);
  }
  if (s.steps < PARTS.cpu.steps[2] && /\bnew\s+(Array|Map|Set)\b|\+\s*['"`]|['"`]\s*\+/.test(src))
    out.push(`it builds arrays, maps or strings, which cost hundreds of steps each, on a cpu of ${s.steps} steps a tick: a tick that runs out of steps ends where it stands`);
  return out;
}

/** Warnings about a base program. */
export function baseChecks(source: string): string[] {
  const src = code(source), out: string[] = [];
  if (!['build', 'buildBot', 'buildBotWith'].some((b) => calls(src, b))) out.push('it never calls build(): the factory builds only what you queue yourself with queue_build, and nothing between your wake-ups');
  return out;
}
