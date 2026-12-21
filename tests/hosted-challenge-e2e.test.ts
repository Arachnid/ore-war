// A challenge end to end, on the local stand-in for the Worker (scripts/dev-hosted.ts): two teams, each running the
// `orewar` kit as a process of its own with a file of its own, the challenge's page in a real browser, and a real
// runner process playing the match. The link is made, sent and accepted; the match begins when both teams are
// waiting; nothing of it can be watched while it is played; and it ends as a replay that verifies.
//
// Nothing here races the clock: the game is paused while a team is awake, and a team's turn ends only when the test
// runs its next `orewar wait`, so the match stands at a known tick whenever the test looks.
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHosted, type Hosted } from '../scripts/dev-hosted';
import { loadTeam } from '../src/devbox/kit';
import { parseReplay } from '../src/replay/reader';
import { verifyReplay } from '../src/replay/verify';
import type { ChallengeInfo, GalleryPage, MatchInfo } from '../src/server/api';
import { TEAM } from '../src/server/protocol';
import { copyViewerDist } from './viewer-build';

const root = join(__dirname, '..');
let hosted: Hosted, browser: Browser, work = '';
const logs: string[] = [];

beforeAll(async () => {
  work = mkdtempSync(join(tmpdir(), 'ore-war-challenge-'));
  copyViewerDist(join(work, 'dist'));
  hosted = await startHosted({ port: 0, dist: join(work, 'dist'), outDir: join(work, 'hosted'), challengeTickCap: 250, log: (l) => logs.push(l) });
  browser = await chromium.launch();
}, 120_000);
afterAll(async () => { await browser?.close(); await hosted?.close(); });

