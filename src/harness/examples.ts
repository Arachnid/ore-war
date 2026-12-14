// Working example designs. Agents get them in the system prompt and in their starting library;
// the scripted agent plays with them unchanged.
import type { Parts } from '../config';

export interface Example { name: string; kind: 'bot' | 'base'; parts: Parts | null; about: string; source: string; /** A base program's blueprint slots (see SavedDesign.slots). */ slots?: string[] }

/** Shared by every example that talks on the radio. Sixteen bits of payload, sixteen bits of tag. */
const SIGNING = `
// A word is 16 bits of payload and a 16-bit tag made from the payload, a shared key and the time.
// Anyone can hear it. Without KEY they cannot make a tag for a new payload, and an old word stops
// working after WINDOW ticks. Change KEY: every faction starts with this one.
const KEY: u32 = 0x5EED1234;
const WINDOW: i32 = 128;
// Each faction talks on a channel of its own, picked from its number, so two sides running this code never send on
// the same channel: words sent on one channel in the same tick garble for everyone. Anyone can still tune in to it.
const CH: i32 = 1 + faction() % 7;    // channels 1 to 7: faction 0 on 1, faction 1 on 2, and so on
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

/** Shared by the bots that attack: where the enemy base is, as last known. Needs SIGNING and MOVING. */
const TARGET = `
// The enemy base as last known. Your base program says where it is on the radio (a signed word whose payload is
// x * 128 + y: below 0x4000, so it is never taken for ALERT or another call), and a bot that sees a base itself
// says so the same way. A target reached with no base in sight is struck off, and not taken again when it is heard.
// With nothing known yet, the first guess is the point opposite your own base (right on a mirror map, often wrong on
// a random one, where bases hide among outposts); once that is struck off, search the map.
let tgtX: i32 = -1; let tgtY: i32 = -1; let offX: i32 = -1; let offY: i32 = -1;
let roamX: i32 = -1; let roamY: i32 = -1; let guessed = false;
function heard(p: i32): void {
  if ((p < 0) | (p >= 0x4000)) return;
  const x = p >> 7, y = p & 127;
  if ((x != offX) | (y != offY)) { tgtX = x; tgtY = y; }
}
function spotted(x: i32, y: i32): void {
  if ((x == tgtX) & (y == tgtY)) return;
  tgtX = x; tgtY = y;
  transmit(CH, sign(((x << 7) | y) as u32));
}
// One step towards the target, or on the search.
function hunt(): void {
  if (!guessed && tgtX < 0 && baseX() >= 0) { guessed = true; tgtX = mapW() - 1 - baseX(); tgtY = mapH() - 1 - baseY(); }
  if (tgtX >= 0 && within(tgtX, tgtY, 2)) { offX = tgtX; offY = tgtY; tgtX = -1; tgtY = -1; }   // no base here (scan would have said)
  if (tgtX >= 0) { go(tgtX, tgtY); return; }
  if (roamX < 0 || near(roamX, roamY) || closed(roamX, roamY)) {
    // Ground not yet seen and far from home first, since bases do not start next door: the best of a few random
    // picks, each made as the home view sees the map (a map on its side is mapH() wide).
    const side = (quarter() & 1) == 1, w = side ? mapH() : mapW(), h = side ? mapW() : mapH();
    const q = quarter() * 4, bx = baseX(), by = baseY();
    let best = -1;
    for (let k = 0; k < 4; k++) {
      const dx = 2 * (random() % w) - (w - 1), dy = 2 * (random() % h) - (h - 1);
      const x = (mapW() - 1 + TURN[q] * dx + TURN[q + 1] * dy) / 2, y = (mapH() - 1 + TURN[q + 2] * dx + TURN[q + 3] * dy) / 2;
      const t = terrain(x, y);
      if ((t != 0) & (t != UNKNOWN)) continue;
      const score = max(abs(x - bx), abs(y - by)) + (t == UNKNOWN ? 256 : 0);
      if (score > best) { best = score; roamX = x; roamY = y; }
    }
  }
  go(roamX, roamY);
}`;

/** Shared by base programs: tell the attackers where the nearest known enemy base is. Needs SIGNING. */
const POINT = `
// Every 50 ticks, the nearest enemy base your side knows of (enemies() lists bases first), for the attackers (TARGET).
function point(): void {
  const n = enemies();
  if (n > 0 && enemyKind(0) == BASE) transmit(CH, sign(((enemyX(0) << 7) | enemyY(0)) as u32));
}`;

const MOVING = `
let lastX: i32 = -1; let lastY: i32 = -1; let stuck: i32 = 0;
// Within r cells both ways. Written without && so that it costs the same steps however the map is turned.
function within(x: i32, y: i32, r: i32): bool { return max(abs(x - posX()), abs(y - posY())) <= r; }
function near(x: i32, y: i32): bool { return within(x, y, 1); }
function onMap(x: i32, y: i32): bool { return (x >= 0) & (y >= 0) & (x < mapW()) & (y < mapH()); }
// N, E, S or W if (x,y) is the very next cell that way, else -1. Worked out rather than asked in turn, so that it
// costs the same steps whichever way the cell lies.
function nextTo(x: i32, y: i32): i32 {
  const dx = x - posX(), dy = y - posY();
  if (abs(dx) + abs(dy) != 1) return -1;
  return dx * dx * (2 - dx) + dy * dy * (1 + dy);           // (0,-1) N, (1,0) E, (0,1) S, (-1,0) W
}
// A cell known to be no place to go. Ground not yet seen is worth a look.
function closed(x: i32, y: i32): bool { const t = terrain(x, y); return t != 0 && t != UNKNOWN; }
// Random choices are made as if facing the middle of the map from home, so that two bases a half or quarter turn
// apart on a symmetric map make mirror-image choices. quarter() is how far the map is turned from where a base in
// the north-west corner stands; turnX/turnY turn an offset (dx,dy) from that view to the real map. All of it costs
// the same steps from every corner: a bot short of steps must not run out at a different point in a turned match.
const TURN: StaticArray<i32> = [1, 0, 0, 1, 0, -1, 1, 0, -1, 0, 0, -1, 0, 1, -1, 0];
function quarter(): i32 {
  const east = (mapW() - 1 - 2 * baseX() < 0) as i32, south = (mapH() - 1 - 2 * baseY() < 0) as i32;
  return (east ^ south) | (south << 1);
}
function turnX(dx: i32, dy: i32): i32 { const k = quarter() * 4; return TURN[k] * dx + TURN[k + 1] * dy; }
function turnY(dx: i32, dy: i32): i32 { const k = quarter() * 4; return TURN[k + 2] * dx + TURN[k + 3] * dy; }
// An armed bot cuts its way through a thin belt of trees (two deep at most) that stands in front of it on the
// straight way to somewhere still far off, when the shortest way it knows goes round. A tree takes several shots, and
// more while the battery refills; after CHOP_FOR ticks in one place it gives up, goes round, and cuts nothing more
// for a while. Not for a bot with no
// gun: fireAt does nothing for it and it simply moves on. Mirror-fair: a target as far one way as the other is never
// cut towards, since which way is "straight" would then depend on how the map is turned.
const CHOP_FOR: i32 = 90; const CHOP_REST: i32 = 300;
let chopping: i32 = 0; let noChopUntil: i32 = 0;
function chop(x: i32, y: i32, d: i32): bool {
  const dx = x - posX(), dy = y - posY(), ax = abs(dx), ay = abs(dy);
  if (chopping > CHOP_FOR) { chopping = 0; noChopUntil = now() + CHOP_REST; }
  const reach = weaponRange();
  if ((reach == 0) | (ax == ay) | (ax + ay < 6) | (now() < noChopUntil)) return false;
  const sx = ax > ay ? (dx > 0 ? 1 : -1) : 0, sy = ax > ay ? 0 : (dy > 0 ? 1 : -1);
  if (d == sx * sx * (2 - sx) + sy * sy * (1 + sy)) return false;   // the way is already straight on
  // The first tree on the straight way, with only open ground before it and within the gun's reach (weaponRange()), so
  // that the trees already cut need not be walked into. Then open ground again just behind it, or one tree on; ground
  // not yet seen counts, since nobody can see through a tree (and CHOP_FOR ends the try if the belt was thicker).
  let k = 1;
  while (k < reach && terrain(posX() + k * sx, posY() + k * sy) == 0) k++;
  if (terrain(posX() + k * sx, posY() + k * sy) != FOREST) return false;
  let thin = false;
  for (let j = k + 1; j <= k + 2; j++) {
    const t = terrain(posX() + j * sx, posY() + j * sy);
    if (t == FOREST) continue;
    thin = (t == 0) | (t == UNKNOWN);
    break;
  }
  if (!thin || fireAt(posX() + k * sx, posY() + k * sy) != 1) return false;
  chopping++;
  return true;
}
// One step towards (x,y). pathDir goes round a bot right beside it when that is short and friends pass each other,
// but an enemy, or a crowd, can still hold it up: then sidestep at random.
function go(x: i32, y: i32): void {
  if (posX() == lastX & posY() == lastY) stuck++; else { stuck = 0; chopping = 0; }
  lastX = posX(); lastY = posY();
  if (stuck > 6) { stuck = 0; move((random() % 4 + quarter()) % 4); return; }
  const d = pathDir(x, y);
  if (chop(x, y, d)) { stuck = 0; return; }   // standing still to cut is not being stuck
  if (d >= 0) move(d);
}`;

const MINER = `// Miner: works a deposit, carries the load home, repeats. It remembers the nearest ore and the
// nearest crystal it has seen. Every fourth load is crystal, and every load while the base
// signals that its crystal store is short of what the next build takes.
${SIGNING}
${MOVING}
const NEED_CRYSTAL: i32 = 0xC0;
const CALL: i32 = 12;
let want: i32 = ORE; let wantUntil: i32 = 0;
let oreX: i32 = -1; let oreY: i32 = -1; let cryX: i32 = -1; let cryY: i32 = -1;
let roamX: i32 = -1; let roamY: i32 = -1; let roamCry: bool = false;
let loads: i32 = 0;

