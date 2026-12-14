// A commentator that can see: look_at_shot gives a picture of a shot to a model that takes images, and finish waits
// until every shot has been looked at as it stands; a shot changed after it was looked at must be looked at again.
import { beforeAll, describe, expect, it } from 'vitest';
import { runCommentary } from '../src/commentary/commentator';
import type { ShotsFile } from '../src/commentary/shots';
import { Scripted, say, use } from './fixtures/commentary-script';
import { signalMatch } from './fixtures/signal-match';

let bytes: Uint8Array;
beforeAll(async () => { bytes = await signalMatch(); });
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
const NOTE = { tick: 20, kind: 'economy', title: 'Ore', text: 'Both dig.', confidence: 'seen' };
const SHOT = { from: 10, to: 60, speed: 25, camera: { fit: 'map' }, narration: 'They dig.', notes: [1] };

describe('a commentator that can see', () => {
  it('looks at its shots, is refused finish until each is looked at as it stands, and sends the pictures', async () => {
    const looks: { shots: number; shot: number; moment: string }[] = [];
    const model = new Scripted([
      [use('add_note', NOTE), use('add_shot', SHOT), use('add_shot', { ...SHOT, from: 30 }), use('set_summary', { text: 'S.' }), use('set_title', { text: 'T' }), use('set_tagline', { text: 'Three quiet signals' })],
      [use('look_at_shot', { shot: 1 }), use('finish')],
      [use('look_at_shot', { shot: 2, moment: 'end' }), use('edit_shot', { shot: 1, narration: 'They dig on.' }), use('finish')],
      [use('look_at_shot', { shot: 1, moment: 'later' }), use('look_at_shot', { shot: 9 }), use('look_at_shot', { shot: 1, moment: 'start' }), use('finish')],
    ]);
    const r = await runCommentary({ replay: bytes, adapter: model, model: 'm', look: async (file: ShotsFile, shot, moment) => { looks.push({ shots: file.shots.length, shot, moment }); return PNG; } });
    expect(r.finished).toBe(true);
    expect(looks).toEqual([{ shots: 2, shot: 0, moment: 'middle' }, { shots: 2, shot: 1, moment: 'end' }, { shots: 2, shot: 0, moment: 'start' }]);
    // The tool is offered, the prompt says how to use it, and the pictures go to the model with the answers.
    expect(model.requests[0].tools.map((t) => t.name)).toContain('look_at_shot');
    expect(model.requests[0].system).toContain('# Seeing the cut');
    // Every tool result the model was sent, in order, across the session.
    const sent = r.transcript.flatMap((m) => ((m as { role?: string; content?: unknown[] }).role === 'user' ? ((m as { content: { type: string; text: string; pngBase64?: string }[] }).content ?? []) : []))
      .filter((b) => b.type === 'tool_result');
    const texts = sent.map((b) => b.text);
    expect(texts.slice(6)).toEqual([
      'Shot 1 at its middle, as the recording will show it.', expect.stringMatching(/^error: not finished yet: shot 2 has not been looked at as it stands \(look_at_shot/),
      'Shot 2 at its end, as the recording will show it.', expect.stringMatching(/^changed shot 1/), expect.stringMatching(/^error: not finished yet: shot 1 has not been looked at as it stands/),
      'error: moment must be "start", "middle" or "end"', 'error: shot must be a whole number from 1 to 2 (there are 2 shots)',
      'Shot 1 at its start, as the recording will show it.', expect.stringMatching(/^Finished:/),
    ]);
    // The pictures went to the model with the answers (the transcript keeps the words only); the last look came with the finish that ended the session, so it was never sent.
    const pictured = new Set(model.requests.flatMap((q) => q.messages.flatMap((m) => m.content.flatMap((b) => (b.type === 'tool_result' && b.pngBase64 ? [b.id] : [])))));
    expect(pictured.size).toBe(2);
    expect(sent.every((b) => b.pngBase64 === undefined)).toBe(true);
  });

  it('is not offered to a commentator that cannot see, and finish does not wait for it', async () => {
    const model = new Scripted([[use('add_note', NOTE), use('add_shot', SHOT), use('set_summary', { text: 'S.' }), use('set_title', { text: 'T' }), use('set_tagline', { text: 'Three quiet signals' }), use('finish')], [say('done')]]);
    const r = await runCommentary({ replay: bytes, adapter: model, model: 'm' });
    expect(r.finished).toBe(true);
    expect(model.requests[0].tools.map((t) => t.name)).not.toContain('look_at_shot');
    expect(model.requests[0].system).not.toContain('# Seeing the cut');
  });
});
