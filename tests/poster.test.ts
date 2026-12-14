// A match's poster (src/commentary/poster.ts): the moment with the most shooting, framed round the units in it and
// widened to the poster's shape; a match with no shooting is shown at its busiest, round every unit.
import { describe, expect, it } from 'vitest';
import { POSTER, posterCut, posterFrame, posterTick } from '../src/commentary/poster';
import type { Replay } from '../src/replay/format';

type Tick = Replay['ticks'][number];
const unit = (id: number, x: number, y: number) => [id, 0, 0, x, y, 10];
const tick = (t: number, units: number[][], shots: number[][] = []): Tick => ({ k: 'tick', t, units, wrecks: [], deposits: [], tx: [], rx: [], touch: [], shots, ev: [], logs: [], traps: [], steps: [] });
const replayOf = (ticks: Tick[], width = 64, height = 44) => ({ header: { map: { width, height } }, ticks }) as unknown as Replay;

describe('the poster', () => {
  it('picks the moment with the most shooting near it', () => {
    const ticks = Array.from({ length: 200 }, (_, t) => tick(t, [unit(1, 10, 10), unit(2, 12, 10)], t >= 120 && t < 130 ? [[1, 2, 5]] : t === 30 ? [[1, 2, 5]] : []));
    const at = posterTick(replayOf(ticks));
    expect(at).toBeGreaterThanOrEqual(110);
    expect(at).toBeLessThanOrEqual(130);
  });
  it('picks the busiest moment of a match with no shooting, and an empty match at its start', () => {
    const ticks = [tick(0, [unit(1, 1, 1)]), tick(1, [unit(1, 1, 1), unit(2, 3, 3), unit(3, 4, 4)]), tick(2, [unit(1, 1, 1)])];
    expect(posterTick(replayOf(ticks))).toBe(1);
    expect(posterTick(replayOf([]))).toBe(0);
  });
  it('frames the units in the fighting, padded and as wide as the poster, on the map', () => {
    const ticks = [tick(0, [unit(1, 30, 20), unit(2, 33, 21), unit(3, 2, 40)], [[1, 2, 5]])];
    const box = posterFrame(replayOf(ticks), 0);
    expect(box.x).toBeLessThanOrEqual(30 - 5);
    expect(box.x + box.width).toBeGreaterThanOrEqual(34 + 5);
    expect(box.y).toBeLessThanOrEqual(20 - 5);
    expect(box.x + box.width).toBeLessThan(64);
    expect(Math.abs(box.width / box.height - POSTER.width / POSTER.height)).toBeLessThan(0.2);
    // Unit 3, not in the fighting, is left out.
    expect(box.x).toBeGreaterThan(2);
  });
  it('frames every unit when nobody fights, and the whole map when there are none', () => {
    const box = posterFrame(replayOf([tick(0, [unit(1, 0, 0), unit(2, 63, 43)])]), 0);
    expect(box).toEqual({ x: 0, y: 0, width: 64, height: 44 });
    expect(posterFrame(replayOf([tick(0, [])]), 0)).toEqual({ x: 0, y: 0, width: 64, height: 44 });
  });
  it('is a one-shot still cut, with no caption and no scoreboard', () => {
    const file = posterCut(replayOf([tick(0, [unit(1, 10, 10)])]), 'ab'.repeat(32));
    expect(file).toMatchObject({ version: 1, replay: 'ab'.repeat(32), shots: [{ from: 0, to: 0, speed: 0, narration: '', hud: false }] });
  });
});
