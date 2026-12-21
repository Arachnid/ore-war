// Builds the player kit (Nick's sketch: "one npm package (Node 22) and a Docker image with the same contents"): the
// `orewar` command a team runs on its own machine, as one file, with the compiler's worker beside it, a package.json
// and a Dockerfile. Everything the kit does locally (rules, examples, check, run_test, simulate_match, profile) and
// everything it does with a site (login, queue, challenge, wait, view) is in the one bundle; the AssemblyScript
// compiler is its one dependency, at the version the game compiles with, so a design that passes `orewar check`
// compiles the same way on the server.
//
//   npx tsx scripts/build-kit.ts [out-dir]     default: kit/dist. Then `npm pack` there, or `docker build` there.
import { build } from 'esbuild';
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AGENT_VERSION } from '../src/harness/releases';
import { KIT_PACKAGE } from '../src/server/api';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** A change to the kit within one release (npm will not take the same version twice). Back to 0 at the next release.
 *  1: the kit runs GitHub's device flow itself (2026-12-21). */
export const KIT_PATCH = 1;
/** The kit's version: its release (the game's AGENT_VERSION, which the site checks), as npm's minor number. */
export const kitVersion = (patch = KIT_PATCH): string => `1.${AGENT_VERSION}.${patch}`;

export async function buildKit(out = join(ROOT, 'kit', 'dist')): Promise<{ dir: string; version: string }> {
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const root = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { dependencies: Record<string, string> };
  const asc = (JSON.parse(readFileSync(join(ROOT, 'node_modules', 'assemblyscript', 'package.json'), 'utf8')) as { version: string }).version;
  await build({
    entryPoints: [join(ROOT, 'src', 'devbox', 'orewar.ts')],
    outfile: join(out, 'orewar.mjs'),
    bundle: true, platform: 'node', format: 'esm', target: 'node22',
    // The compiler is a package of its own (with its standard library as files), loaded by the worker beside this.
    external: ['assemblyscript', 'assemblyscript/*'],
    // Packages written as CommonJS ask for `require`, which an ES module does not have.
    banner: { js: "#!/usr/bin/env node\nimport { createRequire as __kitRequire } from 'node:module';\nconst require = __kitRequire(import.meta.url);" },
    legalComments: 'none', logLevel: 'warning',
  });
  copyFileSync(join(ROOT, 'src', 'bot', 'asc-worker.mjs'), join(out, 'asc-worker.mjs'));
  const version = kitVersion();
  writeFileSync(join(out, 'package.json'), JSON.stringify({
    name: KIT_PACKAGE, version,
    description: 'Ore Wars for teams: play the centaur arena from your own machine, with whatever agent you bring.',
    license: 'MIT', type: 'module',
    bin: { orewar: 'orewar.mjs' },
    files: ['orewar.mjs', 'asc-worker.mjs', 'README.md'],
    engines: { node: '>=22' },
    // Exactly the compiler the game compiles with.
    dependencies: { assemblyscript: asc },
    repository: { type: 'git', url: 'https://github.com/arachnid/ore-war' },
    orewar: { release: AGENT_VERSION, ascRange: root.dependencies.assemblyscript },
  }, null, 2) + '\n');
  copyFileSync(join(ROOT, 'kit', 'README.md'), join(out, 'README.md'));
  copyFileSync(join(ROOT, 'kit', 'Dockerfile'), join(out, 'Dockerfile'));
  return { dir: out, version };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  buildKit(process.argv[2] ? resolve(process.argv[2]) : undefined).then(
    ({ dir, version }) => console.log(`orewar ${version} built in ${dir}: \`npm pack\` there makes the package, \`docker build -t orewar .\` the image`),
    (e) => { console.error(e); process.exit(1); },
  );
}
