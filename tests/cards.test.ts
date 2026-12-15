// The words on a cut's cards: quote sources in match time, short model names, the commentator's byline.
import { describe, expect, it } from 'vitest';
import { cardModelLine, commentaryByline, quoteByline, quoteSource, quoteText, shortModel } from '../src/commentary/cards';
import { modelMaker } from '../src/model-name';

describe('cut cards in spectator words', () => {
  it('names a model by its short name, and leaves a name without a maker alone', () => {
    expect(shortModel('z-ai/glm-5.3')).toBe('GLM 5.3');
    expect(shortModel('scripted')).toBe('scripted');
  });
  it('says who commentated, or nothing', () => {
    expect(commentaryByline('anthropic/claude-opus-5.5')).toBe('Commentary: Claude Opus 5.5');
    expect(commentaryByline('hand')).toBe('Commentary: hand');
    expect(commentaryByline('  ')).toBe('');
    expect(commentaryByline(undefined)).toBe('');
  });
  it('says where a quote is from in match time, and calls the first wake-up that', () => {
    expect(quoteSource('wake-up at tick 100', 100)).toBe('first wake-up');
    expect(quoteSource('wake-up at tick 600', 100)).toBe('wake-up at 1:00');
    expect(quoteSource('wake-up at tick 0')).toBe('wake-up at the start');
    expect(quoteSource('message to Blue at tick 650')).toBe('message to Blue at 1:05');
    expect(quoteSource('notes, tick 1200')).toBe('notes, 2:00');
    expect(quoteSource(' program raider ')).toBe('program raider');
    expect(quoteSource('first wake-up', 0)).toBe('first wake-up');
  });

  it('takes the Markdown marks out of a quote and leaves its words', () => {
    expect(quoteText('**THE KEY!!!** found it')).toBe('THE KEY!!! found it');
    expect(quoteText('boarding is _farming_ captures')).toBe('boarding is farming captures');
    expect(quoteText('call `read_capture` first')).toBe('call read_capture first');
    expect(quoteText('## Plan\n- rush the middle')).toBe('Plan\nrush the middle');
    expect(quoteText('a*b*c and snake_case_name stay')).toBe('a*b*c and snake_case_name stay');
  });
  it('never names a faction twice on its card or under its quote', () => {
    expect(cardModelLine('MiMo V2.6 Pro', 'xiaomi/mimo-v2.6-pro')).toBe('made by Xiaomi');
    expect(cardModelLine('DeepSeek V4.1 Flash', 'deepseek-ai/deepseek-v4.1-flash-1017')).toBe('made by DeepSeek');
    expect(cardModelLine('Red Horde', 'z-ai/glm-5.3')).toBe('GLM 5.3');
    expect(cardModelLine('Bot', 'scripted')).toBe('a scripted opponent');
    expect(cardModelLine('local', 'my-model')).toBe('my-model');
    expect(cardModelLine('my-model', 'my-model')).toBe('');
    expect(quoteByline('GPT-6 Luna', 'openai/gpt-6-luna', 'first wake-up')).toEqual(['GPT-6 Luna', 'first wake-up']);
    expect(quoteByline('Red Horde', 'z-ai/glm-5.3', '')).toEqual(['Red Horde', 'GLM 5.3']);
    expect(quoteByline('Blue', 'scripted', 'program raider')).toEqual(['Blue', 'program raider']);
    expect(quoteByline('MiniMax M4', 'minimax/m4', 'MiniMax wake-up at 0:43')).toEqual(['MiniMax M4', 'wake-up at 0:43']);
    expect(modelMaker('some-lab/x')).toBe('Some Lab');
    expect(modelMaker('plain')).toBeNull();
  });
});
