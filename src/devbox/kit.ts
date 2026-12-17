// `orewar` for a team playing from its own machine (the centaur arena: docs/decisions-centaur.md): the commands that
// are the kit's own, beside the game's. A team is in one challenge at a time, and the kit remembers which.
//
//   orewar challenge [--name <team>] [--site <url>] [--invite <code>]   make a challenge; prints the link to send
//   orewar accept <code or link> [--name <team>]                         take up a challenge someone sent you
//   orewar wait [--next_wake <ticks>] [--keepalive <minutes>] [--out <file>]
//                                         end your turn (if one is open) and hold until your next wake-up, then
//                                         print its report; before the match, hold until both teams are waiting
//   orewar ping                           say you are still there: keeps a turn open while you think
//   orewar view                           the link to your own viewer of the match, as your side knows it
//   orewar leave                          forget the challenge on this machine
//
// What it remembers is one small file: the site, the challenge's code, the team's token and the newest turn it has
// read. OREWAR_CONFIG names the file (default: orewar/team.json in the user's config folder), so two teams can be
// played from one machine. A dev box sets OREWAR_GAME_URL instead, and none of this is used there.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { CHALLENGES_PATH, CHALLENGE_CODE, challengeApiPath, challengeDoorPath, teamViewPath, type AcceptChallengeResponse, type CreateChallengeResponse } from '../server/api';
import type { WaitReply } from '../harness/team';

type Out = (text: string) => void;
export interface KitEnv { OREWAR_SITE?: string; OREWAR_CONFIG?: string; XDG_CONFIG_HOME?: string; HOME?: string }
/** What the kit remembers of the team's challenge. `seen`: the newest turn whose report `orewar wait` has printed. */
export interface TeamFile { site: string; code: string; token: string; name: string; seen: number }

export const DEFAULT_SITE = 'https://orewars.ai';
export const KIT_COMMANDS = new Set(['challenge', 'accept', 'wait', 'ping', 'view', 'leave']);
export const KIT_HELP = [
  'Team commands (playing from your own machine):',
  '  challenge          make a challenge and print the link to send the other team (--name <team>, --site <url>)',
  '  accept <code>      take up a challenge you were sent (--name <team>)',
  '  wait               end your turn and hold until your next wake-up, then print its report (--next_wake <ticks>, --keepalive <minutes>, --out <file>)',
  '  ping               say you are still there: keeps your turn open while you think',
  '  view               print the private link to your own viewer of the match: what your side knows, live',
  '  leave              forget the challenge on this machine',
].join('\n');

export const teamFilePath = (env: KitEnv): string => env.OREWAR_CONFIG || join(env.XDG_CONFIG_HOME || join(env.HOME || homedir(), '.config'), 'orewar', 'team.json');

/** The team's challenge as the kit last saved it; null when there is none (or the file cannot be read). */
export function loadTeam(env: KitEnv): TeamFile | null {
  try {
    const v = JSON.parse(readFileSync(teamFilePath(env), 'utf8')) as Partial<TeamFile>;
    if (typeof v.site !== 'string' || typeof v.code !== 'string' || typeof v.token !== 'string') return null;
    return { site: v.site, code: v.code, token: v.token, name: typeof v.name === 'string' ? v.name : '', seen: typeof v.seen === 'number' ? v.seen : 0 };
  } catch { return null; }
}
function saveTeam(env: KitEnv, team: TeamFile): void {
  const file = teamFilePath(env);
  mkdirSync(dirname(file), { recursive: true });
  // The token is the team's way into its match: the file is the owner's alone.
  writeFileSync(file, JSON.stringify(team, null, 2) + '\n', { mode: 0o600 });
}
const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');
/** The team's key to its own viewer: the site keeps only its token's hash, and works the key out from that
 *  (cloud/src/challenge.ts viewKeyOf). It opens the view and takes no command. */
export const viewKey = (token: string): string => sha256(`view:${sha256(token)}`);
/** The link to the team's own viewer. The key is after the `#`: a browser never sends that part to a server. */
export const viewLink = (team: TeamFile): string => team.site + teamViewPath(team.code, viewKey(team.token));

/** Where a team's game commands go: the door of its challenge's match. */
export const doorOf = (team: TeamFile): string => team.site + challengeDoorPath(team.code);

