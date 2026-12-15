// A finished match's interest score and pitch (src/commentary/interest.ts), worked out by the Worker from the saved
// replay when the match ends, and kept in the match's row (interest, pitch, interest_json). The pitch is one call to
// a cheap model through the gateway; if that fails the score is the replay's signals alone. None of it is ever
// passed to a commentator.
import { HARNESS } from '../../src/config';
import { PRICES, usd } from '../../src/harness/spend';
import { PITCH_SYSTEM, combine, interestSignals, pitchInput, readPitch, type Interest } from '../../src/commentary/interest';
import { parseReplay } from '../../src/replay/reader';
import { AI_URL, aiFetch, usageOf } from './ai';
import type { Env } from './env';

/** Scores match `id` from its replay in R2 and writes the row. Null when it has no replay. Never throws for a failed
 *  model call: the signals' score stands then, with no pitch. */
export async function scoreMatch(env: Env, id: string, fetcher: typeof fetch = fetch): Promise<Interest | null> {
  const row = await env.DB.prepare('SELECT replay_key FROM matches WHERE id = ?').bind(id).first<{ replay_key: string | null }>();
  if (!row?.replay_key) return null;
  const object = await env.REPLAYS.get(row.replay_key);
  if (!object) return null;
  const replay = parseReplay(new Uint8Array(await object.arrayBuffer()));
  const signals = interestSignals(replay);
  const C = HARNESS.interest;
  let answer: ReturnType<typeof readPitch> = null, spent: number | null | undefined;
  // A match no model played (a scripted test) has no agents' words to pitch: the signals alone score it.
  const agents = replay.header.factions.some((f) => f.model && f.model !== 'scripted');
  if (agents) try {
    const body = { model: C.model, max_tokens: C.maxTokens, messages: [{ role: 'system', content: PITCH_SYSTEM }, { role: 'user', content: pitchInput(replay, signals, C.perSide, C.chars) }] };
    const res = await aiFetch(new Request(`${AI_URL}/chat/completions`, {
      method: 'POST', body: JSON.stringify(body),
      headers: { 'content-type': 'application/json', 'cf-aig-metadata': JSON.stringify({ app: 'ore-wars', faction: 'interest', match: id }) },
    }), env, fetcher);
    if (res.ok) {
      const completion = await res.json() as { choices?: { message?: { content?: unknown } }[] };
      const text = completion.choices?.[0]?.message?.content;
      answer = typeof text === 'string' ? readPitch(text) : null;
      const u = usageOf(completion);
      spent = u ? usd({ calls: 1, ...u }, PRICES[C.model]) : null;
    } else {
      console.error(`interest ${id}: the pitch model answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
    }
  } catch (e) {
    console.error(`interest ${id}: no pitch: ${String((e as Error)?.message ?? e).slice(0, 200)}`);
  }
  const interest = combine(signals, answer, answer ? C.model : undefined, answer ? spent : undefined);
  await env.DB.prepare('UPDATE matches SET interest = ?, pitch = ?, interest_json = ? WHERE id = ?')
    .bind(interest.score, interest.pitch, JSON.stringify(interest), id).run();
  return interest;
}
