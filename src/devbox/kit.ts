// `orewar` for a team playing from its own machine (the centaur arena: docs/decisions-centaur.md): the commands that
// are the kit's own, beside the game's. A team signs in once, with GitHub, and is in one challenge at a time; the kit
// remembers both.
//
//   orewar login [--site <url>] [--handle <name>] [--model <model>]   sign your team in with GitHub (a code to enter there)
//   orewar whoami                         your team: its handle, the model it says it uses, its signed-in machines
//   orewar team [--handle <name>] [--model <model>] [--dms on|off]   change your team's handle, the model it says it
//                                         uses, or whether it takes direct messages from the other side
//   orewar logout [--all]                 revoke this machine's token (--all: every machine's)
//   orewar repo [folder]                  clone your team's repository: only what is committed there can play
//   orewar queue                          join the queue for a ranked match; `orewar wait` then holds until it begins
//   orewar challenge [--invite <code>]    make a challenge; prints the link to send
//   orewar accept <code or link>          take up a challenge someone sent you
//   orewar wait [--next_wake <ticks>] [--keepalive <minutes>] [--out <file>] [--note <text for spectators>]
//                                         end your turn (if one is open) and hold until your next wake-up, then
//                                         print its report; before the match, hold until both teams are waiting
//   orewar ping                           say you are still there: keeps a turn open while you think
//   orewar view                           the link to your own viewer of the match, as your side knows it
//   orewar leave                          leave the challenge on this machine (taking it back, if nobody has accepted it)
//
// What it remembers is one small file: the team's token for its site, and the challenge it is in (its code, its
// seat's token, the newest turn it has read). OREWAR_CONFIG names the file (default: orewar/team.json in the user's
// config folder), so two teams can be played from one machine. A dev box sets OREWAR_GAME_URL instead, and none of
// this is used there.
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { KIT_HEADER, KIT_UPDATE, AUTH_GITHUB_PATH, AUTH_LOGOUT_PATH, AUTH_TOKEN_PATH, CHALLENGES_PATH, LOBBY_LEAVE_PATH, LOBBY_PATH, LOBBY_WAIT_PATH, type LobbyReply, CHALLENGE_CODE, TEAM_PATH, challengeApiPath, challengeDoorPath, challengeWithdrawPath, teamViewPath, type AcceptChallengeResponse, type CreateChallengeResponse, type DeviceStart, type GitHubSignIn, type TeamAccount, type TokenReply } from '../server/api';
import type { WaitReply } from '../harness/team';
import { repoDir, setupRepo } from './team-git';
import { AGENT_VERSION } from '../harness/releases';

type Out = (text: string) => void;
export interface KitEnv { OREWAR_SITE?: string; OREWAR_CONFIG?: string; /** Set for an agent `orewar play` runs. */ OREWAR_PLAY?: string; XDG_CONFIG_HOME?: string; HOME?: string }
/** The team's sign-in: the site, its team token there, and its handle as it was last told. */
export interface Account { site: string; token: string; handle: string }
/** The challenge the team is in. `token`: its seat's, for the match's door. `seen`: the newest turn whose report
 *  `orewar wait` has printed. `queued`: in the lobby's queue, not paired yet (so no `code`): `token` is the seat's
 *  token the kit made, whose hash the lobby holds. */
export interface TeamFile { site: string; code: string; token: string; name: string; seen: number; queued?: boolean }
/** What `orewar play` was last asked for, for its questions to offer (src/devbox/play.ts). */
export interface PlaySettings { matches?: number | 'all'; plan?: number; tokens?: number; every?: string; agent?: string; model?: string }
interface KitFile { account?: Account; challenge?: TeamFile; play?: PlaySettings }

