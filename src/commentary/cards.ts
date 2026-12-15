// The words on a cut's cards, for spectators: where a quote is from in match time rather than ticks, a model by
// its short name rather than its catalogue id, and the commentator named as such on the title card. Shared by the
// viewer and the renderer, which draw the same cards. Old shots files say "wake-up at tick 600"; these read them.
import { tidyModelId } from '../model-name';
import { matchClock } from '../replay/bot-names';

/** A model as people know it: "anthropic/claude-opus-5.5" is "Claude Opus 5.5"; a name without a maker stays as it is. */
export function shortModel(model: string): string { return model.includes('/') ? tidyModelId(model) : model; }

/** The title card's byline: "Commentary: Claude Opus 5.5", or nothing when there is no author. */
export function commentaryByline(author: string | undefined): string {
  const who = (author ?? '').trim();
  return who ? `Commentary: ${shortModel(who)}` : '';
}

/**
 * Where a quote is from, in spectator words: "wake-up at tick 0" is "first wake-up" when that was the faction's first,
 * other ticks become match time ("notes at 1:05"). `firstWake`: the tick of the faction's first wake-up, if known.
 */
export function quoteSource(source: string, firstWake?: number): string {
  const s = source.trim();
  const wake = /^wake-up at tick (\d+)$/i.exec(s);
  if (wake && firstWake !== undefined && Number(wake[1]) === firstWake) return 'first wake-up';
  return s.replace(/\bat tick (\d+)/gi, (_m, t: string) => (Number(t) === 0 ? 'at the start' : `at ${matchClock(Number(t))}`))
    .replace(/\btick (\d+)/gi, (_m, t: string) => matchClock(Number(t)));
}

/** A quote as a viewer reads it: the agents write Markdown, so its marks (**bold**, _stress_, `code`, a heading's #) go;
 *  the words stay exactly as written. */
export function quoteText(text: string): string {
  return text.trim()
    .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, '$2')
    .replace(/(^|[\s(])([*_])(?=\S)([^*_\n]*?\S)\2(?=[\s.,;:!?)]|$)/g, '$1$3')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*[-*]\s+/gm, '');
}
