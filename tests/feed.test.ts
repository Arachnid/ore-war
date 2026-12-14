// The agent feed's model: transcripts of every shape into display items, and wake-ups indexed for playback.
import { beforeAll, describe, expect, it } from 'vitest';
import { parseReplay } from '../src/replay/reader';
import type { Replay } from '../src/replay/format';
import { PRICES, usd } from '../src/harness/spend';
import { Controller } from '../viewer/src/controller';
import { AgentFeed, commandText, diffLines, formatArgs, preview, transcriptItems, type FeedItem } from '../viewer/src/feed';
import { HOSTILE, agentMatch } from './fixtures/agent-match';

const calls = (items: FeedItem[]) => items.filter((i): i is Extract<FeedItem, { kind: 'call' }> => i.kind === 'call');

describe('transcript items', () => {
  it('reads the harness transcript (the same for both adapters): reasoning, replies, calls paired with results', () => {
    const obs = 'Tick 100. Ore 50.';
    const items = transcriptItems([
      { role: 'user', content: [{ type: 'text', text: `${obs}\n\n[Your context is 85% full.]` }] },
      { role: 'assistant', content: [{ type: 'reasoning', text: 'think' }, { type: 'text', text: 'plan' },
        { type: 'tool_use', id: 'a', name: 'queue_build', input: { design: 'miner', count: 2 } },
        { type: 'tool_use', id: 'b', name: 'save_design', input: null, badJson: '{"name": ' },
        { type: 'opaque', provider: 'x', data: {} }] },
      { role: 'user', content: [{ type: 'tool_result', id: 'a', text: 'queued' }, { type: 'tool_result', id: 'b', text: 'not valid JSON', isError: true },
        { type: 'text', text: 'The tool-call budget for this wake-up is spent.' }, { type: 'image', pngBase64: 'AA' }, { type: 'mystery', x: 1 }] },
    ], obs);
    expect(items.map((i) => i.kind)).toEqual(['notice', 'reasoning', 'text', 'call', 'call', 'notice', 'raw']);
    expect(items[0]).toEqual({ kind: 'notice', text: '[Your context is 85% full.]' });
    const [build, bad] = calls(items);
    expect(build).toMatchObject({ name: 'queue_build', summary: 'design: "miner", count: 2', args: 'design: "miner"\ncount: 2', result: 'queued' });
    expect(build.isError).toBeUndefined();
    expect(bad).toMatchObject({ name: 'save_design', args: '{"name": ', result: 'not valid JSON', isError: true });
  });

  it('shows the whole first message when there is no report to strip, and says nothing for an empty one', () => {
    expect(transcriptItems([{ role: 'user', content: [{ type: 'text', text: 'hello' }] }])).toEqual([{ kind: 'notice', text: 'hello' }]);
    expect(transcriptItems([{ role: 'user', content: [{ type: 'text', text: 'obs' }] }], 'obs')).toEqual([]);
  });

  it('reads raw Anthropic messages', () => {
    const items = transcriptItems([
      { role: 'assistant', content: [{ type: 'thinking', thinking: 'hmm', signature: 's' }, { type: 'thinking', thinking: '' }, { type: 'redacted_thinking', data: 'x' },
        { type: 'tool_use', id: 't1', name: 'list_designs', input: {} }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: 'miner' }, { type: 'image' }], is_error: true }] },
    ]);
    expect(items.map((i) => i.kind)).toEqual(['reasoning', 'reasoning', 'call']);
    expect(items[1]).toEqual({ kind: 'reasoning', text: '(reasoning withheld by the provider)' });
    expect(calls(items)[0]).toMatchObject({ name: 'list_designs', summary: '', args: '', result: 'miner\n{"type":"image"}', isError: true });
  });

  it('reads raw OpenAI messages', () => {
    const items = transcriptItems([
      { role: 'assistant', content: 'on it', reasoning_content: 'why', tool_calls: [
        { id: 'c1', type: 'function', function: { name: 'send_dm', arguments: '{"to":1,"text":"hi"}' } },
        { id: 'c2', type: 'function', function: { name: 'write_notes', arguments: '{oops' } },
        { id: 'c3', type: 'function', function: { name: 'end_turn', arguments: '' } },
        { weird: true }] },
      { role: 'tool', tool_call_id: 'c1', content: 'sent' },
      { role: 'tool', tool_call_id: 'zz', content: 'orphan' },
    ]);
    expect(items.map((i) => i.kind)).toEqual(['reasoning', 'text', 'call', 'call', 'call', 'raw', 'notice']);
    const [dm, notes, end] = calls(items);
    expect(dm).toMatchObject({ name: 'send_dm', args: 'to: 1\ntext: "hi"', result: 'sent' });
    expect(notes).toMatchObject({ args: '{oops', summary: 'arguments that were not valid JSON' });
    expect(end.args).toBe('');
    expect(items[6]).toEqual({ kind: 'notice', text: 'result of an unknown call: orphan' });
  });

  it('reads the scripted agent\'s tool log, and shows anything else as JSON', () => {
    const items = transcriptItems([
      { name: 'save_design', input: { name: 'x', source: 'line 1\nline 2' }, result: 'saved' },
      { name: 'queue_build', input: { design: 'nope' }, result: 'no such design', isError: true },
      'a string', { what: 1 }, { role: 'assistant', content: [7] }, { role: 'assistant' },
    ]);
    expect(items.map((i) => i.kind)).toEqual(['call', 'call', 'raw', 'raw', 'raw']);
    expect(calls(items)[0]).toMatchObject({ args: 'name: "x"\nsource:\n  line 1\n  line 2', summary: 'name: "x", source: …', result: 'saved' });
    expect(calls(items)[1].isError).toBe(true);
  });

  it('formats odd arguments and previews', () => {
    expect(formatArgs('plain')).toBe('plain');
    expect(formatArgs([1, 2])).toBe('[\n  1,\n  2\n]');
    expect(formatArgs(undefined)).toBe('');
    expect(preview('a  b\n c')).toBe('a b c');
    expect(preview('x'.repeat(100), 10)).toBe('x'.repeat(9) + '…');
    expect(transcriptItems([{ name: 'f', input: 'x'.repeat(100), result: 1 }])[0]).toMatchObject({ summary: `"${'x'.repeat(58)}…`, result: '1' });
  });
});