export function tick(): void {
  const bx = baseX(), by = baseY();
  if (bx < 0) return;
  listen(CH);
  for (let i = 0; i < radioCount(); i++) {
    const p = verify(radioWord(i));
    // Radio reaches the whole map: only miners within CALL of home answer, so the far ones keep the ore coming.
    if (p >= 0 && (p >> 8) == NEED_CRYSTAL && within(bx, by, CALL)) { want = CRYSTAL; wantUntil = now() + 300; }
  }
  if (now() > wantUntil) want = ORE;

  let baseId = 0; let sawOre = false; let sawCry = false;
  const n = scan();
  for (let i = 0; i < n; i++) {                       // nearest first
    const k = seenKind(i);
    if (k == BASE && seenFaction(i) == faction()) baseId = seenId(i);
    else if (k == ORE && !sawOre) { sawOre = true; oreX = seenX(i); oreY = seenY(i); }
    else if (k == CRYSTAL && !sawCry) { sawCry = true; cryX = seenX(i); cryY = seenY(i); }
  }
  // A remembered deposit that should be in view and is not has been mined out.
  if (!sawOre && oreX >= 0 && within(oreX, oreY, 2)) oreX = -1;
  if (!sawCry && cryX >= 0 && within(cryX, cryY, 2)) cryX = -1;

  const home = near(bx, by);
  // Crystal when called for and on every fourth load; a load once begun is finished. Ore the rest of the time.
  const getCry = cargoOre() == 0 && cryX >= 0 && (want == CRYSTAL || loads % 4 == 3 || cargoCrystal() > 0);
  const tx = getCry ? cryX : oreX, ty = getCry ? cryY : oreY;
  const loaded = cargoOre() + cargoCrystal();
  if (cargoFree() == 0 || (loaded > 0 && tx < 0)) {
    if (home && baseId != 0) {
      if (cargoOre() > 0) transfer(baseId, ORE, cargoOre());
      else transfer(baseId, CRYSTAL, cargoCrystal());
      if (cargoOre() == 0 || cargoCrystal() == 0) loads++;
    } else go(bx, by);
    return;
  }
  // The base calls for crystal and none is known yet (a miner sees only what passes its own sensor): look for it.
  const seekCry = loaded == 0 && cryX < 0 && want == CRYSTAL;
  if (tx >= 0 && !seekCry) {
    const d = nextTo(tx, ty);
    if (d >= 0) mine(d); else go(tx, ty);
    return;
  }
  // Nothing known: look around, not too far from home; for crystal, around the middle of the map, where it mostly
  // lies. A spot off the map is given up as soon as it is picked, the same way on every side of the map.
  if (!onMap(roamX, roamY) || near(roamX, roamY) || closed(roamX, roamY) || roamCry != seekCry) {
    roamCry = seekCry;
    const span = seekCry ? 7 : 15;
    const dx = random() % (2 * span + 1) - span, dy = random() % (2 * span + 1) - span;
    const cx = seekCry ? mapW() >> 1 : bx, cy = seekCry ? mapH() >> 1 : by;
    roamX = cx + turnX(dx, dy); roamY = cy + turnY(dx, dy);
  }
  go(roamX, roamY);
}`;

const RELAY = `// Lookout (still called relay): drives to the post its base gives it by touch (two bytes: x, y) and
// keeps watch there. It has an antenna, so it is linked: what it sees is in your view, wherever it stands.
${MOVING}
let postX: i32 = -1; let postY: i32 = -1;

