// The Worker's tests run inside the Workers runtime (workerd), with local D1, R2 and Durable Objects.
// The Container binding is replaced by a fake runner (test/worker.ts); no Docker and no Cloudflare account are needed.
import { generateKeyPairSync } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

const here = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig(async () => {
  const migrations = await readD1Migrations(path.join(here, 'migrations'));
  // Stands in for Cloudflare Access: a key made for this run. Its public half is served where the Worker looks for
  // the team's keys; the private half is bound so the tests can sign the tokens Access would.
  const access = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const accessCerts = JSON.stringify({ keys: [{ ...access.publicKey.export({ format: 'jwk' }), kid: 'test-key', alg: 'RS256', use: 'sig' }] });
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
          // The render queue: tests hand batches to the consumer themselves (renders.test.ts), so nothing consumes it.
          queueProducers: { RENDERS: { queueName: 'ore-war-renders' } },
          durableObjects: {
            ROOM: { className: 'MatchRoom', useSQLite: true },
            RUNNER: { className: 'FakeRunner', useSQLite: true },
            JOBS: { className: 'CommentaryJob', useSQLite: true },
            STUDIO: { className: 'Studio', useSQLite: true },
            RENDERER: { className: 'FakeRenderer', useSQLite: true },
          },
          // The Worker's outbound calls: the Access keys, and GitHub for a team's sign-in. The GitHub here knows any token
          // `gho_<login>` as that account, made for the test app (`Iv1.test-client`); a `gho_other…` one was made for
          // another app, and a `gho_gone…` one it does not know.
          outboundService: async (request: Request) => {
            const url = request.url;
            if (url === 'https://test-team.cloudflareaccess.com/cdn-cgi/access/certs') return new Response(accessCerts, { headers: { 'content-type': 'application/json' } });
            if (url === 'https://api.github.com/user') {
              const login = (request.headers.get('authorization') ?? '').replace(/^Bearer gho_/, '');
              if (login.startsWith('gone')) return Response.json({ message: 'Bad credentials' }, { status: 401 });
              let id = 7;
              for (const c of login) id = (id * 31 + c.charCodeAt(0)) % 2_000_000_000;
              return Response.json({ id, login, created_at: login.startsWith('new') ? new Date().toISOString() : '2019-01-01T00:00:00Z' }, { headers: { 'x-oauth-client-id': login.startsWith('other') ? 'Iv1.another-app' : 'Iv1.test-client' } });
            }
            return new Response('no such host in tests', { status: 502 });
          },
          serviceBindings: {
            // Stands in for the static assets: answers with the path it was asked for (as an HTML page, when the
            // address has `html` in its query, for the link-preview tags).
            ASSETS: (request: { url: string }) => {
              const url = new URL(request.url);
              return url.searchParams.has('html')
                ? new Response(`<!doctype html><html><head><title>asset ${url.pathname}</title></head><body></body></html>`, { headers: { 'content-type': 'text/html; charset=utf-8' } })
                : new Response(`asset ${url.pathname}`);
            },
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
            CHALLENGES: 'open',
            GITHUB_CLIENT_ID: 'Iv1.test-client',
            ACCESS_TEAM_DOMAIN: 'https://test-team.cloudflareaccess.com',
            ACCESS_AUD: 'test-audience-tag',
            TEST_ACCESS_KEY: JSON.stringify(access.privateKey.export({ format: 'jwk' })),
          },
        },
      }),
    ],
    test: { include: ['test/**/*.test.ts'], setupFiles: ['./test/setup.ts'], testTimeout: 20000 },
  };
});