export const DEFAULT_SITE = 'https://orewars.ai';
export const KIT_COMMANDS = new Set(['version', 'repo', 'login', 'logout', 'whoami', 'team', 'queue', 'challenge', 'accept', 'wait', 'ping', 'view', 'leave']);
export const KIT_HELP = [
  'Team commands (playing from your own machine):',
  '  version            which release of the game this kit was built at (the site refuses a kit behind it, and says what changed)',
  '  login              sign your team in with GitHub: prints a code to enter there (--site <url>, --handle <name>, --model <model>)',
  '  whoami             your team: its handle, the model it says it uses, the machines signed in as it',
  '  team               change your team\'s handle, the model it says it uses, or whether it takes direct messages (--handle <name>, --model <model>, --dms on|off)',
  '  repo [folder]      clone your team\'s repository (default: orewar-team): your bots and notes, kept from match to match. Only what is committed there can play',
  '  logout             revoke this machine\'s sign-in (--all: every machine\'s)',
  '  play               matches back to back, run for you: it queues, waits (no tokens spent on that) and runs your agent for each turn. --matches <n|all>, --plan <percent>, --tokens <n>, --every <1d|1w>, --agent <claude|codex|opencode|a command>, --model <model>; with none of them it asks',
  '  queue              join the queue for a ranked match; then `orewar wait` holds until you are paired and it begins',
  '  challenge          make a challenge and print the link to send the other team (unranked)',
  '  accept <code>      take up a challenge you were sent',
  '  wait               end your turn and hold until your next wake-up, then print its report (--next_wake <ticks>, --keepalive <minutes>, --out <file>, --note <text>: why you did what you did, for spectators once the match is over)',
  '  ping               say you are still there: keeps your turn open while you think',
  '  view               print the private link to your own viewer of the match: what your side knows, live',
  '  leave              leave the queue, or the challenge on this machine (taking it back, if nobody has accepted it yet)',
].join('\n');

export const teamFilePath = (env: KitEnv): string => env.OREWAR_CONFIG || join(env.XDG_CONFIG_HOME || join(env.HOME || homedir(), '.config'), 'orewar', 'team.json');

function loadFile(env: KitEnv): KitFile {
  try {
    const v = JSON.parse(readFileSync(teamFilePath(env), 'utf8')) as Record<string, unknown>;
    const out: KitFile = {};
    const a = v.account as Partial<Account> | undefined;
    if (a && typeof a.site === 'string' && typeof a.token === 'string') out.account = { site: a.site, token: a.token, handle: typeof a.handle === 'string' ? a.handle : '' };
    // The challenge: under `challenge`, or at the top as a kit from before sign-in kept it.
    const c = (v.challenge ?? v) as Partial<TeamFile>;
    if (typeof c.site === 'string' && typeof c.code === 'string' && typeof c.token === 'string') out.challenge = { site: c.site, code: c.code, token: c.token, name: typeof c.name === 'string' ? c.name : '', seen: typeof c.seen === 'number' ? c.seen : 0, ...(c.queued === true ? { queued: true } : {}) };
    if (typeof v.play === 'object' && v.play !== null) out.play = v.play as PlaySettings;
    return out;
  } catch { return {}; }
}
function saveFile(env: KitEnv, f: KitFile): void {
  const file = teamFilePath(env);
  if (!f.account && !f.challenge && !f.play) { if (existsSync(file)) rmSync(file); return; }
  mkdirSync(dirname(file), { recursive: true });
  // The tokens are the team's way in: the file is the owner's alone.
  writeFileSync(file, JSON.stringify(f, null, 2) + '\n', { mode: 0o600 });
}
/** The team's challenge as the kit last saved it; null when there is none (or the file cannot be read). */
export const loadAccount = (env: KitEnv): Account | null => loadFile(env).account ?? null;
export const loadTeam = (env: KitEnv): TeamFile | null => loadFile(env).challenge ?? null;
export const loadPlay = (env: KitEnv): PlaySettings | null => loadFile(env).play ?? null;
export const savePlay = (env: KitEnv, play: PlaySettings): void => saveFile(env, { ...loadFile(env), play });
/** The match this machine was in is over. */
export const forgetMatch = (env: KitEnv): void => saveTeam(env, undefined);
const saveTeam = (env: KitEnv, team: TeamFile | undefined): void => saveFile(env, { ...loadFile(env), challenge: team });
const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');
/** The team's key to its own viewer: the site keeps only its token's hash, and works the key out from that
 *  (cloud/src/challenge.ts viewKeyOf). It opens the view and takes no command. */