// A touch packet can be read only on the tick it arrives, so the post is copied into variables. Any unit standing
// next to this one can send it a packet, an enemy included, so only one from our own side counts: the game answers
// touchFaction() truthfully (and touchFrom(), the sender's id, to tell the base from a bot of ours). Docked again,
// it takes a new post the same way (touch_send).
function orders(): void {
  for (let i = 0; i < touchCount(); i++) {
    if (touchFaction(i) == faction() && touchLen(i) >= 2) { postX = touchByte(i, 0); postY = touchByte(i, 1); }
  }
}

export function tick(): void {
  orders();
  if (postX >= 0 && (posX() != postX | posY() != postY)) go(postX, postY);
}`;

const RAIDER = `// Raider: heads for the enemy base as last known (or searches for it), shoots any enemy it sees, and comes
// home when the base calls for help with a signed ALERT while it is near enough to help. Its plant makes less
// than moving and shooting together take, so after the first few shots it fires as fast as the
// plant recharges it.
${SIGNING}
${MOVING}
${TARGET}
const ALERT: i32 = 0xA1;
const HELP: i32 = 10; // radio reaches the whole map: only raiders this close to home answer an ALERT
let alertUntil: i32 = 0;

export function tick(): void {
  listen(CH);
  const bx = baseX(), by = baseY();
  for (let i = 0; i < radioCount(); i++) {
    const p = verify(radioWord(i));
    if (p >= 0 && (p >> 8) == ALERT && bx >= 0 && within(bx, by, HELP)) alertUntil = now() + 150;
    heard(p);
  }
  let enemy = 0; let ex = 0; let ey = 0;
  const n = scan();
  for (let i = 0; i < n; i++) {
    const k = seenKind(i);
    if (k == BASE && seenFaction(i) != faction()) spotted(seenX(i), seenY(i));
    if (enemy == 0 && (k == BOT || k == BASE) && seenFaction(i) != faction()) { enemy = seenId(i); ex = seenX(i); ey = seenY(i); }
  }
  if (enemy != 0) {
    const dx = ex - posX(), dy = ey - posY(), r = weaponRange();
    if (dx * dx + dy * dy <= r * r) fire(enemy); else go(ex, ey);
    return;
  }
  if (bx >= 0 && now() < alertUntil) { if (!near(bx, by)) go(bx, by); return; }
  hunt();
}`;

const BASE = `// Base program: a signed beacon every 100 ticks, a signed ALERT while an enemy bot is in sight, where the enemy
// base is (for raiders and fighters), and the base's gun.
${SIGNING}
${POINT}
const BEACON: u32 = 0xBE; const ALERT: u32 = 0xA1;
let seq: u32 = 0;
function say(op: u32): void { seq = (seq + 1) & 0xFF; transmit(CH, sign((op << 8) | seq)); }