describe('commands and notes', () => {
  const name = (id: number) => ['miner', 'relay', 'virus'][id];
  it('puts each command in words', () => {
    expect(commandText({ t: 'build', faction: 0, designId: 0 }, name)).toBe('build miner');
    expect(commandText({ t: 'build', faction: 0, designId: 1, message: [3, 4], firmware: 2 }, name)).toBe('build relay, telling it [3, 4], carrying virus');
    expect(commandText({ t: 'cancel', faction: 0, index: 2 }, name)).toBe('cancel build queue item 2');
    expect(commandText({ t: 'baseProgram', faction: 0, designId: 1 }, name)).toBe('run relay on the base');
    expect(commandText({ t: 'reflash', faction: 0, unitId: 12, designId: 2, firmware: 0 }, name)).toBe('reflash #12 with virus, carrying miner');
    expect(commandText({ t: 'reflash', faction: 0, unitId: 12, designId: 2, message: [] }, name)).toBe('reflash #12 with virus, telling it []');
    expect(commandText({ t: 'touch', faction: 0, unitId: 5, message: [1, 2] }, name)).toBe('touch-send [1, 2] to #5');
    expect(commandText({ t: 'scrap', faction: 0, unitId: 7 }, name)).toBe('scrap #7');
    expect(commandText({ t: 'later' } as never, name)).toBe('{"t":"later"}');
  });

  it('diffs notes line by line', () => {
    expect(diffLines('a\nb\nc', 'a\nB\nc\nd')).toEqual([{ op: ' ', text: 'a' }, { op: '-', text: 'b' }, { op: '+', text: 'B' }, { op: ' ', text: 'c' }, { op: '+', text: 'd' }]);
    expect(diffLines('', 'new')).toEqual([{ op: '+', text: 'new' }]);
    expect(diffLines('old\nkeep', 'keep')).toEqual([{ op: '-', text: 'old' }, { op: ' ', text: 'keep' }]);
    const big = (k: string) => Array.from({ length: 600 }, (_x, i) => k + i).join('\n');
    expect(diffLines(big('a'), big('b'))).toBeNull();
  });
});

