// Bot programs run in the Workers runtime on the WebAssembly interpreter (src/bot/interp.ts), because workerd
// refuses to compile WebAssembly it is handed at run time. A whole match re-simulates here, checking every hash
// the Node run recorded, so a Worker can re-run, verify or inspect a replay without the runner container.
import { describe, expect, it } from 'vitest';
import { BotInstance, canCompileWasm } from '../../src/bot/runtime';
import { parseReplay } from '../../src/replay/reader';
import { Resim } from '../../src/replay/resim';
import { b64decode } from '../../src/replay/format';
import { E } from './helpers';

describe('bot programs in the Workers runtime', () => {
  const replay = parseReplay(b64decode(E.TEST_REPLAY_B64));

  it('cannot compile WebAssembly at run time, so programs go to the interpreter', () => {
    expect(canCompileWasm()).toBe(false);
    const d = replay.designs[0];
    const bot = new BotInstance(b64decode(d.wasm), () => new Proxy({}, { get: () => () => 0 }) as any, d.kind === 'base' ? 'tick' : 'tick');
    expect(bot.engine).toBe('interp');
    expect(bot.dead).toBeNull();
    expect(bot.runTick(5000).steps).toBeGreaterThan(0);
  });

  it('re-simulates a match recorded in Node, matching every hash', () => {
    const r = new Resim(replay, { snapshotEvery: 100 });
    const status = r.verifyAll();
    expect(status.mismatches).toEqual([]);
    expect(status.checked).toBe(status.hashes);
    expect(status.checked).toBeGreaterThan(0);
    // Backwards, from a snapshot: programs restart on the interpreter and take their state back.
    expect(r.seekTick(150).state.tick).toBe(150);
    expect(r.status().mismatches).toEqual([]);
  });
});