// The base's gun: shoot the nearest enemy bot in range (scan() lists the nearest first). It reloads between shots,
// and fire() is refused (0) while it does, so trying every few ticks costs only the scan.
function guard(): void {
  const r = weaponRange();
  if (r == 0) return;
  const n = scan();
  for (let i = 0; i < n; i++) {
    if (seenKind(i) != BOT || seenFaction(i) == faction()) continue;
    const dx = seenX(i) - posX(), dy = seenY(i) - posY();
    if (dx * dx + dy * dy <= r * r) fire(seenId(i));
    return;                                                    // the nearest enemy bot is out of range, so are the rest
  }
}

export function tick(): void {
  const t = now();
  if (t % 5 == 1) guard();
  if (t % 10 == 3) {
    const n = scan();
    for (let i = 0; i < n; i++) {
      if (seenKind(i) == BOT && seenFaction(i) != faction()) { say(ALERT); return; }
    }
  }
  if (t % 100 == 50) say(BEACON);
  if (t % 50 == 35) point();
}`;

const FOREMAN = `// Foreman: a base program that runs the factory itself, so the faction keeps building with nobody awake.
// It expects the blueprints miner, relay, raider and, optionally, heavy in that order (slots 0 to 3): two miners
// to start, two more as ore comes in, then raiders, and another miner now and then to make up losses. Raiders need
// only ore. When the store holds the crystal for a heavy (the crystal-armed raider), it builds one of those instead,
// and from tick 800 on, short of crystal, it calls NEED_CRYSTAL every 300 ticks, which sends the miners near home out
// to fetch some. Crystal lies away from home, so a call is a trip onto contested ground.
// It also does everything the plain base program does on the radio, and fires the base's gun.
${SIGNING}
${POINT}
const BEACON: u32 = 0xBE; const ALERT: u32 = 0xA1; const NEED_CRYSTAL: u32 = 0xC0;
const MINER: i32 = 0; const RAIDER: i32 = 2; const HEAVY: i32 = 3;
const CRYSTAL_FROM: i32 = 800;        // the tick from which it sends miners for crystal: raiders first, upgrades later
let seq: u32 = 0;
let miners: i32 = 0; let raiders: i32 = 0; let lastMiner: i32 = 0;
function say(op: u32): void { seq = (seq + 1) & 0xFF; transmit(CH, sign((op << 8) | seq)); }