/** `--flag value` pairs and the bare words, with dashes in a flag's name read as underscores (as models write them). */
function flags(args: string[]): { named: Record<string, string>; bare: string[] } {
  const named: Record<string, string> = {}, bare: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith('--')) { bare.push(a); continue; }
    const eq = a.indexOf('='), key = (eq < 0 ? a.slice(2) : a.slice(2, eq)).replace(/-/g, '_');
    if (eq >= 0) named[key] = a.slice(eq + 1);
    else if (i + 1 < args.length && !args[i + 1].startsWith('--')) named[key] = args[++i];
    else named[key] = '';
  }
  return { named, bare };
}
const siteOf = (text: string): string | null => { try { const u = new URL(text); return u.protocol === 'https:' || u.protocol === 'http:' ? u.origin : null; } catch { return null; } };
const sleep = (ms: number): Promise<void> => new Promise((ok) => setTimeout(ok, ms));
const when = (ms: number): string => new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z');

export interface KitOptions {
  /** Progress while a command holds ("waiting for the other team"): not part of its answer. Default: nowhere. */
  note?: Out;
  /** How many times in a row `wait` may fail to reach the site before it gives up. Default 20 (about five minutes). */
  retries?: number;
  /** Stands in for the pause between two tries. For tests. */
  pause?: (ms: number) => Promise<void>;
}

