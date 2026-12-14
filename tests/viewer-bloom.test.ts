import { describe, expect, it } from 'vitest';
import { FrameWatch, SLOWEST_MS, WATCH_FRAMES, bloomAtStart, bloomMode, software } from '../viewer/src/bloom';

describe('the glow pass', () => {
  it('reads the page parameter: on, off, or left to the page', () => {
    expect(bloomMode('1')).toBe('on');
    expect(bloomMode('on')).toBe('on');
    expect(bloomMode('0')).toBe('off');
    expect(bloomMode('off')).toBe('off');
    expect(bloomMode(null)).toBe('auto');
    expect(bloomMode('maybe')).toBe('auto');
  });

  it('knows a renderer that draws in software', () => {
    expect(software('ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)')).toBe(true);
    expect(software('llvmpipe (LLVM 15.0.7, 256 bits)')).toBe(true);
    expect(software('Microsoft Basic Render Driver')).toBe(true);
    expect(software('ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)')).toBe(false);
    expect(software('NVIDIA GeForce RTX 4070/PCIe/SSE2')).toBe(false);
  });

  it('is on at the start when asked, never when refused, and otherwise unless drawing in software', () => {
    expect(bloomAtStart('on', 'SwiftShader')).toBe(true);
    expect(bloomAtStart('off', 'Apple M2')).toBe(false);
    expect(bloomAtStart('auto', 'Apple M2')).toBe(true);
    expect(bloomAtStart('auto', 'SwiftShader')).toBe(false);
  });

  it('is turned off when the middle frame of a watch is too slow, not for a few slow ones', () => {
    const fast = new FrameWatch();
    let off = false;
    for (let i = 0; i < WATCH_FRAMES * 3; i++) off ||= fast.note(i % 5 === 0 ? 200 : 16);
    expect(off).toBe(false);
    const slow = new FrameWatch();
    const said: boolean[] = [];
    for (let i = 0; i < WATCH_FRAMES; i++) said.push(slow.note(SLOWEST_MS + 10));
    expect(said.slice(0, -1).every((x) => !x)).toBe(true); // it waits for a whole watch
    expect(said.at(-1)).toBe(true);
  });

  it('pays no heed to the first frame or one after the page was hidden', () => {
    const w = new FrameWatch();
    for (let i = 0; i < WATCH_FRAMES * 2; i++) expect(w.note(i % 2 ? 0 : 5000)).toBe(false);
  });
});
