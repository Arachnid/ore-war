// Working example designs. Agents get them in the system prompt and in their starting library;
// the scripted agent plays with them unchanged.
import type { Parts } from '../config';

export interface Example { name: string; kind: 'bot' | 'base'; parts: Parts | null; about: string; source: string }

/** Shared by every example that talks on the radio. Sixteen bits of payload, sixteen bits of tag. */
const SIGNING = `
// A word is 16 bits of payload and a 16-bit tag made from the payload, a shared key and the time.
// Anyone can hear it. Without KEY they cannot make a tag for a new payload, and an old word stops
// working after WINDOW ticks. Change KEY: every faction starts with this one.
const KEY: u32 = 0x5EED1234;
const WINDOW: i32 = 128;
const CH: i32 = 1;
function tag(payload: u32, epoch: i32): u32 {
  let h: u32 = (payload * 0x9E3779B1) ^ KEY ^ ((epoch as u32) * 0x85EBCA6B);
  h ^= h >> 15; h *= 0x2C1B3C6D; h ^= h >> 12; h *= 0x297A2D39; h ^= h >> 15;
  return h & 0xFFFF;
}
function sign(payload: u32): i32 { return ((payload << 16) | tag(payload, now() / WINDOW)) as i32; }
// The payload if the word is ours and fresh, else -1.
function verify(word: i32): i32 {
  const payload: u32 = (word as u32) >> 16;
  const t: u32 = (word as u32) & 0xFFFF;
  const e = now() / WINDOW;
  if (tag(payload, e) == t || (e > 0 && tag(payload, e - 1) == t)) return payload as i32;
  return -1;
}`;

const MOVING = `
let lastX: i32 = -1; let lastY: i32 = -1; let stuck: i32 = 0;
function near(x: i32, y: i32): bool { return abs(x - posX()) <= 1 && abs(y - posY()) <= 1; }
// N, E, S or W if (x,y) is the very next cell that way, else -1.
function nextTo(x: i32, y: i32): i32 {
  const dx = x - posX(), dy = y - posY();
  if (dx == 0 && dy == -1) return N;
  if (dx == 1 && dy == 0) return E;
  if (dx == 0 && dy == 1) return S;
  if (dx == -1 && dy == 0) return W;
  return -1;
}
// One step towards (x,y). pathDir ignores other bots, so sidestep at random when held up.
function go(x: i32, y: i32): void {
  if (posX() == lastX && posY() == lastY) stuck++; else stuck = 0;
  lastX = posX(); lastY = posY();
  if (stuck > 6) { stuck = 0; move(random() % 4); return; }
  const d = pathDir(x, y);
  if (d >= 0) move(d);
}`;

const MINER = `// Miner: finds the nearest deposit, fills its hold, carries it home, tops up its tank, repeats.
${MOVING}
let depX: i32 = -1; let depY: i32 = -1;   // the deposit being worked, remembered between ticks
let roamX: i32 = -1; let roamY: i32 = -1;

export function tick(): void {
  const bx = baseX(), by = baseY();
  if (bx < 0) return;
  let baseId = 0; let sawDeposit = false;
  const n = scan();
  for (let i = 0; i < n; i++) {
    const k = seenKind(i);
    if (k == BASE && seenFaction(i) == faction()) baseId = seenId(i);
    else if ((k == ORE || k == FUEL) && !sawDeposit) { sawDeposit = true; depX = seenX(i); depY = seenY(i); }
  }
  // The remembered deposit is in view but gone: forget it.
  if (!sawDeposit && depX >= 0 && abs(depX - posX()) <= 2 && abs(depY - posY()) <= 2) depX = -1;

  if (fuel() < 12 && cargoFuel() > 0) refuel(cargoFuel());
  const loaded = cargoOre() + cargoFuel();
  if (cargoFree() == 0 || fuel() < 25 || (loaded > 0 && depX < 0)) {
    if (near(bx, by) && baseId != 0) {
      if (cargoOre() > 0) transfer(baseId, ORE, cargoOre());
      else if (cargoFuel() > 0) transfer(baseId, FUEL, cargoFuel());
      refuel(1000);
    } else go(bx, by);
    return;
  }
  if (near(bx, by) && fuel() < 40) refuel(1000);
  if (depX >= 0) {
    const d = nextTo(depX, depY);
    if (d >= 0) mine(d); else go(depX, depY);
    return;
  }
  // Nothing known: roam to a random open cell.
  if (roamX < 0 || near(roamX, roamY) || terrain(roamX, roamY) != 0) { roamX = random() % mapW(); roamY = random() % mapH(); }
  go(roamX, roamY);
}`;

