import { bearing16, dist2 } from './geometry';

export interface Tx { from: number; x: number; y: number; ch: number; word: number; power: number }
export interface Rx { ch: number; word: number; bearing: number; strength: number }

/** How loud a transmission of this power is at squared distance d2. */
export function amplitude(power: number, d2: number): number {
  return Math.floor((1000 * power * power) / (1 + d2));
}

/**
 * What one receiver hears. `channels` is the list it listens on, or null for all.
 * Per channel: rank the signals in range by amplitude, XOR every word at least
 * thresholdPct% as loud as the loudest, and report the loudest's bearing and strength.
 */
export function receive(txs: Tx[], rx: { id: number; x: number; y: number }, channels: number[] | null, thresholdPct: number): Rx[] {
  const byCh = new Map<number, { amp: number; tx: Tx }[]>();
  for (const tx of txs) {
    if (tx.from === rx.id) continue;
    if (channels && !channels.includes(tx.ch)) continue;
    const d2 = dist2(tx.x, tx.y, rx.x, rx.y);
    if (d2 > tx.power * tx.power) continue;
    let list = byCh.get(tx.ch);
    if (!list) byCh.set(tx.ch, (list = []));
    list.push({ amp: amplitude(tx.power, d2), tx });
  }
  const out: Rx[] = [];
  for (const ch of [...byCh.keys()].sort((a, b) => a - b)) {
    const list = byCh.get(ch)!;
    let top = list[0];
    for (const s of list) if (s.amp > top.amp || (s.amp === top.amp && s.tx.from < top.tx.from)) top = s;
    let word = 0;
    for (const s of list) if (s.amp * 100 >= top.amp * thresholdPct) word ^= s.tx.word;
    out.push({ ch, word: word | 0, bearing: bearing16(top.tx.x - rx.x, top.tx.y - rx.y), strength: top.amp });
  }
  return out;
}

/**
 * What one receiver hears with open radio: every word sent on a channel it listens on, from anywhere on the map.
 * Per channel the words sent in the tick are XORed together. The bearing is the sender's when there was one, and -1
 * when several words were mixed. There is no strength.
 */
export function receiveOpen(txs: Tx[], rx: { id: number; x: number; y: number }, channels: number[] | null): Rx[] {
  const byCh = new Map<number, Tx[]>();
  for (const tx of txs) {
    if (tx.from === rx.id) continue;
    if (channels && !channels.includes(tx.ch)) continue;
    let list = byCh.get(tx.ch);
    if (!list) byCh.set(tx.ch, (list = []));
    list.push(tx);
  }
  const out: Rx[] = [];
  for (const ch of [...byCh.keys()].sort((a, b) => a - b)) {
    const list = byCh.get(ch)!;
    let word = 0;
    for (const tx of list) word ^= tx.word;
    const bearing = list.length === 1 ? bearing16(list[0].x - rx.x, list[0].y - rx.y) : -1;
    out.push({ ch, word: word | 0, bearing, strength: 0 });
  }
  return out;
}
