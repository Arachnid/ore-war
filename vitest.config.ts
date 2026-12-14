import { defineConfig } from 'vitest/config';
import ShardSequencer from './tests/shard-sequencer.ts';
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    globalSetup: ['tests/global-setup.ts'], // builds the viewer once for every browser test
    testTimeout: 60000,
    hookTimeout: 120000, // set-up hooks play whole matches and build the viewer; CI machines are slow
    pool: 'forks',
    // expect.poll gives up after one second by default. CI draws two or three frames a second and the viewer's
    // panels change on the next frame, so a poll there often timed out on a page that was only slow, not wrong.
    expect: { poll: { timeout: 20000 } },
    sequence: { sequencer: ShardSequencer }, // deals CI's shards by how long each file takes
    coverage: {
      provider: 'v8',
      // TypeScript sources only: the compile worker (src/bot/asc-worker.mjs) runs in a
      // worker thread that v8 coverage does not follow, so it is left out.
      include: ['src/**/*.ts'],
      reporter: ['text-summary', 'html', 'json-summary'],
      reportsDirectory: 'coverage',
      // Each a little below the measured figure, rounded down to a multiple of 5.
      // Raise them as coverage grows; never lower one without saying why in the commit.
      // CI runs the suite in shards (`npm run coverage:shard`), each covering only part of src/, so a shard
      // holds no thresholds: `npm run coverage:merge` holds them over all the shards together.
      thresholds: process.env.ORE_WAR_SHARD ? undefined : { lines: 95, statements: 95, functions: 90, branches: 85 },
    },
  },
});