/** Runs one of KIT_COMMANDS. Exit status as `orewar`'s: 0 done, 1 refused (the text says why), 2 nothing was run. */
export async function kit(cmd: string, args: string[], env: KitEnv, out: Out, cwd: string, o: KitOptions = {}): Promise<number> {
  const note = o.note ?? (() => {}), pause = o.pause ?? sleep;
  const { named, bare } = flags(args);
  const post = async (url: string, body: unknown, token?: string): Promise<{ status: number; json: Record<string, unknown> }> => {
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
    return { status: res.status, json: (await res.json().catch(() => ({}))) as Record<string, unknown> };
  };
  const said = (json: Record<string, unknown>, status: number): string => String(json.error ?? json.text ?? `the site answered ${status}`);

  if (cmd === 'leave') {
    const file = teamFilePath(env);
    if (!existsSync(file)) { out('There is no challenge on this machine.'); return 0; }
    rmSync(file);
    out('Forgotten. (A match already begun plays on by your bots\' programs.)');
    return 0;
  }

  if (cmd === 'challenge' || cmd === 'accept') {
    const link = cmd === 'accept' ? bare[0] ?? '' : '';
    const site = (named.site || (link && siteOf(link)) || env.OREWAR_SITE || DEFAULT_SITE).replace(/\/$/, '');
    if (!siteOf(site)) { out(`--site: "${site}" is not an http(s) address`); return 2; }
    const name = (named.name ?? '').trim();
    if (!name) { out(`name your team: orewar ${cmd}${cmd === 'accept' ? ' <code>' : ''} --name "<your team's name>"`); return 2; }
    let code = '';
    if (cmd === 'accept') {
      code = (siteOf(link) ? new URL(link).pathname.split('/').filter(Boolean).pop() ?? '' : link).trim().toLowerCase();
      if (!CHALLENGE_CODE.test(code)) { out('say which challenge: orewar accept <its 12-character code, or the link you were sent> --name "<your team\'s name>"'); return 2; }
    }
    let r;
    try { r = await post(site + (cmd === 'accept' ? `${challengeApiPath(code)}/accept` : CHALLENGES_PATH), { name, ...(named.invite ? { invite: named.invite } : {}) }); }
    catch (e) { out(`cannot reach ${site}: ${(e as Error).message}`); return 2; }
    if (r.status !== 200 && r.status !== 201) { out(`not ${cmd === 'accept' ? 'accepted' : 'made'}: ${said(r.json, r.status)}`); return 1; }
    const made = r.json as unknown as CreateChallengeResponse | AcceptChallengeResponse;
    saveTeam(env, { site, code: made.code, token: made.token, name, seen: 0 });
    const page = `${site}/c/${made.code}`;
    out(cmd === 'accept'
      ? [`Accepted: ${name} plays challenge ${made.code} (${page}).`, 'Run `orewar wait` when you are ready: the match begins when both teams are waiting, and `orewar wait` then prints your first report.', `The challenge lapses at ${when(made.expires)} if the match has not begun.`, '`orewar view` gives the link to your own viewer of the match.'].join('\n')
      : [`Challenge ${made.code} is open until ${when(made.expires)}.`, `Send the other team this link: ${page}`, `They take it up with: orewar accept ${made.code}${site === DEFAULT_SITE ? '' : ` --site ${site}`} --name "<their team's name>"`, 'Then run `orewar wait`: the match begins when both teams are waiting, and `orewar wait` then prints your first report.', '`orewar view` gives the link to your own viewer of the match.'].join('\n'));
    return 0;
  }

  const team = loadTeam(env);
  if (!team) { out('You are in no challenge on this machine: `orewar challenge --name "<team>"` makes one, `orewar accept <code> --name "<team>"` takes one up.'); return 2; }
  const door = doorOf(team);

  if (cmd === 'view') {
    out([
      `Your team's own viewer of the match, live and as your side knows it: ${viewLink(team)}`,
      'It is private: anyone with this link sees what your side sees (but can give no orders). Give it to the people on your team only.',
    ].join('\n'));
    return 0;
  }

  if (cmd === 'ping') {
    let r;
    try { r = await post(`${door}/ping`, {}, team.token); } catch (e) { out(`cannot reach ${team.site}: ${(e as Error).message}`); return 2; }
    out(said(r.json, r.status));
    return r.status === 200 ? 0 : 2;
  }

  // wait
  const body: { next_wake?: number; keepalive?: number } = {};
  for (const k of ['next_wake', 'keepalive'] as const) {
    if (named[k] === undefined) continue;
    const n = Number(named[k]);
    if (named[k] === '' || !Number.isFinite(n) || n <= 0 || (k === 'next_wake' && !Number.isInteger(n))) { out(`--${k}: must be a ${k === 'next_wake' ? 'whole number of ticks' : 'number of minutes'}`); return 2; }
    body[k] = n;
  }
  const max = o.retries ?? 20;
  let told = '', failures = 0, ended = false;
  for (;;) {
    let r;
    // next_wake ends the turn in hand, once: sent until the game has answered, and no more after.
    try { r = await post(`${door}/wait`, { seen: team.seen, ...(ended ? {} : body.next_wake !== undefined ? { next_wake: body.next_wake } : {}), ...(body.keepalive !== undefined ? { keepalive: body.keepalive } : {}) }, team.token); }
    catch (e) {
      if (++failures > max) { out(`cannot reach ${team.site}: ${(e as Error).message}. Your turn, if one is open, is still open: run \`orewar wait\` again.`); return 2; }
      if (failures === 1) note(`cannot reach ${team.site}: trying again`);
      await pause(Math.min(15_000, 1000 * failures));
      continue;
    }
    if (r.status !== 200) {
      // Refused for good (no such challenge, not this team's token, expired): nothing to wait for.
      if (r.status < 500 && r.status !== 429) { out(said(r.json, r.status)); return 2; }
      if (++failures > max) { out(`${team.site} keeps answering ${r.status}. Your turn, if one is open, is still open: run \`orewar wait\` again.`); return 2; }
      await pause(Math.min(15_000, 1000 * failures));
      continue;
    }
    failures = 0;
    const reply = r.json as WaitReply;
    if (reply.error) { out(`Your turn is still open: ${reply.error}`); return 1; }
    ended = true;
    if (reply.over !== undefined) { out(reply.over); return 0; }
    if (reply.report !== undefined && reply.turn !== undefined) {
      saveTeam(env, { ...team, seen: reply.turn });
      const foot = `(Turn ${reply.turn}. Your clock is running: end the turn with \`orewar wait\`. ${reply.keepalive ?? 5} min of silence ends it for you; \`orewar ping\` keeps it open.)`;
      const text = [...(reply.text ? [reply.text, ''] : []), reply.report, '', foot].join('\n');
      if (named.out) {
        const file = resolve(cwd, named.out);
        try { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text + '\n'); }
        catch (e) { out(text); out(`(the report could not be written to ${file}: ${(e as Error).message})`); return 0; }
        out(`You are awake: turn ${reply.turn}. Its report is in ${file}. ${foot}`);
      } else out(text);
      return 0;
    }
    if (reply.text && reply.text !== told) { told = reply.text; note(reply.text); }
    if (reply.retry) await pause(Math.min(60, Math.max(0.2, reply.retry)) * 1000);
  }
}
