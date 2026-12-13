// The re-simulation engine, off the main thread. Loads the replay it is sent, checks all of the replay's hashes in
// the background a slice at a time, and answers requests between slices. See resim-client.ts for the protocol.
import { emptyReplay, parseReplay } from '../../src/replay/reader';
import { Resim } from '../../src/replay/resim';
import { handle, type Request, type Reply } from './resim-protocol';

const SLICE = 200; // ticks checked between requests
let engine: Resim | null = null;
let checking = 0; // the tick the background check has reached
const queue: Request[] = [];
let busy = false;
// Requests come first. While they keep coming (a faction's view during playback asks several times a second) the
// background check waits, so that the engine is not thrown back and forth between the two places; the ticks
// playback passes are checked as it goes. The check carries on once no request has come for QUIET ms.
const QUIET = 250;
let lastRequest = -Infinity;

function post(r: Reply): void {
  const port = self as unknown as Worker;
  if (r.kind === 'result' && r.ok && r.transfer) { const { transfer, ...rest } = r; port.postMessage(rest, transfer); } else port.postMessage(r);
}

function pump(): void {
  if (busy) return;
  busy = true;
  setTimeout(() => {
    busy = false;
    const req = queue.shift();
    if (req) {
      lastRequest = performance.now();
      if (req.op === 'load' || req.op === 'open') {
        try {
          if (req.op === 'load') engine = new Resim(parseReplay(new Uint8Array(req.bytes)));
          else { engine = new Resim(emptyReplay(req.header)); engine.append(req.part); }
          checking = 0;
          post({ kind: 'result', id: req.id, ok: true, value: engine.status() });
        } catch (e) { post({ kind: 'result', id: req.id, ok: false, error: (e as Error).message }); }
      } else post(handle(engine, req));
    } else if (engine && checking < engine.length && performance.now() - lastRequest < QUIET) {
      setTimeout(pump, QUIET / 5); // look again shortly
      return;
    } else if (engine && checking < engine.length) {
      checking = Math.min(engine.length, checking + SLICE);
      engine.seekTick(checking);
      post({ kind: 'status', status: engine.status(), checkedTo: checking });
    }
    if (queue.length || (engine && checking < engine.length)) pump();
  }, 0);
}

self.onmessage = (e: MessageEvent<Request>) => { queue.push(e.data); pump(); };
