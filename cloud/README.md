# Ore Wars, hosted on Cloudflare

This folder is the hosted app's server side: a Worker that serves the built viewer and the API, one Durable Object per match (`MatchRoom`), the runner as a Container (the repository's `Dockerfile`, one instance per match), D1 for the index of matches and R2 for replays, and for the notes and shots of matches that asked for a commentary. The design is in [`docs/superpowers/specs/2026-12-13-m3-hosted.md`](../docs/superpowers/specs/2026-12-13-m3-hosted.md).

```
browser ── Worker (src/worker.ts) ── MatchRoom (src/room.ts) ── RunnerContainer (src/container.ts) ── the runner's HTTP API
              │  D1 `matches`, `creations`        │  WebSockets to watchers; R2 `replays/<id>.replay.gz`,
              │                                   │  and `replays/<id>.notes.json`, `.shots.json` for a commentary
```

| File | What it is |
|---|---|
| `wrangler.jsonc` | Bindings, the Container, and every limit as a var |
| `migrations/` | D1 schema |
| `src/worker.ts` | The API and the page routes |
| `src/room.ts` | `MatchRoom`: start, relay, buffer, finish, the clock |
| `src/runner.ts` | `RunnerClient` (start, events, replay, the commentary's files, stop, shutdown), the HTTP client for it, the event-stream parser |
| `src/container.ts` | `RunnerContainer`: the runner image as a Durable Object |
| `src/ai.ts` | The model endpoint the Container calls, answered with the Worker's AI binding |
| `src/admin.ts` | The Cloudflare Access check for the admin interface (`/admin`, `/api/admin/*`) |
| `src/challenge.ts`, `src/challenges.ts`, `src/challenge-store.ts` | Challenges between teams: the rules and the API (nothing from Workers in them, so `scripts/dev-hosted.ts` runs the same), and their rows in D1 |
| `src/validate.ts`, `src/limits.ts`, `src/routes.ts` | Request checks, limits, page routes: nothing from Workers in them, so `scripts/dev-hosted.ts` uses the same |
| `src/env.ts` | Bindings |
| `../src/server/api.ts`, `protocol.ts` | The wire types: the API's and the runner's. The Worker, the pages and the viewer all import these |
| `test/` | Tests in the Workers runtime, with a fake runner in the Container's place |

## Deploying (the owner's steps)

The app is deployed at <https://orewars.ai> (first deployed 2026-12-13, by these steps; its custom domains, `orewars.ai` and `www.orewars.ai`, are the `routes` in `wrangler.jsonc`, and the old <https://ore-war.arachnid-857.workers.dev> and `www` redirect there, by `CANONICAL_ORIGIN`). For another account, drop `routes` and `CANONICAL_ORIGIN` or point them at a zone of its own. **Merges to `master` now deploy themselves** once CI passes ("Automatic deploys" below); these steps are for a new account, or for deploying a branch by hand. `wrangler.jsonc` names that deployment's D1 database; for another account, do every step. Commands run from this folder unless they say otherwise.

Instead of step 3, Wrangler also takes `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` from the environment. The token needs edit on Workers Scripts, Containers, D1 and R2, and Workers AI (the `AI` binding).

1. **Account and plan.** A Cloudflare account on the **Workers Paid** plan: Containers are not on the free plan. R2 has to be switched on for the account once (dashboard, R2; it asks for a payment method even within its free allowance). Durable Objects, D1 and static assets need nothing more.
2. **Tools.** Node 22, `npm ci` at the repository root (it installs Wrangler), and **Docker running** on the machine that deploys: `wrangler deploy` builds the runner image from `../Dockerfile` and pushes it to Cloudflare's registry.
3. **Sign in.** `npx wrangler login`.
4. **D1.** `npx wrangler d1 create ore-war`, then put the `database_id` it prints into `wrangler.jsonc` in place of the zeros.
5. **Tables.** `npx wrangler d1 migrations apply ore-war --remote`.
6. **R2.** `npx wrangler r2 bucket create ore-war-replays`.
7. **The salt for address hashes.** `npx wrangler secret put IP_HASH_SALT` and type any long random text. (The rate limit stores a salted hash of the creator's address, never the address. The first time, Wrangler may ask to create the Worker so it can hold the secret; say yes, or do this step after step 9.)
8. **Models.** Model calls go through the account's AI Gateway and are paid for from its credits (dashboard, AI, AI Gateway: add credits under Unified Billing; the gateway `default` is made on first use, or name another in `AI_GATEWAY_ID`). Matches that spend them are started by the admin only (next step). Skip this for a deployment that only plays scripted factions.
8a. **The admin, behind Cloudflare Access.** In Zero Trust, create a self-hosted Access application whose destinations are `<site>/admin` and `<site>/api/admin`, with a policy that allows the admin (and, for `arena publish`, a policy of action Service Auth that allows a service token). Put the team's address and the application's audience tag in `wrangler.jsonc` as `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD`. Until both are set every admin call is refused.
9. **Build and deploy.** At the repository root `npm run build:viewer`; then here `npx wrangler deploy`. The first deploy takes a few minutes while the Container application is provisioned; a match started before it is ready fails with "the runner did not start".
10. **Check.** Open the address Wrangler prints: the gallery at `/`, the setup form at `/new`. Start a match of two scripted factions and watch it at `/m/<id>`. `npx wrangler tail` shows the logs; `npx wrangler containers list` shows the runner application.
11. **Later deploys.** Automatic from `master` (next section). By hand: the same two commands of step 9. New migrations: step 5 again first (`0002_commentary.sql` adds the commentary columns to `matches`, `0005_fixtures.sql` the `fixtures` table, `0006_players.sql` the `players` table and `0019_challenges.sql` the `challenges` table; apply each before deploying the Worker that reads it). A deploy replaces Containers; `rollout_active_grace_period` in `wrangler.jsonc` gives a running match about 3 h 40 min (13,200 s, its runner's whole life) to finish first.

### Automatic deploys

`.github/workflows/deploy.yml` deploys every push to `master` whose CI run passed: it checks out the commit CI tested, applies new D1 migrations (`wrangler d1 migrations apply ore-war --remote`), builds the viewer, runs `wrangler deploy` (which builds both Container images with the runner's Docker and pushes them), then plays a private scripted match on the live site with `scripts/smoke-hosted.ts` (pages answer, the match reaches `done`, its replay is gzip). A failing step fails the run, which shows on the Actions tab and in GitHub's notifications. One deploy runs at a time and is never cancelled half way; after several merges in a row only the newest waiting one runs. **Run workflow** on the Actions tab deploys a branch without waiting for CI.

What it needs, once:

- An account API token (dashboard, Manage account, Account API tokens, Create token, Custom), for this account only, with **Workers Scripts: Edit** (or the Workers **Editor** role on the `ore-war` Worker), **Containers: Edit** and **D1: Edit**, and on the `orewars.ai` zone **Workers Routes: Edit** (for the custom domains in `routes`). Deploying a Worker needs no permission on what it is bound to (R2, AI, Artifacts); D1 is for the migrations and Containers for the images. If a deploy fails on a permission, the "Edit Cloudflare Workers" template plus Containers and D1 is the broad fallback.
- That token as the secret `CLOUDFLARE_API_TOKEN` of the GitHub environment `production` (repository Settings, Environments, `production`, which the first run creates; set its deployment branches to `master` so no other branch's workflow can read it).

The Worker's secrets (`IP_HASH_SALT`, `GATEWAY_ADMIN_TOKEN`) stay as they are: a deploy keeps them, and the workflow never sets one. A migration runs before the Worker that reads it goes live, so a migration must also suit the Worker already running (add columns and tables; never drop or rename one in the same merge as the code that stops using it).

The smoke test runs on its own too: `npx tsx scripts/smoke-hosted.ts https://orewars.ai`.

A custom domain is added in the dashboard (Workers, the Worker, Settings, Domains) or with a `routes` entry in `wrangler.jsonc`.

### Settings

All are `vars` in `wrangler.jsonc`; change one and deploy. The defaults when a var is missing are in `src/env.ts`.

| Var | Default | Meaning |
|---|---|---|
| `MAX_CONCURRENT_MATCHES` | 4 | Matches running at once, over the whole deployment. Keep the Container's `max_instances` at or above it. |
| `MAX_TICK_CAP` | 9000 | Highest `rules.tickCap` a request may ask for. A higher value here is ignored: 9000 is the ceiling. |
| `WALL_CLOCK_LIMIT_S` | 10800 | This long after creation the match is asked to stop at its next wake-up (the replay stays whole). |
| `STOP_GRACE_S` | 180 | If it has not ended this long after being asked, it is failed and the Container destroyed. |
| `DEFAULT_SPEND_CAP_USD` / `MAX_SPEND_CAP_USD` | 5 / 50 | The spend cap sent to the runner when the request has none, and the most a request may ask for. |
| `MAX_COMMENTARY_USD` | 15 | The most a commentary's own spending limit may be; a request's is brought down to it. A higher value here is ignored: 15 is the runner's ceiling. `0` switches commentaries off (a request with one is refused). |
| `MAX_BODY_BYTES` | 16384 | Largest `POST /api/matches` body. |
| `MAX_FACTIONS` | 8 | Most factions in a request (the map decides how many it really takes). |
| `RATE_LIMIT_MAX` / `RATE_LIMIT_WINDOW_S` | 6 / 3600 | Matches one address may create per window. |
| `ROOM_BUFFER_MAX_BYTES` | 268435456 | How much of a live match the room keeps for late joiners (see below). |
| `LIVE_TAIL_S` | 600 | How long after the end the room can still send a reconnecting watcher the last events. |
| `WATCHDOG_S`, `RUNNER_RETRIES`, `RUNNER_RETRY_MS` | 20, 5, 2000 | How often the room's alarm checks on the match, and how it retries a lost event stream. |
| `WATCH_PAGE` / `HOME_PAGE` | `/` / `/home` | The assets served for `/m/:id` (the viewer, `index.html`) and for `/` (the standings, `home.html`). The matches are `matches.html` at `/matches`. |
| `AI_GATEWAY_ID` | `default` | The AI Gateway model calls are logged and billed under. |
| `IP_HASH_SALT` | (secret) | See step 7. |
| `CHALLENGES` | (unset) | `open`: teams can make challenges (`POST /api/challenges`). Anything else: they cannot. A challenge's match holds a runner for up to the wall-clock limit and one of the concurrent places. |
| `CHALLENGE_INVITE` | (secret, unset) | When set, making a challenge needs it as `invite` (`orewar challenge --invite <code>`): an invite-only trial. Accepting needs only the link. |
| `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` | (in `wrangler.jsonc`) | The Zero Trust team's address and the Access application's audience tag (step 8a). Either missing: every admin call is refused. |
| `CLOUDFLARE_ACCOUNT_ID`, `SECRETS_STORE_ID` | (in `wrangler.jsonc`) | The account, and the Secrets Store the gateway keeps custom endpoints' keys in (the gateway's own store). |
| `GATEWAY_ADMIN_TOKEN` | (secret) | A Cloudflare API token with AI Gateway Edit and Run and Secrets Store Edit, for custom endpoints. Unset: the endpoints API answers `503` and `custom-…` models are refused. |

The Container's size is `instance_type` in `wrangler.jsonc` (`standard-1`: half a vCPU, 4 GiB). The runner peaks near 1.75 GiB, so it needs 2 GiB or more: `basic` (1 GiB) is too small. The runner compiles every bot program with the AssemblyScript compiler, so if prep or wake-ups are slow, try `standard-2`.

## The API

The shapes below are declared in [`src/server/api.ts`](../src/server/api.ts). Errors are `{ "error": "<text>" }` with a 4xx or 5xx status. Ids are 16 characters, `a-z0-9`. Times are milliseconds since 1970.

**`POST /api/admin/matches/:id/commentary`** (the admin): a commentary on a finished match, body as a match request's `commentary`. Answers `202` once a runner of its own has the saved replay (`cloud/src/afterword.ts`); `409` while the match is not done or another is being written. `GET` there says how the latest one stands. The match's row shows it as any commentary. Either way, once the commentator has its cut, the runner's writers' room writes the two commentators' spoken lines into the shots file (`src/commentary/writers.ts`). The Worker gives it a form guide built from D1 and R2 (`cloud/src/form.ts`): each model's earlier finished matches, its record against each opponent, and the notes of their last meeting. When the shots file is saved with lines in it, the Studio Durable Object (`cloud/src/studio.ts`, binding `STUDIO`) voices them through the AI binding (ElevenLabs v3, a few lines an alarm), keeps each clip in R2 under `voice/<id>/<stamp>/`, then saves the voiced shots file and points the row at it (`production`, migration `0007_production.sql`). Clips are served at `GET /api/matches/:id/voice/sNN-lMM.mp3`; the match's `commentary` gains `production`, `productionError` and `voiceUrl`. Then the studio has the video made: it boots a `RendererContainer` (image `Dockerfile.render`: Playwright's Chromium, ffmpeg and a viewer build; `src/server/render-service.ts`), which fetches the match's replay, cut, notes and clips from the Worker at `http://site.internal` (the outbound handler in `cloud/src/renderer.ts` lets only those through; the Container has no internet), records the cut at 1280x720, 30 frames a second, and hands over the MP4, which goes to R2 under `video/<id>/`. A two-minute cut takes about half an hour; the Container is destroyed after, or at 90 minutes regardless. The video is served at `GET /api/matches/:id/video` (ranges; `?download=1` to save it) and the match's `commentary` gains `video`, `videoError` and `videoUrl` (migration `0008_video.sql`). The match page links it as **Video**.

**`POST /api/matches`**: body is the spec's `MatchRequest` plus an optional `"public": false` to keep the match out of the gallery. An optional `"commentary": { model, effort?, budgets?: { toolCalls?, outputTokens?, maxUsd? } }` asks for a commentary when the match ends; its `maxUsd` (5 if left out) is held to `MAX_COMMENTARY_USD`. Unknown fields are refused. Answers `201 { "id", "watchUrl": "/m/<id>" }`. The request is checked (shape, `rules.tickCap` at most 9000, `spendCapUsd`, catalogue model names), a seed is chosen if there is none, the default spend cap is added, then the room boots the Container and hands the request to the runner **before answering**, so a refusal by the runner (an unknown map, a model when it has no gateway) comes back as `400` with the runner's words and nothing is left behind. Other answers: `413` body too large, `429` rate limit (`Retry-After`), `503` at the concurrency limit (`Retry-After: 60`), `502` the runner did not start (the match exists, as failed).

**`GET /api/matches/:id`**: `MatchInfo`:

```ts
{ id, status: 'starting'|'prep'|'running'|'commentary'|'done'|'failed', created, finished: number|null, map, seed,
  ticks, tickCap: number|null, factions: [{ name, adapter, model: string|null, place: number|null }],
  spend: FactionSpend[]|null /* the runner's last status: [{ name, model, usage, usd }] */,
  public: boolean, rated: boolean, replayUrl: string|null, error: string|null,
  commentary: null /* none was asked for */ | { state: 'running'|'done'|'failed', model, usd: number|null,
    error: string|null, notesUrl: string|null, shotsUrl: string|null } }
```

`status` `commentary`: the match is over, its replay and result are saved, and its commentary is being written. `commentary.state` is `running` from creation until the commentary is over; a match "has a cut" when `shotsUrl` is set. `commentary.error` says why it failed, or why it was cut short when what it had was kept.

`place` is 0 for the best and shared by factions that drew; `model` is the name the replay's header gives once the match has begun. `rated`: the match counts towards the model ratings (below); while it is live, whether it still can.

**`GET /api/matches/:id/live`**: a WebSocket. Each message is one runner event as JSON, `{ seq, type: 'status'|'lines'|'error', ... }`, exactly as the runner sent it. A new watcher is first sent what the room has, in order: every `lines` event, `error` events, and the latest `status` only (older ones are superseded). `?from=<seq>` asks for events numbered `seq` and up (the runner counts from 1), for a watcher that reconnects: the viewer sends the number after the last one it saw. The socket is closed with code 1000 after the final status (`done` or `failed`). The text message `ping` is answered `pong`. Once the match has been over for `LIVE_TAIL_S` the upgrade is refused with `410 { error, replayUrl }`: load the replay instead.

**`GET /api/matches/:id/replay`**: the gzip replay (`application/gzip`; a file, not a content encoding). From R2 once saved (cached for good when the match is `done`); while the match is live, the replay so far, straight from the runner. `404` if there is none.

**`GET /api/matches/:id/notes`**, **`GET /api/matches/:id/shots`**: the commentary's notes file and shots file from R2, as `application/json` with `X-Content-Type-Options: nosniff` (the formats are in `src/commentary/notes.ts` and `shots.ts`; the text in them was written by a model, and the viewer shows it as text only). `404` with a reason when the match has none (yet).

**`POST /api/admin/matches/:id/stop`** (the admin only, behind Cloudflare Access): stops any running match, whoever or whatever started it (stop tokens were removed 2026-12-16). `202 { "ok": true }`: the match ends at its next wake-up and finishes as `done`, with its replay (and no commentary is then written). During the commentary it ends that instead, after the model call in hand, keeping what was written. If the runner does not take the stop (a stuck match), the stop is still recorded and the room ends the match hard as `failed` once `STOP_GRACE_S` has passed. `409` the match is not running. The old `POST /api/matches/:id/stop` answers `410`. Scheduled matches are cancelled with `DELETE /api/admin/fixtures/:id`.

**`GET /api/matches?cursor=&limit=`**: `{ matches: MatchInfo[], cursor: string|null, running?: MatchInfo[] }`. `matches` are the finished (`done`) public matches, newest first, 24 a page (`limit` up to 100); pass `cursor` back for the next page; `null` means the end. The first page also carries `running`: the public matches in progress.

**Pages.** `/` is the standings (`home.html`), `/matches` the gallery (`matches.html`), `/admin/new` the setup form, `/m/<id>` a match's page (the viewer itself with a viewer query such as `?frame=full`), `/m/<id>/code/<side>/<commit>[/<path>]` a side's code and `/m/<id>/commit/<side>/<commit>` what a commit changed, `/models/<name>` one model, `/series/<id>` one series (`src/pages.ts`). The old query addresses (`/match?id=`, `/models?name=`, `/series?id=`, `/code?match=...`) answer 301 to these. `/index.html` and `/?match=`, `/?replay=`, `/?live=` are the viewer too.

### Fixtures (scheduled matches)

A fixture is a match request and a time. The Worker's cron (every minute, `triggers.crons` in `wrangler.jsonc`) starts each one when it is due, exactly as `POST /api/matches` would, without the per-address rate limit. The code is `src/fixtures.ts`; the table is `fixtures` (`0005_fixtures.sql`; apply it before deploying the Worker that reads it).

**`GET /api/fixtures`**: `{ fixtures: Fixture[] }`, the public scheduled matches still to come, soonest first. Anyone may read it.

**`GET /api/admin/fixtures`**: the same shape: every fixture still to come, then the latest 30 that started, failed or were cancelled.

**`POST /api/admin/fixtures`** with `{ runAt /* ms since 1970, at most 90 days ahead */, match /* as POST /api/matches takes it */ }`: `201` with the `Fixture` (`{ id, created, runAt, status, map, tickCap, factions: [{name, adapter, model}], commentary, public, matchId, error }`). The match is checked as `POST /api/matches` checks it, and again when it starts. `409` when 200 are already waiting, or when one of its dev-box models is already booked in an overlapping window: a running match, or another fixture, each held for the wall clock + stop grace + setup turn + debrief + 5 minutes (`cloud/src/busy.ts`; the error names the clash and when it ends). A due fixture whose model is still in a match that ran late waits for it, while the fixtures after it start.

**`DELETE /api/admin/fixtures/:id`**: cancels one that has not started: `204`; `409` if it is no longer `scheduled`.

### Players

A player is one model, kept for good: its own Artifacts repository and dev box, both named `repoName(model)` (`src/devbox.ts`). Players get no play guidance, only the rules. The code is `src/players.ts`; the table is `players` (`0006_players.sql`, seeded with 15 models, one disabled; apply it before deploying the Worker that reads it). Why these models: `docs/decisions-players.md`.

**`GET /api/players`**: `{ players: Player[] }`, the enabled players, frontier tier first. Anyone may read it. `GET /api/admin/players` lists every player.

**`POST /api/admin/players`** with `{ model /* catalogue id */, label, vendor, tier /* frontier | mid | cheap */, enabled?, note? }`: `201` with the `Player` (`{ model, repo, label, vendor, tier, enabled, note, created }`). `409` if the model, or another model with the same repository name, is already a player.

**`PATCH /api/admin/players/:repo`** changes `label`, `vendor`, `tier`, `enabled` or `note`; **`DELETE /api/admin/players/:repo`** removes the entry (`204`; its repository and saved disk stay).

Every `/api/admin` call must come through Cloudflare Access (Zero Trust): `401` without a valid Access token for this application, `403` on a server where Access is not set up. To set it up:

1. In the dashboard, **Zero Trust**, **Access**, **Applications**: create a **self-hosted** application on the Worker's hostname (`orewars.ai`; the live one also keeps the workers.dev hostname) with two paths, `admin*` and `api/admin/*` (path-based, so the public pages and the live WebSocket stay open), and a policy that allows the admins' emails. A script can be let in with an Access service token.
2. Put the team's address and the application's audience tag (the application's **Additional settings**) in `wrangler.jsonc` as the vars `ACCESS_TEAM_DOMAIN` (`https://<team>.cloudflareaccess.com`) and `ACCESS_AUD`, and deploy.

Access signs the admin in and adds a signed token to each request (`Cf-Access-Jwt-Assertion`); the Worker checks its signature against the team's keys, its issuer, its audience and its expiry (`accessGate` in `src/admin.ts`), so a request that reaches the Worker any other way is refused.

When a fixture is due: with a free slot it becomes a match (`status: started`, `matchId`); with every slot taken it waits, in order, for the next run; if the request is refused or the runner does not start it is `failed` with the reason in `error`. A run starts at most 4. A fixture taken by a run that died before finishing is marked `failed` ("the start was interrupted") after ten minutes, not started late.

### Ratings

The types and the arithmetic are in `src/server/ratings.ts`; why this system is in `docs/decisions.md` ("model ratings"). **Only rated series count** (below): a single match is never rated, so `rated` is false on every match and `GET /api/matches/:id/ratings` is empty (`RATE_SINGLE_MATCHES` in `ratings.ts`; the owner's decision, since one match is close to noise). Nothing is stored but the series: the answers are worked out from their rated pairs each time, and may be cached for a minute. In the shapes below, `matches` counts rated series pairs.

**`GET /api/ratings`**: `{ models: ModelRating[], matches }`, best first:

```ts
{ model, rating /* the number to show */, spread /* "± this" */, mu, sigma, matches, wins, draws, losses, lastPlayed }
```

**`GET /api/ratings/model?name=<model>`**: `{ model: ModelRating, position /* 1 best */, history: RatingChange[] }`, the history newest first; `404` for a model with no rated match. The name is the one the table gives (in the query because model names can contain `/`).

```ts
{ match, series? /* set when a pair of a rated series, not a match */, finished, model, factions: string[], place /* 0 best, shared in a draw */, opponents: string[], before, after, mu, sigma }
```

**`GET /api/matches/:id/ratings`**: `{ changes: RatingChange[] }`, what the match did to each of its models; empty if it is not rated or was one model against itself.

### Rated series

A rated series is a set of prepared setups played against each other over many free games (`arena rate`, the main README's "Rated series"). The owner uploads one; it is kept, listed, and each of its rated pairs counts once towards the ratings above. Types and checks are in `src/server/series.ts`. The series table is `migrations/0004_series.sql`; the whole file goes to R2 under `series/<id>.json`.

**`POST /api/admin/series`** (the admin only, behind Cloudflare Access; `401` without a valid Access token, `403` while Access is not set up): the body is a `series.json` as `arena rate` writes it, at most 2 MB. Every figure is worked out again from the games; only the games are taken as given. Answers `201 { id, url, rated }`, `rated` being how many pairs count. `arena publish out/series.json --to https://<site>` sends one, signed in with the Access service token in `ORE_WAR_ACCESS_CLIENT_ID` and `ORE_WAR_ACCESS_CLIENT_SECRET`. `POST /api/series` answers `405`.

**`GET /api/series`**: `{ series: SeriesInfo[] }`, the newest 50. **`GET /api/series/:id`**: one `SeriesInfo`:

```ts
{ id, created, fileUrl, summary: { maps, seeds, firstSeed, ticks, rules, games /* per pair */,
    entries: [{ id /* "model#n" */, model, prep, hash?, n, wins, draws, losses, score, interval: { lo, hi }, margin: { mean, lo, hi }, verdict, series: { ahead, even, behind } }],
    pairs:   [{ a, b, n, wins, draws, losses, score, interval, margin, verdict /* 'ahead' | 'even' | 'behind', for a */, rated }],
    models:  [{ a, b, n, wins, draws, losses, score, interval, margin, verdict, series }] } }
```

**`GET /api/series/:id/file`**: the whole file, every game included. **`GET /api/series/:id/ratings`**: `{ changes: RatingChange[] }`, what its rated pairs did to each model. **`DELETE /api/admin/series/:id`** (the admin only) removes it, and its results leave the ratings.

**In the ratings.** A pair is rated when it has at least 20 games over at least two maps, each from both sites, and its setups are from different models. It counts as one result however many games it has: the setup that is ahead (its whole 95% interval above 50%) wins, and a pair the games do not separate is a draw. It takes its place among the matches by the time the series was added. A `RatingChange` from a series has `series` set to the series id, and its `match` is `<series id>.<pair number>`, which is not a match to link to.

### Challenges (matches between teams)

A challenge is a link that starts a match between two teams, each a person and the agent they bring, playing from their own machines with `orewar` (the main README's "Playing as a team"; `docs/decisions-centaur.md`). The rules are in `src/challenge.ts`, the addresses in `src/challenges.ts`, the rows in D1 (`challenges`, `0019_challenges.sql`; apply it before deploying the Worker that reads it). They are off unless the var `CHALLENGES` is `open`.

**`POST /api/challenges`** with `{ name /* the team's */, invite? }`: `201 { code, url: "/c/<code>", token, expires }`. The token is the challenger's own, given once: only its hash is kept. `503` while challenges are not open, `403` without the invite code where `CHALLENGE_INVITE` is set, `429` at the address's rate limit (shared with `POST /api/matches`). The challenge lapses 24 hours after it was made if its match has not begun.

**`GET /api/challenges/:code`**: `ChallengeInfo`: `{ code, status: 'open'|'accepted'|'playing'|'done'|'expired'|'failed', created, expires, teams: [{ name, waiting }], matchId, matchUrl, error }`. Anyone with the link may read it.

**`POST /api/challenges/:code/accept`** with `{ name }`: `{ code, token, expires }`, once; `409` if it has been accepted, `410` if it has lapsed, `400` for the challenger's own name.

**`/api/challenges/:code/door/...`** (`Authorization: Bearer <the team's token>`): where a team's `orewar` commands go. Before the match the Worker answers: `POST /wait` says what is being waited for and notes that the team is waiting, and when both teams have been heard within 20 seconds it starts the match (two `team` factions on a fresh `random-2p` map, `public: false`, in a room like any other; with every place taken the teams wait for one). From then on each request is sent on to the match's runner at `/door/...`, where the team is known by its token's hash: `POST /wait` (held up to 25 s), `POST /ping`, `POST /call`, `GET /tools`, `GET /rules`. Once the runner is gone, a wait is told the match is over and where it is.

A match with a team in it is **hidden while it is played**: `GET /api/matches/:id` carries `hidden: true` and no `replayUrl`, `/live` and `/replay` answer `403`, and no overview picture is made. When its replay is saved it is an unlisted match (`public: false`): no poster, no interest score, never rated.

### Custom endpoints

A custom endpoint is a model server of the owner's own that speaks chat completions (another provider, a fine-tune, a machine at home). Matches use it as the model `custom-<slug>/<its model name>`. Nothing about it is kept here: it is an AI Gateway custom provider, and its key a Secrets Store secret (`<gateway>_<slug>_default`, scope `ai_gateway`) that the gateway attaches to every call, so a key is written once and never read back. The Worker manages them with its `GATEWAY_ADMIN_TOKEN` (`src/endpoints.ts`) and calls them through the gateway's own address, `https://gateway.ai.cloudflare.com/v1/<account>/<gateway>/compat/chat/completions` with the token in `cf-aig-authorization` (`src/ai.ts`): the `AI` binding cannot reach custom providers. Matches with one are never rated (`rateable` in `src/server/ratings.ts`), and have no list price. All of these are the admin's only, behind Cloudflare Access (`accessGate`: `401` without a valid Access token, `403` while Access is not set up):

- **`GET /api/admin/endpoints`**: `{ endpoints: Endpoint[] }`, by slug, where `Endpoint` is `{ slug, name, baseUrl, enabled, hasKey, created }`.
- **`POST /api/admin/endpoints`** `{ slug, name, baseUrl, key?, enabled? }`: `201` with the `Endpoint`. `slug` is 1 to 40 of `a-z`, `0-9` and `-`; `baseUrl` is an https address with no user, query or fragment, up to the path before `/chat/completions`; `key`, if given, is sent upstream as `Authorization: Bearer <key>`. `409` if the slug is taken.
- **`GET /api/admin/endpoints/:slug`**, **`PATCH /api/admin/endpoints/:slug`** `{ name?, baseUrl?, enabled?, key? }` (`key: null` removes it; a slug cannot change), **`DELETE /api/admin/endpoints/:slug`**.

Changes take a few seconds to reach calls (seen live: up to about half a minute), so a match started straight after a change may still see the old setting. Cloudflare's refusals come back as `502` with its message, never with the request.

## How a match runs

1. The Worker checks the request, counts it against the address's rate limit, and inserts the D1 row with status `running` in one statement that also checks the concurrency limit, so the last slot cannot be taken twice. A row stuck at `running` past the wall-clock limit (a room that died) stops counting.
2. `MatchRoom.start` boots the Container, posts the request to the runner's `POST /match`, and starts reading `GET /events`.
3. Each event is stored in the room's SQLite storage, then sent to every watcher. The room notes the replay's header (model names) and end line (places) as they pass.
4. On the `done` status the room fetches `/replay`, writes it to R2, writes the result to D1, closes the watchers and destroys the Container. If the replay cannot be fetched it tries twice more from its alarm, then marks the match failed.
5. A match with a commentary: when the runner's status says `commentary` (the match is over) the room fetches `/replay` and writes it to R2 and the result to D1 at once, the row still `running` (it keeps its slot and its Container until the commentary is over). Each later status updates what the room knows of the commentary. On `done` the room fetches `/notes` and `/shots` (those the runner says it has), writes them to R2 as `replays/<id>.notes.json` and `replays/<id>.shots.json`, and writes `commentary`, `commentary_spend`, `commentary_error`, `notes_key` and `shots_key` to D1 with the rest. A file that cannot be fetched is tried twice more from the alarm; after that the commentary is `done` with what was saved, or `failed` with nothing, and the match is `done` either way. If the runner is lost during the commentary, or does not stop within the grace period, the match is still `done` with its replay, its commentary `failed` ("the commentary was lost: ..."), and watchers get a final `done` status made by the room.
6. Failures: the runner reports `failed` (the partial replay is saved if the runner still has one); the event stream is lost and stays lost after `RUNNER_RETRIES` reconnects, or the Container has exited (failed, "lost the runner"); the wall clock runs out (asked to stop, then failed after the grace period, with whatever replay the runner has). Watchers get a final `status` with phase `failed` and a `message`, made by the room if the runner never sent one.

**Alarms.** While a match is live the room's alarm fires every `WATCHDOG_S`. If the room was evicted and nothing is reading the stream, it reconnects with `?from=` the sequence number after the last one stored, so nothing is lost or repeated. The same alarm enforces the wall clock, retries a finish that failed half-way, and deletes the buffered events `LIVE_TAIL_S` after the end. Watchers' sockets use the WebSocket hibernation API, so they survive an eviction too.

**Models, and who pays.** A request carries no key and no endpoint (both are refused as unknown fields). The runner in the Container is told its gateway is `http://ai.internal/v1` (`AI_GATEWAY_URL`). That name exists nowhere: the Container's outbound requests to it are handed to the Worker (`outboundByHost` in `src/container.ts`), which makes the call with its `AI` binding through the gateway `AI_GATEWAY_ID`, tagged with the match and the faction for the gateway's log (`src/ai.ts`). So the Container holds no token at all, and it has no other way out: its Internet access is off. A model faction plays from its own dev box (`"adapter": "devbox"`, the only kind of model faction here since December 2026): the box runs OpenCode, calls its model through the same handler, and the runner reaches it as `box.internal`. The built-in agent loop (`"gateway"`) is refused; the runner's gateway is left for the commentator. Because every model call spends the account's credits, only the admin starts a match with a model faction or a commentary, at **`POST /api/admin/matches`** (same body and answer as `POST /api/matches`; behind Cloudflare Access, `401`/`403` as above; not rate-limited; `409` when a model in it is playing another match, or has a fixture before this one could be over, since a model has one dev box). `POST /api/matches` answers such a request `403` after counting it against the rate limit; a match of scripted factions needs nothing. What the room stores is built field by field from the request: map, seed, tick cap, each faction's name, adapter and model, and the commentator's model. Errors are logged without the request.

### Late joiners, and how much the room keeps

Decision: the room keeps the match's events in its own SQLite storage (on disk, not in memory), bounded by `ROOM_BUFFER_MAX_BYTES`. Every `lines` event is kept, so a late joiner or a reconnecting one is served from the room alone, in pages, with exact resume by sequence number, and this survives eviction. An event larger than a storage row is split across rows.

When the buffer passes its bound the oldest `lines` events are deleted. A watcher who asks for events that are gone is first sent

```json
{ "type": "gap", "from": 812, "line": 20455, "replayUrl": "/api/matches/<id>/replay" }
```

meaning: the next `lines` event you get is number `from`, and its first line is line `line` of the replay file, counting from 0. The watcher fetches the replay so far from `replayUrl` (the runner's copy while the match is live), takes its first `line` lines, and continues from the stream. The message has no `seq` so it does not disturb a client's sequence bookkeeping. The viewer does exactly that (`SocketSource` in `viewer/src/live.ts`), holding back what arrives meanwhile. The default bound (256 MB of event JSON) is meant to be more than a full match produces, so a gap should be rare; that has not been measured against a 9000-tick match with model factions.

Why not the alternatives: chunks in R2 would need the room to rebuild history from many objects for each joiner and cost a write per batch; keeping history only in memory loses it on eviction and is capped by the 128 MB isolate.

## Dev boxes

A faction with `"adapter": "devbox"` is played by an agent in its own Container (`DevBox`, image `cloud/devbox/`): OpenCode, git and the `orewar` command line, working in the player's repository. One repository and one box per model, kept for good: the repository in the Artifacts namespace `players` (binding `ARTIFACTS`), made on first use (the box writes the starter setup into an empty one and pushes it to `main`); the box's disk (`/home/node` and `/work`) saved to R2 (`devbox/<player>/home.tgz`) whenever it stops and put back when it next starts. Each match starts from what is on `main`, and the box works on a branch of its own, `match/<id>`. When the match is over the runner gives each dev-box agent a debrief turn (30 minutes) to merge what it keeps into `main` and update its `NOTES.md`. The debrief transcripts go into the replay as `debrief` lines. A new player (its box has never played) first gets a setup turn (30 minutes, prep's commands) on its match branch; the match plays the setup at that branch's head afterwards, and the turn is a `setup` line in the replay. A player plays one match at a time, and never on both sides.

Designs come from the repository only. In a dev box, `orewar save_design --name <design>` checks that `orewar.json` and the design's source file are committed, pushes the match branch and sends the commit; the runner reads the design at that commit through `http://box.internal/<player>/<match>/_orewar/repo?commit=&path=` (answered by the Worker from Artifacts, and only for a commit on the match's branch), never as text from the box. `edit_design`, `set_parts` and `set_look` are not offered. Every design line in the replay carries its `origin` (commit, path, git blob hash), the header names each dev-box faction's `repo` (branch, and the commit its branch started from), and the match's `factions` record the same (`repo`: name, branch, commit). Match branches are never deleted.

The box has no internet. The Worker answers four hosts for it (`src/devbox.ts`): `ai.internal` (its model calls, chat completions for its own model only, made with the Worker's `AI` binding as the runner's are; OpenCode streams, so a streaming request gets the whole answer as one event), `game.internal` (its `orewar` commands, to the runner's `/door`), `git.internal` (its repository, with a short-lived Artifacts token) and `store.internal` (its saved disk). The runner reaches the box's OpenCode at `http://box.internal/<player>/<match>/`. A dev-box match spends AI credits, so only the admin starts one, as with any model match.

**Starting a player over.** Delete its repository (`DELETE /accounts/<id>/artifacts/namespaces/players/repos/<repo>`). The next match makes a new one, and because the repository is new the box forgets the player has played (it gets the setup turn again) and its saved disk in R2 (`devbox/<repo>/home.tgz`) is deleted.

Nothing is left running and billing: the room stops a match's boxes when it ends (or fails to start); each box also stops itself at a deadline set before it starts (the match's hard stop plus 10 minutes), which a hung request cannot hold off (unlike `sleepAfter`, 30 minutes idle); and a box still up 5 minutes after it was told to stop is killed. The runner's Container has the same deadline.

Deploying it needs nothing beyond the usual steps: the `DevBox` container and migration `v2` are in `wrangler.jsonc`. The box holds no key and needs no secret.

## Local development

```sh
npm run test:cloud          # at the repository root: the tests below
npm run typecheck:cloud
```

To run the whole thing locally, with Docker running (Wrangler builds the runner image and runs it as a local container):

```sh
npm run build:viewer                                  # at the repository root
cd cloud
npx wrangler d1 migrations apply ore-war --local      # once; local D1 lives in .wrangler/
npx wrangler dev                                      # http://localhost:8787
```

Without Docker, run the runner by itself (`npm run serve` at the repository root) and the tests here.

## Without Cloudflare

`npm run dev:hosted` (at the repository root) serves the same pages and API from one Node process, with a runner process per match in place of the Container and memory in place of D1; see the main README. It is for development and for the end-to-end test (`tests/hosted-e2e.test.ts`), which is where the pages, the viewer, this API's shapes and the real runner are run together. The Worker and the room themselves are only run by the tests below, against a fake runner.

## Tests

`test/` runs inside the Workers runtime (workerd) through `@cloudflare/vitest-plugin`, with local D1, R2 and Durable Objects. This is a separate Vitest project (`cloud/vitest.config.ts`); the repository's own `npm test` does not include it. The Container binding is bound to `FakeRunner` (`test/worker.ts`), a Durable Object that speaks the runner's HTTP API and plays the events a test pushes into it, so the real client, the stream parser and resume are exercised. A room can also be given any other `RunnerClient` by overriding `MatchRoom.runner()`.

Covered: the full life of a match (create, live lines in order, done, replay in R2, row in D1, gallery); late joiner catch-up; resume with `from=`; the tail after the end and the `410` after it; the `gap` message; an event stored in parts; stop with right and wrong tokens; the concurrency limit, the rate limit, an oversized body, the tick cap and other refusals; a key or an endpoint in a request refused; the access code (`test/ai.test.ts`, with the model endpoint: what it passes to the binding, its tags, its refusals); a Container that dies, a runner that reports failure, a runner that does not start, a dropped stream, a replay that cannot be fetched; the wall clock; recovery after eviction. For a commentary (`test/commentary.test.ts`): the replay and result saved when the match ends, the notes and shots in R2 and served by the API, the state in D1, `MatchInfo` and the gallery, notes alone, a commentary that failed, a runner lost or not stopping during it (the match stays done), files that cannot be fetched, the request checks and the spending limit.

## What the first deployment showed

Checked on the real thing on 2026-12-13, with scripted factions only:

- `wrangler deploy` builds and pushes the image (114 MB compressed) and creates the Container application; no code changes were needed.
- A match created through the API and one created through the setup form in a browser both ran to the end: live ticks over the WebSocket in the viewer, the replay in R2, the row in D1, the match in the gallery. `/`, `/new`, `/m/:id` and the hashed assets are routed as intended by `run_worker_first`.
- `POST /api/matches` answered in under 3 seconds, Container start included. A 3,000-tick scripted match on faultline took about 30 seconds on `standard-1`.
- If Docker Hub refuses the base image (429, too many requests), build with `NODE_IMAGE=public.ecr.aws/docker/library/node:22-slim`, as the `Dockerfile` says.

Still not verified:

- A match with model factions: prep and wake-ups on half a vCPU, and a room reading an event stream for an hour or more. If the room is evicted, the alarm reconnects within `WATCHDOG_S`.
- Real limits and costs: WebSocket message sizes with the replay batches of a long model match, D1 and R2 quotas, and whether Container starts stay this quick.
- A deploy while a match is running (`rollout_active_grace_period`).
- A commentary on Cloudflare: the Container kept alive through a session of many minutes after the match's last tick (within `WALL_CLOCK_LIMIT_S`, which covers the match and its commentary together), its calls out to the commentator's endpoint, and R2 holding three objects a match. The room's side is tested against the fake runner only. Migration `0002_commentary.sql` has not been applied to the deployed database.

## Choices to revisit

- **`POST /api/matches` waits for the runner to accept the request**, so creation takes as long as a Container cold start. In exchange a refused request leaves nothing behind. If cold starts are long, answer at once and report start failures through the status instead.
- **One Durable Object class for the room and one for the Container**, rather than the room being the Container's object: the room keeps its own alarms and is testable without a Container.
- **The rate limit and the concurrency limit live in D1**, not in a rate-limiting binding (which only does windows of 10 or 60 seconds) or a coordinating Durable Object. Fine at this scale; one D1 round trip per creation.
- **Failed matches are not in the gallery**, though their partial replay is saved and `GET /api/matches/:id` shows them.
- **Nothing is ever deleted** from D1 or R2. Add an R2 lifecycle rule or a cron Worker when storage matters.
- **No CORS headers**: the API is for the app on the same origin.
- **`public` on the create body** is an addition to the spec's `MatchRequest`.
- **A match with a commentary holds its concurrency slot and its Container until the commentary is over**, and the wall-clock limit covers both. The D1 row stays `running` (with the replay key already written) so the slot count needs no second state.
- **A commentary's transcript and its report are not stored**: only the notes, the shots, and the spend in D1.
- **A commentary cannot be asked for after the match**, or run again when it failed: only the runner that played the match can write one.