function factory(): void {
  if (queueLen() > 0 || blueprints() <= RAIDER) return;       // one build at a time; no blueprints, no factory
  const ore = cargoOre();
  if (miners < 4 || now() - lastMiner > 1500) {
    if (ore >= blueprintCost(MINER) && buildBot(MINER) == 1) { miners++; lastMiner = now(); }
    return;
  }
  // The heavy when the crystal is there for it; a raider otherwise.
  const kind = blueprints() > HEAVY && crystal() >= blueprintCrystal(HEAVY) ? HEAVY : RAIDER;
  if (ore >= blueprintCost(kind) && crystal() >= blueprintCrystal(kind) && buildBot(kind) == 1) raiders++;
}

// The base's gun: shoot the nearest enemy bot in range (scan() lists the nearest first). It reloads between shots,
// and fire() is refused (0) while it does, so trying every few ticks costs only the scan.
function guard(): void {
  const r = weaponRange();
  if (r == 0) return;
  const n = scan();
  for (let i = 0; i < n; i++) {
    if (seenKind(i) != BOT || seenFaction(i) == faction()) continue;
    const dx = seenX(i) - posX(), dy = seenY(i) - posY();
    if (dx * dx + dy * dy <= r * r) fire(seenId(i));
    return;                                                    // the nearest enemy bot is out of range, so are the rest
  }
}

