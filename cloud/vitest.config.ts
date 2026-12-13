// The Worker's tests run inside the Workers runtime (workerd), with local D1, R2 and Durable Objects.
// The Container binding is replaced by a fake runner (test/worker.ts); no Docker and no Cloudflare account are needed.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

const here = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig(async () => {
  const migrations = await readD1Migrations(path.join(here, 'migrations'));
  // A short match of the example bots, played in Node (it needs the compiler), for test/resim.test.ts.
  const replay = execFileSync(process.execPath, ['--import', 'tsx', path.join(here, '../scripts/example-replay.ts')], { encoding: 'utf8', maxBuffer: 64 << 20 });
  return {
    plugins: [
      cloudflareTest({
        main: './test/worker.ts',
        miniflare: {
          compatibilityDate: '2026-11-01',
          d1Databases: ['DB'],
          r2Buckets: ['REPLAYS'],
          durableObjects: {
            ROOM: { className: 'MatchRoom', useSQLite: true },
            RUNNER: { className: 'FakeRunner', useSQLite: true },
          },
          serviceBindings: {
            // Stands in for the static assets: answers with the path it was asked for.
            ASSETS: (request: { url: string }) => new Response(`asset ${new URL(request.url).pathname}`),
          },
          bindings: {
            TEST_MIGRATIONS: migrations,
            TEST_REPLAY_B64: replay,
            MAX_CONCURRENT_MATCHES: '2',
            RATE_LIMIT_MAX: '3',
            RATE_LIMIT_WINDOW_S: '3600',
            MAX_BODY_BYTES: '4096',
            ROOM_BUFFER_MAX_BYTES: '20000',
            RUNNER_RETRIES: '2',
            RUNNER_RETRY_MS: '10',
            IP_HASH_SALT: 'test-salt',
            ADMIN_TOKEN: 'test-access-code-0123456789',
          },
        },
      }),
    ],
    test: { include: ['test/**/*.test.ts'], setupFiles: ['./test/setup.ts'], testTimeout: 20000 },
  };
});
