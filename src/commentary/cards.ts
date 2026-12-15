// The words on a cut's cards, for spectators: where a quote is from in match time rather than ticks, a model by
// its short name rather than its catalogue id, and the commentator named as such on the title card. Shared by the
// viewer and the renderer, which draw the same cards. Old shots files say "wake-up at tick 600"; these read them.
import { modelMaker, plainSideName, tidyModelId } from '../model-name';
import { matchClock } from '../replay/bot-names';

/** A model as people know it: "anthropic/claude-opus-5.5" is "Claude Opus 5.5"; a name without a maker stays as it is. */
export function shortModel(model: string): string { return model.includes('/') ? tidyModelId(model) : model; }

/** The second line of a faction's card, under its name: the model when the name is not already the model's
 *  ("Red Horde" / "GLM 5.3"), else who made it ("MiMo V2.6 Pro" / "made by Xiaomi"), so the card never says a name twice. */
export function cardModelLine(name: string, model: string | null | undefined): string {
  if (!model || model === 'scripted') return 'a scripted opponent';
  const label = shortModel(model);
  if (!plainSideName(name, label) && !plainSideName(label, name)) return label;
  const maker = modelMaker(model);
  return maker ? `made by ${maker}` : '';
}

/** The words under a quote: the faction's name, its model where the name is not already the model, and where the words are from. */
export function quoteByline(name: string, model: string | null | undefined, source: string): string[] {
  const label = model && model !== 'scripted' ? shortModel(model) : '';
  // "MiniMax wake-up at 0:43" under "MiniMax M4" says the name twice: the source loses its leading name.
  const first = name.trim().split(/\s+/)[0] ?? '', where = first && source.toLowerCase().startsWith(`${first.toLowerCase()} `) ? source.slice(first.length).trim() : source;
  return [name, label && !plainSideName(name, label) && !plainSideName(label, name) ? label : '', where].filter(Boolean);
}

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