export function tick(): void {
  const t = now();
  if (t % 5 == 1) guard();
  if (t % 5 == 0) factory();
  if (t % 10 == 3) {
    const n = scan();
    for (let i = 0; i < n; i++) {
      if (seenKind(i) == BOT && seenFaction(i) != faction()) { say(ALERT); return; }
    }
  }
  // Later on, with no crystal for a heavy: miners near home that hear this fetch crystal instead of ore for a while.
  // Each faction also calls at its own time, so even two foremen left on one channel would not cancel each other.
  if (t >= CRYSTAL_FROM && t % 300 == 20 + 40 * (faction() & 3) && blueprints() > HEAVY && crystal() < blueprintCrystal(HEAVY)) { say(NEED_CRYSTAL); return; }
  if (t % 100 == 50) say(BEACON);
  if (t % 50 == 35) point();
}`;

const FIGHTER = `// Fighter: the bot of a rush. It drives to the enemy base as last known (TARGET: your base program says where,
// and fighters that see it say so too), searches the map while none is known, and shoots what it meets: the base
// first, then the nearest bot. It never comes home. Its plant covers the drive; shots come out of the battery, then
// as fast as the plant refills it.
${SIGNING}
${MOVING}
${TARGET}

export function tick(): void {
  listen(CH);
  for (let i = 0; i < radioCount(); i++) heard(verify(radioWord(i)));
  let shoot = 0; let botShot = false; let baseSeen = false; let ex = 0; let ey = 0;
  const n = scan();
  for (let i = 0; i < n; i++) {                       // nearest first
    const k = seenKind(i);
    if ((k != BOT && k != BASE) || seenFaction(i) == faction()) continue;
    const dx = seenX(i) - posX(), dy = seenY(i) - posY();
    const r = weaponRange(), inRange = dx * dx + dy * dy <= r * r;
    if (k == BASE) { baseSeen = true; ex = seenX(i); ey = seenY(i); if (inRange && shoot == 0) shoot = seenId(i); }
    else if (inRange && !botShot) { botShot = true; shoot = seenId(i); }
  }
  if (baseSeen) spotted(ex, ey);
  if (shoot != 0) { fire(shoot); return; }
  if (baseSeen) { go(ex, ey); return; }
  hunt();
}`;

const RUSHER = `// Rusher: a base program that plays a rush with nobody awake. It expects the blueprints miner, fighter in that
// order (slots 0, 1): two miners, then a fighter every time the stores can pay for one, and another miner
// whenever ore stops coming in. The fighters go for the enemy base as last known, which this program tells them on
// the radio (POINT). Given a fighter that takes crystal, it calls NEED_CRYSTAL while short of it, which the miners
// answer by fetching crystal.
${SIGNING}
${POINT}
const BEACON: u32 = 0xBE; const NEED_CRYSTAL: u32 = 0xC0;
const MINER: i32 = 0; const FIGHTER: i32 = 1;
const STALL: i32 = 240;               // ticks with no ore coming in before the miners are taken for lost
let seq: u32 = 0;
let miners: i32 = 0; let fighters: i32 = 0;
let lastOre: i32 = 0; let lastGain: i32 = 0;
function say(op: u32): void { seq = (seq + 1) & 0xFF; transmit(CH, sign((op << 8) | seq)); }

function factory(): void {
  const ore = cargoOre();
  if (ore > lastOre) lastGain = now();                         // a miner has just unloaded
  lastOre = ore;
  if (queueLen() > 0 || blueprints() <= FIGHTER) return;      // one build at a time; no blueprints, no factory
  const quiet = now() - lastGain > STALL;
  if (miners < 2 || quiet) {
    // No ore has come in for a while: the miners are lost, and a rush with no income is over. Build another.
    if (ore >= blueprintCost(MINER) && buildBot(MINER) == 1) { miners++; lastGain = now(); }
    return;
  }
  // The last of the ore is kept for a miner unless ore is still coming in.
  const spare = ore - blueprintCost(FIGHTER);
  if (spare >= 0 && (spare >= blueprintCost(MINER) || now() - lastGain < STALL / 2) && crystal() >= blueprintCrystal(FIGHTER) && buildBot(FIGHTER) == 1) fighters++;
}

