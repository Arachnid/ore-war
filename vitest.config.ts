import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    globalSetup: ['tests/global-setup.ts'], // builds the viewer once for every browser test
    testTimeout: 60000,
    hookTimeout: 120000, // set-up hooks play whole matches and build the viewer; CI machines are slow
    pool: 'forks',
    coverage: {
      provider: 'v8',
      // TypeScript sources only: the compile worker (src/bot/asc-worker.mjs) runs in a
      // worker thread that v8 coverage does not follow, so it is left out.
      include: ['src/**/*.ts'],
      reporter: ['text-summary', 'html', 'json-summary'],
      reportsDirectory: 'coverage',
      // Each a little below the measured figure, rounded down to a multiple of 5.
      // Raise them as coverage grows; never lower one without saying why in the commit.
      thresholds: { lines: 95, statements: 95, functions: 90, branches: 85 },
    },
  },
});
