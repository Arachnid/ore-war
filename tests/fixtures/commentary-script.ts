// Scripted commentators: a model that plays a fixed list of replies, as an adapter and as an OpenAI-compatible
// endpoint, and a short commentary that suits any replay of 61 ticks or more. No live model is ever called.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Block, CompleteRequest, Completion, ModelAdapter } from '../../src/harness/adapters/types';

export type Step = Block[] | Error | ((req: CompleteRequest) => Block[]);
/** A model that plays a fixed list of replies, then says "done" for ever. */
export class Scripted implements ModelAdapter {
  requests: CompleteRequest[] = [];
  private n = 0;
  constructor(private steps: Step[], private usage: Completion['usage'] = { input: 1000, output: 100, cacheRead: 600, cacheWrite: 100 }) {}
  async complete(req: CompleteRequest): Promise<Completion> {
    this.requests.push(structuredClone(req));
    const step = this.steps[this.n++] ?? [{ type: 'text', text: 'done' }];
    if (step instanceof Error) throw step;
    const content = typeof step === 'function' ? step(req) : step;
    return { content, stop: content.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end', usage: this.usage };
  }
}
let uid = 0;
export const use = (name: string, input: unknown = {}): Block => ({ type: 'tool_use', id: `t${++uid}`, name, input });
export const say = (text: string): Block => ({ type: 'text', text });

export const CUT_TITLE = 'A short cut';
/** A whole commentary in four replies: two notes, three shots (the first names a note), a summary, a title, finish.
 *  It names no unit, so it suits any replay with ticks 0 to 60. `text` is put in a note, to follow it around. */
export const shortCommentary = (text = 'Both bases sit and wait for their bots.'): Block[][] => [
  [say('First the survey.'), use('match_summary')],
  [use('add_note', { tick: 20, kind: 'economy', title: 'The first ore', text, confidence: 'inferred', factions: [0], cells: [{ x: 3, y: 5 }] }),
    use('add_note', { tick: 40, endTick: 50, kind: 'turning-point', title: '<b>Not</b> a tag', text: 'Model text is shown as text.', confidence: 'guess' })],
  [use('add_shot', { from: 0, to: 30, speed: 30, camera: { fit: 'map' }, narration: 'The match opens on a quiet map.', notes: [1] }),
    use('add_shot', { from: 20, to: 20, speed: 0, holdMs: 500, camera: { x: 3, y: 5, zoom: 2 }, narration: 'A still on the first ore.' }),
    use('add_shot', { from: 30, to: 60, speed: 30, camera: { fit: 'map' }, view: 0, narration: 'Then as the first faction saw it.', notes: [2] })],
  [use('set_summary', { text: 'A quiet match between two scripted factions.' }), use('set_title', { text: CUT_TITLE }), use('set_tagline', { text: 'Three quiet signals' }), use('finish')],
];

export interface FakeModel { url: string; calls: { key: string; body: any }[]; close(): void }
/** A stand-in for an OpenAI-compatible endpoint that plays a script, one reply per request; no reply is sent
 *  before `gate` settles. A number is an HTTP error status. Like a careless endpoint, it repeats the key it was
 *  sent in what "the model" says. */
export async function fakeOpenAi(script: (Block[] | number)[], gate: Promise<void> = Promise.resolve()): Promise<FakeModel> {
  const calls: FakeModel['calls'] = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const key = String(req.headers.authorization).replace(/^Bearer /, '');
      calls.push({ key, body: JSON.parse(raw) });
      const step = script[calls.length - 1] ?? [say('done')];
      void gate.then(() => {
        res.setHeader('content-type', 'application/json');
        if (typeof step === 'number') { res.writeHead(step); res.end(JSON.stringify({ error: { message: `bad credentials ${key}` } })); return; }
        const tool_calls = step.flatMap((b) => (b.type === 'tool_use' ? [{ id: b.id, type: 'function', function: { name: b.name, arguments: JSON.stringify(b.input) } }] : []));
        const content = `echo ${key} ` + step.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join(' ');
        res.writeHead(200);
        res.end(JSON.stringify({ choices: [{ finish_reason: tool_calls.length ? 'tool_calls' : 'stop', message: { role: 'assistant', content, ...(tool_calls.length ? { tool_calls } : {}) } }], usage: { prompt_tokens: 500, completion_tokens: 80 } }));
      });
    });
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, calls, close: () => { server.closeAllConnections(); server.close(); } };
}