// The base's gun: shoot the nearest enemy bot in range (scan() lists the nearest first). It reloads between shots,
// and fire() is refused (0) while it does, so trying every few ticks costs only the scan.
function guard(): void {
  const r = weaponRange();
  if (r == 0) return;
  const n = scan();
  for (let i = 0; i < n; i++) {
    if (seenKind(i) != BOT || seenFaction(i) == faction()) continue;
    const dx = seenX(i) - posX(), dy = seenY(i) - posY();
    if (dx * dx + dy * dy <= r * r) fire(seenId(i));
    return;                                                    // the nearest enemy bot is out of range, so are the rest
  }
}

export function tick(): void {
  const t = now();
  if (t % 5 == 1) guard();
  if (t % 5 == 0) factory();
  if (t % 60 == 20 && blueprints() > FIGHTER && cargoOre() >= blueprintCost(FIGHTER) && crystal() < blueprintCrystal(FIGHTER)) { say(NEED_CRYSTAL); return; }
  if (t % 100 == 50) say(BEACON);
  if (t % 50 == 35) point();
}`;

export const EXAMPLES: Example[] = [
  { name: 'miner', kind: 'bot', about: 'Gathers ore, and crystal when the base calls for it, and brings them home.',
    parts: { drive: 1, plant: 1, battery: 1, armour: 0, weapon: 0, cargo: 2, hitch: 0, antenna: 1, sensor: 2, cpu: 1 }, source: MINER },
  { name: 'relay', kind: 'bot', about: 'A lookout: sits at a post and keeps it in your view. Give it the post as a message: [x, y].',
    parts: { drive: 1, plant: 1, battery: 1, armour: 0, weapon: 0, cargo: 0, hitch: 0, antenna: 1, sensor: 2, cpu: 1 }, source: RELAY },
  { name: 'raider', kind: 'bot', about: 'Armed. Heads for the enemy base as last known, attacks what it sees; returns on a signed alert.',
    parts: { drive: 2, plant: 2, battery: 2, armour: 2, weapon: 2, cargo: 0, hitch: 0, antenna: 1, sensor: 2, cpu: 1 }, source: RAIDER },
  { name: 'heavy', kind: 'bot', about: 'The raider with crystal armour and the crystal gun: costs crystal, and is worth nearly two raiders in a fight.',
    parts: { drive: 2, plant: 2, battery: 2, armour: 3, weapon: 3, cargo: 0, hitch: 0, antenna: 1, sensor: 2, cpu: 1 }, source: RAIDER },
  { name: 'fighter', kind: 'bot', about: 'Armed and armoured, ore only. Drives to the enemy base as last known (searching the map until one is) and shoots it; never comes home.',
    parts: { drive: 2, plant: 2, battery: 2, armour: 2, weapon: 2, cargo: 0, hitch: 0, antenna: 1, sensor: 2, cpu: 1 }, source: FIGHTER },
  { name: 'base', kind: 'base', about: 'Base program: signed beacon, enemy alert, where the enemy base is (for raiders and fighters), and the base gun fired at the nearest enemy bot in range.', parts: null, source: BASE },
  { name: 'foreman', kind: 'base', slots: ['miner', 'relay', 'raider', 'heavy'], about: 'Base program that also runs the factory from its blueprints (miner, relay, raider, heavy): the faction keeps building with nobody awake, and builds heavies when it has the crystal.', parts: null, source: FOREMAN },
  { name: 'rusher', kind: 'base', slots: ['miner', 'fighter'], about: 'Base program that plays a rush from the blueprints miner, fighter: two miners, then fighters for as long as the ore lasts.', parts: null, source: RUSHER },
];
