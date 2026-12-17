// Runs the AssemblyScript compiler off the main thread, so that source which crashes it,
// exhausts its memory or keeps it busy for ever takes down only this worker.
import { parentPort } from 'node:worker_threads';
import asc from 'assemblyscript/asc';

parentPort.on('message', async ({ id, text, flags }) => {
  let wasm, map;
  let stderr = '';
  try {
    const { error } = await asc.main(flags, {
      readFile: (name) => (name === 'bot.ts' ? text : null),
      writeFile: (name, contents) => {
        if (name === 'bot.wasm' && typeof contents !== 'string') wasm = contents;
        if (name === 'bot.wasm.map') map = typeof contents === 'string' ? contents : new TextDecoder().decode(contents);
      },
      listFiles: () => [],
      stdout: { write: () => true },
      stderr: { write: (s) => { stderr += typeof s === 'string' ? s : new TextDecoder().decode(s); return true; } },
    });
    parentPort.postMessage({ id, wasm, map, stderr, error: error ? String(error.message ?? error) : null });
  } catch (e) {
    parentPort.postMessage({ id, stderr, error: String(e?.message ?? e) });
  }
});

// Loading the compiler is the slow part of starting this worker: the limit on a compile is counted from here.
parentPort.postMessage({ ready: true });