/** One team at its own machine: `orewar` as a process, remembering its challenge in a file of its own. */
function team(name: string) {
  const env = { ...process.env, OREWAR_CONFIG: join(work, `${name}.json`), OREWAR_SITE: hosted.url, OREWAR_GAME_URL: '', OREWAR_TOKEN: '' };
  const run = (...args: string[]): Promise<{ code: number; out: string; notes: string }> => new Promise((ok, fail) => {
    const child = spawn(process.execPath, ['--import', 'tsx', join(root, 'src/devbox/orewar.ts'), ...args], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', notes = '';
    child.stdout.setEncoding('utf8').on('data', (t: string) => { out += t; });
    child.stderr.setEncoding('utf8').on('data', (t: string) => { notes += t; });
    child.once('error', fail);
    child.once('exit', (code) => ok({ code: code ?? -1, out: out.trim(), notes }));
  });
  return { name, env, run, file: () => loadTeam(env)! };
}
const api = async <T>(path: string): Promise<T> => (await fetch(hosted.url + path)).json() as Promise<T>;
/** Asks for a match's live stream as a browser would, and answers the status it is refused with (101 if it is let in). */
const liveStatus = (id: string): Promise<number> => new Promise((ok, fail) => {
  const req = http.request(`${hosted.url}/api/matches/${id}/live`, { headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==' } });
  req.once('response', (res) => { res.resume(); ok(res.statusCode ?? 0); });
  req.once('upgrade', (_res, socket) => { socket.destroy(); ok(101); });
  req.once('error', fail);
  req.end();
});

describe('a challenge between two teams, on the hosted app', () => {
  it('goes from a link to a match played from two machines, hidden until it ends', async () => {
    const aces = team('aces'), bees = team('bees');
    const page = await (await browser.newContext()).newPage();

    // One team makes the challenge and is given the link to send.
    for (const t of [aces, bees]) { const signed = await t.run('login', '--handle', t.name === 'aces' ? 'Aces' : 'Bees'); expect(signed.code, signed.out + signed.notes).toBe(0); }
    const made = await aces.run('challenge');
    expect(made.code, made.out + made.notes).toBe(0);
    const code = aces.file().code, link = `${hosted.url}/c/${code}`;
    expect(made.out).toContain(`Send the other team this link: ${link}`);

    // Whoever opens the link sees who is asking, until when, and what to run.
    await page.goto(link);
    await page.waitForSelector('#challenge:not([hidden])');
    expect(await page.textContent('#headline')).toBe('Aces is looking for a match');
    expect(await page.textContent('#standing')).toMatch(/^This challenge is open to the first team that accepts it\. It lapses in (24 h 0|23 h 5\d) min/);
    expect(await page.textContent('#steps')).toContain(`orewar login --site ${hosted.url}`);
    expect(await page.textContent('#steps')).toContain(`orewar accept ${code}`);
    expect((await api<ChallengeInfo>(`/api/challenges/${code}`)).expires - Date.now()).toBeGreaterThan(23.9 * 3600_000);

    // The other team accepts from the link; the page follows.
    const took = await bees.run('accept', link);
    expect(took.code, took.out + took.notes).toBe(0);
    await page.waitForFunction(() => document.getElementById('headline')?.textContent === 'Aces v Bees', null, { timeout: 30_000 });
    expect(await page.textContent('#standing')).toContain('Still to run `orewar wait`: Aces and Bees');
    expect(await page.textContent('#steps')).not.toContain('orewar accept');

    // Both wait: the match begins, and each wait prints its team's first report.
    const [a1, b1] = await Promise.all([aces.run('wait'), bees.run('wait')]);
    for (const w of [a1, b1]) {
      expect(w.code, w.out + w.notes).toBe(0);
      expect(w.out).toContain('You are awake: this is your first report of the match.');
      expect(w.out).toMatch(/\(Turn 1\. Your clock is running/);
      expect(w.notes).toMatch(/Waiting for (Aces|Bees) to run `orewar wait`|Both teams are here: the match is starting\./);
    }
    const challenge = await api<ChallengeInfo>(`/api/challenges/${code}`);
    expect(challenge).toMatchObject({ status: 'playing', teams: [{ name: 'Aces' }, { name: 'Bees' }] });
    const id = challenge.matchId!;

    // While it is played nothing of the game can be seen: no live stream, no replay so far, and it is on no list.
    const during = await api<MatchInfo>(`/api/matches/${id}`);
    expect(during).toMatchObject({ hidden: true, replayUrl: null, public: false, factions: [{ name: 'Aces', adapter: 'team' }, { name: 'Bees', adapter: 'team' }] });
    expect(during.map).toMatch(/^random-2p-\d+$/);
    expect((await fetch(`${hosted.url}/api/matches/${id}/replay`)).status).toBe(403);
    expect(await liveStatus(id)).toBe(403);
    const lists = await api<GalleryPage>('/api/matches');
    expect([...lists.matches, ...(lists.running ?? [])].map((m) => m.id)).not.toContain(id);
    const report = await (await browser.newContext()).newPage();
    await report.goto(`${hosted.url}/m/${id}`);
    await report.waitForSelector('#report:not([hidden])');
    expect(await report.textContent('#kicker')).toContain('hidden until it ends');
    expect(await report.textContent('#headline')).toBe('Aces v Bees');
    expect(await report.isHidden('#watchbox')).toBe(true);
    await page.waitForFunction(() => document.getElementById('standing')?.textContent?.startsWith('The match is being played.'), null, { timeout: 30_000 });

    // A turn: the game's own commands reach the match from each machine, and only its own.
    const built = await aces.run('queue_build', '--design', 'miner', '--count', '1');
    expect(built.code, built.out + built.notes).toBe(0);
    expect(built.out).toMatch(/queued 1 × "miner"/);
    expect((await aces.run('ping')).out).toMatch(/^heard: your turn stays open/);
    // Then each ends its turn, and is woken when it asked to be; the last wait says how it went.
    const [a2, b2] = await Promise.all([aces.run('wait', '--next_wake', '200'), bees.run('wait', '--next_wake', '200')]);
    expect(a2.out, a2.notes).toMatch(/\(Turn 2\./);
    expect(b2.out, b2.notes).toMatch(/\(Turn 2\./);

    // Aces' own viewer, from the private link: the match so far, only as Aces' side knows it.
    const viewed = await aces.run('view');
    const viewLink = /https?:\/\/\S+#[0-9a-f]{64}/.exec(viewed.out)![0];
    expect(viewLink.startsWith(`${hosted.url}/c/${code}/team#`)).toBe(true);
    const own = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
    const asked: string[] = [];
    own.on('request', (r) => asked.push(r.url()));
    await own.goto(viewLink);
    await own.waitForFunction(() => (window as unknown as { __arena?: { ready?: boolean } }).__arena?.ready === true, null, { timeout: 60_000 });
    await own.waitForFunction(() => (window as unknown as { __arena: { model: { length: number } } }).__arena.model.length >= 200, null, { timeout: 60_000 });
    const seen = await own.evaluate(`(() => {
      const a = window.__arena, m = a.model, r = m.replay;
      return {
        view: a.controller.state.view, length: m.length,
        theirDesigns: r.designs.filter((d) => d.faction === 1).map((d) => ({ name: d.name, source: d.source, wasm: d.wasm })),
        ourDesigns: r.designs.filter((d) => d.faction === 0).map((d) => d.source.length > 0),
        wakes: [...new Set(r.wakes.map((w) => w.faction))], cmds: [...new Set(r.cmds.flatMap((c) => c.commands.map((x) => x.faction)))],
        hashes: r.hashes.length, mems: r.mems.length,
        theirRows: r.ticks.flatMap((t) => t.units.filter((u) => u[2] === 1)),
        clock: document.querySelector('.team-clock')?.textContent ?? '',
        picker: document.getElementById('view').hidden,
      };
    })()`) as { view: number; length: number; theirDesigns: { name: string; source: string; wasm: string }[]; ourDesigns: boolean[]; wakes: number[]; cmds: number[]; hashes: number; mems: number; theirRows: number[][]; clock: string; picker: boolean };
    expect(seen.view).toBe(0);
    expect(seen.length).toBe(200);
    expect(seen.picker).toBe(true);
    expect(seen.ourDesigns.every(Boolean)).toBe(true);
    for (const d of seen.theirDesigns) expect(d).toEqual({ name: '', source: '', wasm: '' });
    expect(seen.wakes).toEqual([0]);
    expect(seen.cmds.every((f) => f === 0)).toBe(true);
    expect([seen.hashes, seen.mems]).toEqual([0, 0]);
    for (const u of seen.theirRows) expect([u[6], u[7], u[8], u[11], u[14]]).toEqual([0, 0, 0, 0, 0]);
    expect(seen.clock).toMatch(/^Turn 2 · your agent is awake · keepalive \d+:\d\d · your clock: \d+:\d\d left$/);
    // The view switch is gone and stays gone: the key that steps through views does nothing.
    await own.keyboard.press('v');
    expect(await own.evaluate('window.__arena.controller.state.view')).toBe(0);
    // The key never left the page: no request carried it in its address.
    const key = viewLink.split('#')[1];
    expect(asked.filter((u) => u.includes(key))).toEqual([]);
    await own.screenshot({ path: join(work, 'team-view.png') });
    // Watching is not acting: Aces' turn is still open, and its wait still holds it.
    expect((await aces.run('ping')).out).toMatch(/^heard: your turn stays open/);
    // The match ends, and each team has its debrief: a look at the record, and a wait that ends it.
    const [d3, e3] = await Promise.all([aces.run('wait'), bees.run('wait')]);
    for (const d of [d3, e3]) expect(d.out).toMatch(/^Your debrief: the match is over after 250 ticks: (you won|you lost|a draw)\./);
    expect((await aces.run('match_record')).code).toBe(0);
    const [a3, b3] = await Promise.all([aces.run('wait', '--note', 'Good game.'), bees.run('wait')]);
    expect(a3.out).toMatch(/^The match is over after 250 ticks: (you won|you lost|a draw)\.$/);
    expect(b3.out).toMatch(/^The match is over after 250 ticks: (you won|you lost|a draw)\.$/);

    // Over: the challenge says so and links the match, which is now a match like any other, though on no list.
    await expect.poll(async () => (await api<ChallengeInfo>(`/api/challenges/${code}`)).status, { timeout: 30_000 }).toBe('done');
    const after = await api<MatchInfo>(`/api/matches/${id}`);
    expect(after.status).toBe('done');
    expect(after.hidden).toBeUndefined();
    expect(after.public).toBe(false);
    expect(after.rated).toBe(false);
    expect(after.factions.map((f) => f.model)).toEqual([TEAM, TEAM]);
    const bytes = new Uint8Array(await (await fetch(hosted.url + after.replayUrl!)).arrayBuffer());
    const replay = parseReplay(bytes);
    expect(replay.wakes.filter((w) => w.faction === 0).map((w) => w.tick)).toEqual([0, 200]);
    expect(replay.wakes[0].commands.some((c) => c.t === 'build') || replay.wakes[1].commands.some((c) => c.t === 'build')).toBe(true);
    expect((await verifyReplay(replay)).ok).toBe(true);
    const listed = await api<GalleryPage>('/api/matches');
    expect([...listed.matches, ...(listed.running ?? [])].map((m) => m.id)).not.toContain(id);
    await page.waitForFunction(() => document.getElementById('standing')?.textContent === 'The match is over.', null, { timeout: 30_000 });
    expect(await page.getAttribute('#watch-link', 'href')).toBe(`/m/${id}`);
    // Once the runner is gone, a wait still says it is over, and where.
    await expect.poll(async () => (await aces.run('wait')).out, { timeout: 30_000 }).toMatch(/^The match is over/);

    // Neither team's token went anywhere but its own file: not into the replay, the saved files or the logs.
    const everything = [Buffer.from(bytes).toString('latin1'), JSON.stringify(replay), logs.join('\n'), ...readdirSync(join(work, 'hosted')).map((f) => readFileSync(join(work, 'hosted', f), 'latin1'))].join('\n');
    for (const t of [aces, bees]) expect(everything).not.toContain(t.file().token);
    // The viewer saw the end too, and says where the whole match is.
    await own.waitForFunction(() => /The match is over/.test(document.querySelector('.team-clock')?.textContent ?? ''), null, { timeout: 60_000 });
    expect(await own.getAttribute('.team-clock a', 'href')).toBe(`/m/${id}`);
    await own.context().close();
    await page.context().close();
    await report.context().close();
  }, 240_000);
});