describe('agent feed of a match', () => {
  let replay: Replay, feed: AgentFeed;
  beforeAll(async () => { replay = parseReplay(await agentMatch()); feed = new AgentFeed(replay); });

  it('lists each faction\'s wake-ups in order with what they did', () => {
    expect(feed.factions).toBe(3);
    for (let f = 0; f < 3; f++) expect(feed.wakes(f).map((w) => w.tick)).toEqual([0, 100, 200, 300]);
    const red = feed.wakes(0)[1];
    expect(red.items.map((i) => i.kind)).toEqual(['reasoning', 'text', 'call', 'call', 'call', 'call', 'text']);
    expect(red.items[0]).toMatchObject({ kind: 'reasoning', text: expect.stringContaining(HOSTILE) });
    expect(calls(red.items).map((c) => c.name)).toEqual(['list_designs', 'queue_build', 'send_dm', 'write_notes']);
    expect(calls(red.items)[0].result).toContain('miner');
    expect(red.commands).toEqual(['build miner']);
    expect(red.observation.image).toMatch(/^[A-Za-z0-9+/]+=*$/);
    expect(feed.wakes(0)[0].commands).toEqual(['run base on the base with blueprints miner, relay, raider, heavy, fighter', 'build miner']);
    expect(feed.wakes(2)[0].observation.image).toBeUndefined();
  });

  it('prices each wake-up and keeps a running total, when the price is known', () => {
    const red = feed.wakes(0);
    expect(red[0].usage).toMatchObject({ calls: 4 });
    expect(red[0].cost).toBeCloseTo(usd(red[0].usage!, PRICES['claude-opus-5-5'])!, 10);
    expect(red[3].total.cost).toBeCloseTo(red.reduce((a, w) => a + w.cost!, 0), 10);
    expect(red[3].total.usage.calls).toBe(16);
    const blue = feed.wakes(1);
    expect(blue[0].cost).toBeNull();
    expect(blue[2]).toMatchObject({ skipped: expect.stringContaining('503'), cost: null });
    expect(blue[3].total.usage.calls).toBe(12); // the lost wake-up's one call failed and is not counted
    const amber = feed.wakes(2);
    expect(amber[0].usage).toBeUndefined();
    expect(amber[3].total).toEqual({ usage: { calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 }, cost: null });
  });

  it('delivers each direct message at the recipient\'s next wake-up that was not lost', () => {
    const fromRed = feed.dms.filter((d) => d.from === 0);
    expect(fromRed.map((d) => [d.tick, d.to, d.read])).toEqual([[0, 1, 100], [100, 1, 300], [200, 1, 300], [300, 1, undefined]]);
    expect(feed.wakes(1)[3].dmsReceived.map((d) => d.tick)).toEqual([100, 200]);
    expect(feed.wakes(1)[2].dmsReceived).toEqual([]);
    expect(feed.wakes(0)[0].dmsSent[0].text).toContain(HOSTILE);
    expect(feed.wakes(0)[0].studied).toEqual([]); // nothing read: older replays have no field
    const read = new AgentFeed({ ...replay, wakes: replay.wakes.map((w, i) => (i ? w : { ...w, studied: [{ id: 7, from: 1, design: 'raider' }] })) });
    expect(read.wakes(replay.wakes[0].faction)[0].studied).toEqual([{ id: 7, from: 1, design: 'raider' }]);
    expect(feed.dms.some((d) => d.from === 2)).toBe(true); // the scripted agent says good luck
    for (let i = 1; i < feed.dms.length; i++) expect(feed.dms[i].tick).toBeGreaterThanOrEqual(feed.dms[i - 1].tick);
  });

  it('finds the wake-ups and messages up to a tick', () => {
    expect(feed.countUpTo(0, -1)).toBe(0);
    expect(feed.countUpTo(0, 99)).toBe(1);
    expect(feed.countUpTo(0, 100)).toBe(2);
    expect(feed.wakeAt(0, 250)!.tick).toBe(200);
    expect(feed.wakeAt(0, -1)).toBeUndefined();
    expect(feed.wakes(9)).toEqual([]);
    expect(feed.dmsUpTo(0).every((d) => d.tick === 0)).toBe(true);
    expect(feed.dmsUpTo(1000).length).toBe(feed.dms.length);
  });

  it('diffs the notes against the previous wake-up', () => {
    const [w0, w1] = feed.wakes(0);
    expect(w0.notesChanged).toBe(true);
    expect(w0.notesDiff!.every((l) => l.op === '+')).toBe(true);
    expect(w1.notesDiff).toEqual([{ op: ' ', text: 'Opening: miners.' }, { op: '-', text: 'Wake 0: asked blue for a truce.' }, { op: '+', text: 'Wake 1: asked blue for a truce.' }]);
    expect(w1.notesDiff).toBe(w1.notesDiff); // worked out once
    expect(feed.wakes(2)[1].notesChanged).toBe(false);
  });

  it('copes with a replay whose wake lines lack the optional parts', () => {
    const bare = { ...replay, wakes: [{ k: 'wake', tick: 5, faction: 0 } as never, { k: 'wake', tick: 1, faction: 7 } as never] };
    const f = new AgentFeed(bare);
    expect(f.wakes(0)[0]).toMatchObject({ tick: 5, commands: [], notes: '', notesChanged: false, cost: null, observation: { text: '' } });
    expect(f.wakes(0)[0].items).toEqual([]);
  });
});

describe('controller: the agent panel', () => {
  it('opens on a faction, jumps to a tick and pauses, closes and toggles', () => {
    const c = new Controller(500, { x: 0, y: 0, zoom: 1 });
    let changes = 0;
    c.onChange(() => changes++);
    expect(c.agent).toEqual({ open: false, view: 0, focus: null });
    c.showAgent(2);
    expect(c.agent).toEqual({ open: true, view: 2, focus: null });
    expect(changes).toBe(1);
    c.play();
    const before = c.agent;
    c.showAgent('dms', 300);
    expect(c.agent).not.toBe(before);
    expect(c.agent).toEqual({ open: true, view: 'dms', focus: 300 });
    expect(c.state).toMatchObject({ tick: 300, playing: false });
    c.hideAgent();
    expect(c.agent).toEqual({ open: false, view: 'dms', focus: null });
    c.toggleAgent();
    expect(c.agent.open).toBe(true);
    c.toggleAgent();
    expect(c.agent.open).toBe(false);
  });
});