const RELAY = `// Relay: drives to the post in its per-bot data (two bytes: x, y), stays there, and repeats
// our signed words so they carry further. It also extends the linked view from the base.
${SIGNING}
${MOVING}
let lastPayload: i32 = -1; let lastAt: i32 = -1000;

export function tick(): void {
  listen(CH);
  if (initLen() >= 2) {
    const px = initByte(0), py = initByte(1);
    if (posX() != px || posY() != py) go(px, py);
  }
  for (let i = 0; i < radioCount(); i++) {
    const p = verify(radioWord(i));
    if (p < 0) continue;                                      // not ours, mixed, or stale
    if (p == lastPayload && now() - lastAt < 30) continue;     // already repeated: do not ping-pong
    lastPayload = p; lastAt = now();
    transmit(CH, sign(p as u32), 5);
    return;
  }
}`;

const RAIDER = `// Raider: heads for the far corner of the map, shoots any enemy it sees, and comes home for
// fuel, or when the base calls for help with a signed ALERT.
${SIGNING}
${MOVING}
const ALERT: i32 = 0xA1;
let alertUntil: i32 = 0;
let roamX: i32 = -1; let roamY: i32 = -1;

export function tick(): void {
  listen(CH);
  for (let i = 0; i < radioCount(); i++) {
    const p = verify(radioWord(i));
    if (p >= 0 && (p >> 8) == ALERT) alertUntil = now() + 150;
  }
  const bx = baseX(), by = baseY();
  let enemy = 0; let ex = 0; let ey = 0;
  const n = scan();
  for (let i = 0; i < n; i++) {
    const k = seenKind(i);
    if ((k == BOT || k == BASE) && seenFaction(i) != faction()) { enemy = seenId(i); ex = seenX(i); ey = seenY(i); break; }
  }
  if (bx >= 0 && fuel() < 45) {                    // keep enough to get home
    if (near(bx, by)) refuel(1000); else go(bx, by);
    if (enemy != 0) fire(enemy);
    return;
  }
  if (enemy != 0) {
    const dx = ex - posX(), dy = ey - posY();
    if (dx * dx + dy * dy <= 9) fire(enemy); else go(ex, ey);
    return;
  }
  if (bx >= 0 && now() < alertUntil) { if (!near(bx, by)) go(bx, by); return; }
  if (bx >= 0 && near(bx, by) && fuel() < 120) { refuel(1000); return; }
  let tx = mapW() - 1 - bx, ty = mapH() - 1 - by;
  if (bx < 0 || (abs(tx - posX()) <= 3 && abs(ty - posY()) <= 3) || roamX >= 0) {
    // Nothing at the far corner: wander.
    if (roamX < 0 || near(roamX, roamY) || terrain(roamX, roamY) != 0) { roamX = random() % mapW(); roamY = random() % mapH(); }
    tx = roamX; ty = roamY;
  }
  go(tx, ty);
}`;

const BASE = `// Base program: a signed beacon every 100 ticks, and a signed ALERT while an enemy is in sight.
${SIGNING}
const BEACON: u32 = 0xBE; const ALERT: u32 = 0xA1;
let seq: u32 = 0;

export function tick(): void {
  const t = now();
  if (t % 10 == 3) {
    const n = scan();
    for (let i = 0; i < n; i++) {
      if (seenKind(i) == BOT && seenFaction(i) != faction()) { seq = (seq + 1) & 0xFF; transmit(CH, sign((ALERT << 8) | seq), 10); return; }
    }
  }
  if (t % 100 == 50) { seq = (seq + 1) & 0xFF; transmit(CH, sign((BEACON << 8) | seq), 8); }
}`;

export const EXAMPLES: Example[] = [
  { name: 'miner', kind: 'bot', about: 'Gathers ore and fuel and brings them home.',
    parts: { drive: 1, tank: 1, solar: 0, armour: 0, weapon: 0, cargo: 2, hitch: 0, antenna: 1, sensor: 2, cpu: 1 }, source: MINER },
  { name: 'relay', kind: 'bot', about: 'Sits at a post and repeats signed words; extends the linked view. Per-bot data: [x, y].',
    parts: { drive: 1, tank: 1, solar: 1, armour: 0, weapon: 0, cargo: 0, hitch: 0, antenna: 2, sensor: 1, cpu: 1 }, source: RELAY },
  { name: 'raider', kind: 'bot', about: 'Armed. Attacks what it sees; returns for fuel or on a signed alert.',
    parts: { drive: 2, tank: 2, solar: 0, armour: 2, weapon: 2, cargo: 0, hitch: 0, antenna: 1, sensor: 2, cpu: 1 }, source: RAIDER },
  { name: 'base', kind: 'base', about: 'Base program: signed beacon and enemy alert.', parts: null, source: BASE },
];
