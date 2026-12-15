// A finished match's interest score, tagline and story (src/commentary/interest.ts), worked out by the Worker from the
// saved replay when the match ends, and kept in the match's row (interest, auto_tagline, auto_story, interest_json).
// The words and half the score come from one call to a cheap model through the gateway; if that fails the score is
// the replay's signals alone, with no words. None of it is ever passed to a commentator.
import { HARNESS } from '../../src/config';
import { PRICES, usd } from '../../src/harness/spend';
import { INTEREST_SYSTEM, combine, interestSignals, interestInput, readInterest, type Interest } from '../../src/commentary/interest';
import { parseReplay } from '../../src/replay/reader';
import { valueTally } from '../../src/replay/tally';
import { sideNames, tidyModelId } from '../../src/model-name';
import { AI_URL, aiFetch, usageOf } from './ai';
import type { Env } from './env';

/** Scores match `id` from its replay in R2 and writes the row. Null when it has no replay. Never throws for a failed
 *  model call: the signals' score stands then, with no tagline or story. */
export async function scoreMatch(env: Env, id: string, fetcher: typeof fetch = fetch): Promise<Interest | null> {
  const row = await env.DB.prepare('SELECT replay_key FROM matches WHERE id = ?').bind(id).first<{ replay_key: string | null }>();
  if (!row?.replay_key) return null;
  const object = await env.REPLAYS.get(row.replay_key);
  if (!object) return null;
  const replay = parseReplay(new Uint8Array(await object.arrayBuffer()));
  const signals = interestSignals(replay);
  const C = HARNESS.interest;
  let answer: ReturnType<typeof readInterest> = null, spent: number | null | undefined;
  // A match no model played (a scripted test) has no agents' words to read: the signals alone score it.
  const agents = replay.header.factions.some((f) => f.model && f.model !== 'scripted');
  if (agents) try {
    // The sides by the names the pages use: the players' labels where a side's own name adds nothing.
    const labels = new Map((await env.DB.prepare('SELECT model, label FROM players').all<{ model: string; label: string }>()).results.map((p) => [p.model, p.label]));
    const names = sideNames(replay.header.factions, (model) => (!model || model === 'scripted' ? 'Scripted' : labels.get(model) ?? tidyModelId(model)));
    const body = { model: C.model, max_tokens: C.maxTokens, messages: [{ role: 'system', content: INTEREST_SYSTEM }, { role: 'user', content: interestInput(replay, signals, C.perSide, C.chars, names) }] };
    const res = await aiFetch(new Request(`${AI_URL}/chat/completions`, {
      method: 'POST', body: JSON.stringify(body),
      headers: { 'content-type': 'application/json', 'cf-aig-metadata': JSON.stringify({ app: 'ore-wars', faction: 'interest', match: id }) },
    }), env, fetcher);
    if (res.ok) {
      const completion = await res.json() as { choices?: { message?: { content?: unknown } }[] };
      const text = completion.choices?.[0]?.message?.content;
      answer = typeof text === 'string' ? readInterest(text, signals.ticks) : null;
      const u = usageOf(completion);
      spent = u ? usd({ calls: 1, ...u }, PRICES[C.model]) : null;
    } else {
      console.error(`interest ${id}: the model answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
    }
  } catch (e) {
    console.error(`interest ${id}: no model answer: ${String((e as Error)?.message ?? e).slice(0, 200)}`);
  }
  const interest = combine(signals, answer, answer ? C.model : undefined, answer ? spent : undefined);
  // What each side destroyed and captured: the tournament tiebreak (src/server/tournament.ts).
  await env.DB.prepare('UPDATE matches SET interest = ?, pitch = NULL, auto_tagline = ?, auto_story = ?, interest_json = ?, tally = ? WHERE id = ?')
    .bind(interest.score, interest.tagline ?? null, interest.story ?? null, JSON.stringify(interest), JSON.stringify(valueTally(replay)), id).run();
  return interest;
}
