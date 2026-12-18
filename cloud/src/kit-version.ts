// The kit's version check (Nick's sketch: "The kit checks its version against the server on every call"). Every
// request of the `orewar` kit says which release it was built at (KIT_HEADER); a kit built before the server's newest
// release is refused, with the release notes it has not seen and the one line that updates it, so a team hears of a
// change to the rules or the API the way a dev-box player does in its update turn. A request without the header (a
// browser, a script of the team's own) is not checked: the check is for the kit's sake, not a gate.
//
// Nothing from Workers or Node here: the Worker and its stand-in both use it.
import { KIT_HEADER, KIT_UPDATE } from '../../src/server/api';
import { AGENT_VERSION, releaseNotesText, releasesSince } from '../../src/harness/releases';

/** How much of the notes is sent: the newest are at the end, and the kit's own `orewar help` has the rest. */
const NOTES_CHARS = 6_000;

/** What an outdated kit is told, or null when the request is from a kit that is up to date (or from no kit). */
export function outdated(request: Request, current = AGENT_VERSION): Response | null {
  const said = request.headers.get(KIT_HEADER);
  if (said === null) return null;
  const built = Number(said);
  if (Number.isInteger(built) && built >= current) return null;
  const since = Number.isInteger(built) && built > 0 ? built : 0;
  let notes = releaseNotesText(releasesSince(since));
  if (notes.length > NOTES_CHARS) notes = `… (older notes cut)\n${notes.slice(-NOTES_CHARS)}`;
  const text = [
    `Your orewar kit is out of date: it was built at release ${Number.isInteger(built) ? built : '(unknown)'}, and the game is at release ${current}. Update it with:`,
    `  ${KIT_UPDATE}`,
    'and run the command again. What changed since your kit was built:',
    '',
    notes || '(nothing a player needs to hear of)',
  ].join('\n');
  return Response.json({ error: text, text, isError: true }, { status: 426, headers: { 'cache-control': 'no-store' } });
}