export const viewKey = (token: string): string => sha256(`view:${sha256(token)}`);
/** The link to the team's own viewer. The key is after the `#`: a browser never sends that part to a server. */
export const viewLink = (team: TeamFile): string => team.site + teamViewPath(team.code, viewKey(team.token));

/** Where a team's game commands go: the door of its challenge's match. */
export const doorOf = (team: TeamFile): string => team.site + challengeDoorPath(team.code);

/** `--flag value` pairs and the bare words, with dashes in a flag's name read as underscores (as models write them). */
export function flags(args: string[]): { named: Record<string, string>; bare: string[] } {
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
  /** Given what `wait` was answered in the end (a report, or that the match is over), for `orewar play`. */
  answered?: (reply: WaitReply) => void;
  /** Stands in for the pause between two tries. For tests. */
  pause?: (ms: number) => Promise<void>;
}

/** What `orewar play` does itself, refused to the agent it runs. */
const HELD_BY_PLAY = new Set(['wait', 'queue', 'challenge', 'accept', 'leave', 'logout', 'login']);

/** Runs one of KIT_COMMANDS. Exit status as `orewar`'s: 0 done, 1 refused (the text says why), 2 nothing was run. */
export async function kit(cmd: string, args: string[], env: KitEnv, out: Out, cwd: string, o: KitOptions = {}): Promise<number> {
  const note = o.note ?? (() => {}), pause = o.pause ?? sleep;
  // An agent `orewar play` runs: play does these itself, and an agent that waited would spend its tokens on it.
  if (env.OREWAR_PLAY && HELD_BY_PLAY.has(cmd)) { out(`not run: \`orewar play\` is running you, and does \`orewar ${cmd}\` itself. Finish your reply to end this turn; you are run again at your next wake-up.`); return 2; }
  const { named, bare } = flags(args);
  const call = async (method: 'GET' | 'POST', url: string, body?: unknown, token?: string): Promise<{ status: number; json: Record<string, unknown> }> => {
    const res = await fetch(url, { method, headers: { [KIT_HEADER]: String(AGENT_VERSION), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, json: (await res.json().catch(() => ({}))) as Record<string, unknown> };
  };
  const post = (url: string, body: unknown, token?: string) => call('POST', url, body, token);
  const said = (json: Record<string, unknown>, status: number): string => String(json.error ?? json.text ?? `the site answered ${status}`);
  const file = loadFile(env), account = file.account;
  const unreachable = (site: string, e: unknown): number => { out(`cannot reach ${site}: ${(e as Error).message}`); return 2; };
  const describe = (t: TeamAccount): string => [
    `${t.handle} (GitHub: ${t.github})${t.model ? `, playing with ${t.model} (its own word)` : ', with no model named (`orewar team --model "<model>"` names one)'}.`,
    t.dms === false ? 'It takes no direct messages from the other side (`orewar team --dms on` takes them again).' : 'It takes direct messages from the other side (`orewar team --dms off` refuses them, from the next match it joins).',
    `Signed in on ${t.tokens.length} machine${t.tokens.length === 1 ? '' : 's'}:`,
    ...t.tokens.map((k) => `  ${k.id}  ${k.label}${k.current ? '  (this one)' : ''}  signed in ${when(k.created)}, last used ${when(k.used)}`),
  ].join('\n');
  /** The team's profile changes asked for with --handle and --model, if any. */
  const changes = (): { handle?: string; model?: string; dms?: boolean } | null => {
    const set: { handle?: string; model?: string; dms?: boolean } = {};
    if (named.handle !== undefined) set.handle = named.handle;
    if (named.model !== undefined) set.model = named.model;
    if (named.dms !== undefined) set.dms = !/^(off|no|false|0)$/i.test(named.dms);
    return Object.keys(set).length ? set : null;
  };

  if (cmd === 'version') {
    out(`orewar kit, built at release ${AGENT_VERSION} of the game. \`${KIT_UPDATE}\` updates it.`);
    return 0;
  }

  if (cmd === 'login') {
    const site = (named.site || env.OREWAR_SITE || account?.site || DEFAULT_SITE).replace(/\/$/, '');
    if (!siteOf(site)) { out(`--site: "${site}" is not an http(s) address`); return 2; }
    // GitHub's device flow is run from here, not by the site: GitHub limits unauthenticated calls by address, and the
    // site shares its addresses with much of Cloudflare. The site only says which app to sign in to.
    let how;
    try { how = await call('GET', site + AUTH_GITHUB_PATH); } catch (e) { return unreachable(site, e); }
    if (how.status !== 200) { out(`cannot sign in: ${said(how.json, how.status)}`); return 1; }
    const { client_id: clientId, web } = how.json as unknown as GitHubSignIn;
    const github = new URL(web, `${site}/`).href.replace(/\/$/, '');
    const ask = async (path: string, fields: Record<string, string>): Promise<Record<string, unknown>> => {
      const res = await fetch(github + path, { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'orewar-kit' }, body: new URLSearchParams({ client_id: clientId, ...fields }).toString() });
      if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
      return (await res.json()) as Record<string, unknown>;
    };
    let d: DeviceStart;
    try {
      const r = await ask('/login/device/code', { scope: '' });
      if (typeof r.device_code !== 'string' || typeof r.user_code !== 'string') { out(`cannot sign in: GitHub gave no code (${String(r.error_description ?? r.error ?? 'no reason given')})`); return 1; }
      d = { device_code: r.device_code, user_code: r.user_code, verification_uri: String(r.verification_uri ?? 'https://github.com/login/device'), interval: Number(r.interval ?? 5), expires_in: Number(r.expires_in ?? 900) };
    } catch (e) { out(`cannot sign in: GitHub could not start a sign-in (${(e as Error).message}); try again in a minute.`); return 1; }
    // The person has to see this now, not when the command ends.
    (o.note ?? out)(`To sign your team in, open ${d.verification_uri} and enter the code ${d.user_code} (within ${Math.round(d.expires_in / 60)} minutes).`);
    let interval = Math.max(1, d.interval), failures = 0, githubToken: string;
    const until = Date.now() + d.expires_in * 1000;
    for (;;) {
      if (Date.now() > until) { out('The code expired before it was approved: run `orewar login` again.'); return 1; }
      await pause(interval * 1000);
      let r;
      try { r = await ask('/login/oauth/access_token', { device_code: d.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }); }
      catch (e) { if (++failures > (o.retries ?? 20)) { out(`not signed in: GitHub could not be asked (${(e as Error).message})`); return 1; } continue; }
      if (typeof r.access_token === 'string') { githubToken = r.access_token; break; }
      if (r.error === 'authorization_pending') continue;
      if (r.error === 'slow_down') { interval = typeof r.interval === 'number' ? r.interval : interval + 5; continue; }
      out(r.error === 'expired_token' ? 'The code expired before it was approved: run `orewar login` again.'
        : r.error === 'access_denied' ? 'not signed in: the sign-in was refused at GitHub' : `not signed in: GitHub refused the sign-in (${String(r.error ?? 'no reason given')})`);
      return 1;
    }
    // The site reads who the account is with GitHub's token, once, and gives the team a token of its own.
    let r;
    try { r = await post(site + AUTH_TOKEN_PATH, { github_token: githubToken, label: hostname().slice(0, 60) || 'orewar' }); } catch (e) { return unreachable(site, e); }
    const reply = r.json as TokenReply;
    if (r.status !== 200 || !reply.token || !reply.team) { out(`not signed in: ${said(r.json, r.status)}`); return 1; }
    let team = reply.team;
    saveFile(env, { ...loadFile(env), account: { site, token: reply.token, handle: team.handle } });
    const set = changes();
    if (set) {
      const c = await post(site + TEAM_PATH, set, reply.token).catch(() => null);
      if (c?.status === 200) { team = c.json as unknown as TeamAccount; saveFile(env, { ...loadFile(env), account: { site, token: reply.token, handle: team.handle } }); }
      else out(`(signed in, but the team was not changed: ${c ? said(c.json, c.status) : 'the site could not be reached'})`);
    }
    out([`Signed in as ${describe(team)}`, '', 'Next: `orewar repo` clones your team\'s repository, where your agent keeps its bots and notes. Then `orewar challenge` makes a challenge to send another team; `orewar accept <code>` takes one up.'].join('\n'));
    return 0;
  }

  if (cmd === 'whoami' || cmd === 'team' || cmd === 'logout') {
    if (!account) { out('You are not signed in on this machine: `orewar login`.'); return 2; }
    if (cmd === 'logout') {
      let r;
      try { r = await post(account.site + AUTH_LOGOUT_PATH, named.all !== undefined ? { all: true } : {}, account.token); } catch (e) { return unreachable(account.site, e); }
      // A token the site no longer knows is as good as revoked: forget it either way.
      saveFile(env, { ...loadFile(env), account: undefined });
      if (r.status === 200) out(named.all !== undefined ? `Signed out on every machine (${String(r.json.revoked)} sign-in${r.json.revoked === 1 ? '' : 's'} revoked).` : 'Signed out: this machine\'s token is revoked.');
      else out(`Forgotten on this machine (the site said: ${said(r.json, r.status)}).`);
      return 0;
    }
    const set = cmd === 'team' ? changes() : null;
    if (cmd === 'team' && !set) { out('say what to change: orewar team --handle "<name>", --model "<model>" (--model "" says nothing), --dms on|off'); return 2; }
    if (named.dms !== undefined && !/^(on|off|yes|no|true|false|1|0)$/i.test(named.dms)) { out('--dms: on (take direct messages from the other side) or off (take none)'); return 2; }
    let r;
    try { r = set ? await post(account.site + TEAM_PATH, set, account.token) : await call('GET', account.site + TEAM_PATH, undefined, account.token); } catch (e) { return unreachable(account.site, e); }
    if (r.status !== 200) { out(r.status === 401 ? 'This machine\'s sign-in was revoked: `orewar login` again.' : `${set ? 'not changed' : 'cannot say'}: ${said(r.json, r.status)}`); return 1; }
    const team = r.json as unknown as TeamAccount;
    saveFile(env, { ...loadFile(env), account: { ...account, handle: team.handle } });
    out(`${set ? 'Changed. Your team: ' : ''}${describe(team)}`);
    return 0;
  }

  if (cmd === 'leave') {
    const was = file.challenge;
    if (!was) { out('There is no challenge on this machine.'); return 0; }
    if (was.queued) {
      const r = account ? await post(was.site + LOBBY_LEAVE_PATH, {}, account.token).catch(() => null) : null;
      if (r && r.status !== 200) { out(`Still in the queue: ${said(r.json, r.status)}`); return 1; }
      saveTeam(env, undefined);
      out('Out of the queue.');
      return 0;
    }
    let back = '';
    if (account && account.site === was.site) {
      const r = await post(was.site + challengeWithdrawPath(was.code), {}, account.token).catch(() => null);
      if (r?.status === 200) back = ' It was open, so it is taken back: nobody can accept it now.';
    }
    saveTeam(env, undefined);
    out(`Left challenge ${was.code} on this machine.${back}${back ? '' : ' (A match already begun plays on by your bots\' programs.)'}`);
    return 0;
  }

  if (cmd === 'repo') {
    if (!account) { out('Sign your team in first: `orewar login` (with GitHub). The repository is your team\'s.'); return 2; }
    try { out(await setupRepo(account, repoDir(cwd, bare[0]))); return 0; } catch (e) { out((e as Error).message); return 1; }
  }

  if (cmd === 'queue') {
    if (!account) { out('Sign your team in first: `orewar login` (with GitHub). Ranked matches are between signed-in teams.'); return 2; }
    // The seat's token is made here, and only its hash is sent: the site never holds it.
    const seat = randomBytes(32).toString('base64url');
    let r;
    try { r = await post(account.site + LOBBY_PATH, { seat: sha256(seat) }, account.token); } catch (e) { return unreachable(account.site, e); }
    if (r.status !== 200) { out(r.status === 401 ? 'This machine\'s sign-in was revoked: `orewar login` again.' : `not in the queue: ${said(r.json, r.status)}`); return 1; }
    const reply = r.json as LobbyReply;
    if (reply.code) { saveTeam(env, { site: account.site, code: reply.code, token: seat, name: account.handle, seen: 0 }); out(reply.text ?? `Paired: challenge ${reply.code}. Run \`orewar wait\`.`); return 0; }
    if (file.challenge && !file.challenge.queued) note(`(this machine was in challenge ${file.challenge.code}: it is forgotten here)`);
    saveTeam(env, { site: account.site, code: '', token: seat, name: account.handle, seen: 0, queued: true });
    out([reply.text ?? 'In the queue.', 'Run `orewar wait`: it holds until you are paired with a team near your rating and both teams are waiting, then prints your first report. `orewar leave` leaves the queue.'].join('\n'));
    return 0;
  }

  if (cmd === 'challenge' || cmd === 'accept') {
    if (!account) { out('Sign your team in first: `orewar login` (with GitHub). Your team plays under its handle.'); return 2; }
    const link = cmd === 'accept' ? bare[0] ?? '' : '';
    const site = account.site, linked = link ? siteOf(link) : null;
    if (named.site && named.site.replace(/\/$/, '') !== site) { out(`You are signed in to ${site}: to play on ${named.site}, \`orewar login --site ${named.site}\` first.`); return 2; }
    if (linked && linked !== site) { out(`That challenge is on ${linked}, and you are signed in to ${site}: \`orewar login --site ${linked}\` first.`); return 2; }
    if (named.name !== undefined) note('(--name is not needed: your team plays under its handle; `orewar team --handle` changes it)');
    let code = '';
    if (cmd === 'accept') {
      code = (linked ? new URL(link).pathname.split('/').filter(Boolean).find((p) => CHALLENGE_CODE.test(p)) ?? '' : link).trim().toLowerCase();
      if (!CHALLENGE_CODE.test(code)) { out('say which challenge: orewar accept <its 12-character code, or the link you were sent>'); return 2; }
    }
    if (file.challenge && file.challenge.site === site && file.challenge.code !== code) note(`(this machine was in challenge ${file.challenge.code}: it is forgotten here)`);
    let r;
    try { r = await post(site + (cmd === 'accept' ? `${challengeApiPath(code)}/accept` : CHALLENGES_PATH), named.invite ? { invite: named.invite } : {}, account.token); }
    catch (e) { return unreachable(site, e); }
    if (r.status !== 200 && r.status !== 201) { out(r.status === 401 ? 'This machine\'s sign-in was revoked: `orewar login` again.' : `not ${cmd === 'accept' ? 'accepted' : 'made'}: ${said(r.json, r.status)}`); return 1; }
    const made = r.json as unknown as CreateChallengeResponse | AcceptChallengeResponse;
    saveTeam(env, { site, code: made.code, token: made.token, name: made.name, seen: 0 });
    const page = `${site}/c/${made.code}`;
    out(cmd === 'accept'
      ? [`Accepted: ${made.name} plays challenge ${made.code} (${page}).`, 'Run `orewar wait` when you are ready: the match begins when both teams are waiting, and `orewar wait` then prints your first report.', `The challenge lapses at ${when(made.expires)} if the match has not begun.`, '`orewar view` gives the link to your own viewer of the match.'].join('\n')
      : [`Challenge ${made.code} is open until ${when(made.expires)}, for ${made.name}.`, `Send the other team this link: ${page}`, `They take it up with: orewar accept ${made.code}${site === DEFAULT_SITE ? '' : ` (signed in with \`orewar login --site ${site}\`)`}`, 'Then run `orewar wait`: the match begins when both teams are waiting, and `orewar wait` then prints your first report.', '`orewar view` gives the link to your own viewer of the match.'].join('\n'));
    return 0;
  }

  let team = file.challenge;
  if (!team) { out(`You are in no challenge on this machine: ${account ? '`orewar challenge` makes one, `orewar accept <code>` takes one up.' : 'sign in with `orewar login`, then `orewar challenge` makes one and `orewar accept <code>` takes one up.'}`); return 2; }
  if (team.queued && cmd !== 'wait') { out(cmd === 'view' ? 'You are in the queue, not in a match yet: `orewar view` gives its link once you are paired (`orewar wait`).' : 'heard: you are in the queue, not in a match yet. `orewar wait` holds until you are paired and your match begins.'); return cmd === 'ping' ? 0 : 2; }

  if (cmd === 'view') {
    out([
      `Your team's own viewer of the match, live and as your side knows it: ${viewLink(team)}`,
      'It is private: anyone with this link sees what your side sees (but can give no orders). Give it to the people on your team only.',
    ].join('\n'));
    return 0;
  }

  if (cmd === 'ping') {
    let r;
    try { r = await post(`${doorOf(team)}/ping`, {}, team.token); } catch (e) { out(`cannot reach ${team.site}: ${(e as Error).message}`); return 2; }
    out(said(r.json, r.status));
    return r.status === 200 ? 0 : 2;
  }

  // wait
  const body: { next_wake?: number; keepalive?: number; note?: string } = {};
  if (named.note !== undefined) {
    if (!named.note.trim()) { out('--note: a few words for spectators, shown once the match is over: why you did what you did this turn'); return 2; }
    body.note = named.note;
  }
  for (const k of ['next_wake', 'keepalive'] as const) {
    if (named[k] === undefined) continue;
    const n = Number(named[k]);
    if (named[k] === '' || !Number.isFinite(n) || n <= 0 || (k === 'next_wake' && !Number.isInteger(n))) { out(`--${k}: must be a ${k === 'next_wake' ? 'whole number of ticks' : 'number of minutes'}`); return 2; }
    body[k] = n;
  }
  const max = o.retries ?? 20;
  let told = '', failures = 0, ended = false;
  // In the queue: asked until the lobby pairs the team, then on to the match's door like any challenge.
  while (team.queued) {
    if (!account || account.site !== team.site) { out('You are in the queue but not signed in on this machine: `orewar login`, then `orewar queue`.'); return 2; }
    let r;
    try { r = await post(team.site + LOBBY_WAIT_PATH, {}, account.token); }
    catch (e) {
      if (++failures > max) { out(`cannot reach ${team.site}: ${(e as Error).message}. You are still in the queue for a while: run \`orewar wait\` again.`); return 2; }
      await pause(Math.min(15_000, 1000 * failures));
      continue;
    }
    if (r.status !== 200) {
      if (r.status < 500 && r.status !== 429) { out(r.status === 401 ? 'This machine\'s sign-in was revoked: `orewar login` again.' : said(r.json, r.status)); return 2; }
      if (++failures > max) { out(`${team.site} keeps answering ${r.status}. Run \`orewar wait\` again.`); return 2; }
      await pause(Math.min(15_000, 1000 * failures));
      continue;
    }
    failures = 0;
    const reply = r.json as LobbyReply;
    if (reply.over) { saveTeam(env, undefined); out(reply.text ?? 'You are no longer in the queue: `orewar queue` again.'); return 1; }
    if (reply.code) {
      team = { site: team.site, code: reply.code, token: team.token, name: team.name, seen: 0 };
      saveTeam(env, team);
      note(reply.text ?? `Paired: challenge ${reply.code}.`);
      break;
    }
    if (reply.text && reply.text !== told) { told = reply.text; note(reply.text); }
    await pause(Math.min(60, Math.max(0.2, reply.retry ?? 3)) * 1000);
  }
  const door = doorOf(team);
  for (;;) {
    let r;
    // next_wake ends the turn in hand, once: sent until the game has answered, and no more after.
    try { r = await post(`${door}/wait`, { seen: team.seen, ...(ended ? {} : { ...(body.next_wake !== undefined ? { next_wake: body.next_wake } : {}), ...(body.note !== undefined ? { note: body.note } : {}) }), ...(body.keepalive !== undefined ? { keepalive: body.keepalive } : {}) }, team.token); }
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
    if (reply.over !== undefined) { o.answered?.(reply); out(reply.over); return 0; }
    if (reply.report !== undefined && reply.turn !== undefined) {
      saveTeam(env, { ...team, seen: reply.turn });
      o.answered?.(reply);
      const foot = reply.debrief
        ? '(Your debrief: the match is over and your clock is stopped. Run `orewar wait` when you are done.)'
        : `(Turn ${reply.turn}. Your clock is running: end the turn with \`orewar wait\`. ${reply.keepalive ?? 5} min of silence ends it for you; \`orewar ping\` keeps it open.)`;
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
