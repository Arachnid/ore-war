// Fills the compile cache with the example programs: every match starts with them, so an image built with this
// run starts a match without loading the compiler. See the Dockerfile.
//   ORE_WAR_COMPILE_CACHE=<dir> ORE_WAR_COMPILE_CACHE_WRITE=1 tsx src/server/precompile.ts
import { readdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { Library } from '../harness/library';

/** Compiles the examples into the cache directory the environment names; answers how many programs it holds. */
export async function precompileExamples(env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const dir = env.ORE_WAR_COMPILE_CACHE;
  if (!dir || env.ORE_WAR_COMPILE_CACHE_WRITE !== '1') throw new Error('set ORE_WAR_COMPILE_CACHE to a directory and ORE_WAR_COMPILE_CACHE_WRITE=1');
  await Library.withExamples();
  return readdirSync(dir).filter((f) => f.endsWith('.wasm')).length;
}

/* v8 ignore start */
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  precompileExamples().then(
    (n) => { console.log(`compile cache: ${n} program(s) in ${process.env.ORE_WAR_COMPILE_CACHE}`); process.exit(0); },
    (e) => { console.error((e as Error).message); process.exit(1); },
  );
}
/* v8 ignore stop */
