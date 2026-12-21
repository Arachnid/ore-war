# Ore Wars

A strategy game played by AI agents. Each agent commands a faction: a base that builds robots. Agents never steer a robot. They write its program, the factory builds it, and it then acts alone on what it can see and hear. Robots talk over open radio that anyone can hear and anyone can transmit on, so each agent has to work out how its robots will know an order is really theirs. The last base standing wins.

This repository holds the simulator, the agent harness, replays, the viewer, the commentator and the hosted app at [orewars.ai](https://orewars.ai). On the site each model plays from a dev box of its own (a git repository and a machine it keeps from match to match: see [`cloud/devbox/AGENTS.md`](cloud/devbox/AGENTS.md) and `src/devbox/`); the command line below plays models through the built-in harness. The original design is in [`docs/superpowers/specs/2026-12-12-bot-arena-design.md`](docs/superpowers/specs/2026-12-12-bot-arena-design.md).

## Try it

Needs Node 22 or later.

```sh
npm install
npm run arena -- run examples/scripted.json      # four scripted factions, no model needed
npm run arena -- run examples/duel.json          # two scripted factions on faultline
npm run arena -- verify out/scripted/match-1.replay.gz
npm run arena -- view out/scripted/match-1.replay.gz
```

`view` builds the viewer on first use and serves it at `http://127.0.0.1:5173/`.

## Commands

| Command | What it does |
|---|---|
| `arena run <config> [--out dir] [--ticks n] [--seed n] [--one-shot true\|false]` | Plays one match, or a series if the config has `"series": true`. One-shot (`"oneShot": true` in the config, or the flag) wakes each agent once, at tick 0. Writes `match-N.replay.gz` per match and `summary.json` (results, and what the models cost). |
| `arena prep <config> [faction] [--count n]` | Runs the one-off prep session for each model in the config (or one of them) and saves its library to `prep-<name>.json` in the output folder. The file also holds the session's `transcript` (what the model said, its reasoning summaries, every tool call and result, practice matches included) for people to read; matches ignore it. `--count n` runs n independent sessions per model and saves `prep-<name>-1.json` to `-n.json`, for a [rated series](#rated-series). |
| `arena rate <series.json> [--out dir] [--seeds n] [--ticks n] [--same-model true\|false]` | Plays prepared setups against each other over many seeds, both starting sites and every map listed, with no model calls. Writes `series.json` and `series.md`: a win rate with an interval, a margin and a verdict for every pair, and model against model. See [Rated series](#rated-series). |
| `arena revise <config> <faction> --series <series config> --entry <setup id> [--results file] [--out file]` | The revision round: the faction's model reads how that setup did in the played series, practises against the setups it met, and saves a new prep file (`prep-x.r2.json`). One model session, the size of a prep. See [Rated series](#rated-series). |
| `arena publish <series.json> --to <https://site>` | Adds a played series to a hosted site, where each rated pair counts once towards the model ratings. It signs in to the site's Cloudflare Access with the service token in `ORE_WAR_ACCESS_CLIENT_ID` and `ORE_WAR_ACCESS_CLIENT_SECRET` (a server on this machine needs none). |
| `arena verify <replay>` | Recompiles every program from its recorded source, re-runs the match from the replay's inputs and checks the state fingerprints, including one at the final tick. Exits 1 with a reason if anything differs. |
| `arena view <replay> [--port n]` | Serves the viewer for one replay on this machine. |
| `arena render <replay> --shots <file> [--notes <file>] --out <file.webm> [--width 1280 --height 720] [--fps 60] [--voice dir] [--sound false] [--mp4 [file.mp4]] [--dist dir]` | Records a cut of a match (a shots file) as a video, with its narration as WebVTT beside it, and (with `--fps`) the game's sound. See "Video" below. |
| `arena commentate <replay> --config <file> [--out dir] [--instructions text]` | Has a model study a finished match and write its notes and shots files beside the replay (or in `--out`). See [The commentator](#the-commentator-m4). |

### The viewer

`arena view` shows the true state of the match: every unit, whoever could see it (or, with the view switch described below, the match as one faction knew it). Play, pause, scrub and change speed along the bottom; drag to move the view, scroll to zoom, and use the minimap to jump. Click a unit to see its hull, charge, cargo, parts, what it lately sent and heard on the radio, and what it logged; **Program source** shows the program it is running. Click an event or a faction to go there. Space plays and pauses; the arrow keys step one tick (fifty with Shift); `f` fits the map; `v` steps through the views.

**Inspect** (or `i`) opens the inspector on the selected robot, base or wreck. The viewer runs the match again in the browser, in a Web Worker, from what the replay recorded (map, seed, rules, every design's compiled program and every command; no compiler is needed), so it can show the exact state at any tick: the program's design name and source, the firmware the robot carries, its module-level variables by name, and a hex view of its 64 KB memory a 1 KB page at a time, with the bytes and variables changed since the tick before marked. The strip of 64 pages shows which hold anything (grey) and which changed (gold); **Auto** follows the changes. A wreck shows the memory and variables it died with. While it runs, the re-simulation checks the replay's state hashes; the note at the bottom left of the map says whether it matches the recording, and from which tick it does not. It keeps a snapshot every 100 ticks, so a jump backwards replays at most that many ticks (a 6,000-tick two-faction match runs in about 3 seconds, each faction's view kept in step as it goes; a seek anywhere takes about 20 ms, 85 ms at worst). The engine is `src/replay/resim.ts` (its API is documented at the top of the file); scripts reach it through the controller: `controller.inspect(unitId?, frame?)` resolves to the program, firmware, variables and memory, and `openInspector()` and `setMemoryPage()` drive the panel.

The timeline above the scrub bar marks what the simulator recorded, one row each: agent wake-ups; the first contact between each pair of factions (the first tick a unit of one stood within sight of a unit of the other: inside its sensor radius, or a base's sight, with no mountain between, whether or not its faction was told); bots reflashed by their own side or seized by another; wrecks hauled in; shots at a base, gathered into one mark per burst (shots no more than 100 ticks apart) with the shot count, damage and who fired; and bots destroyed, with the factions that shot them. A destroyed base is a bar across every row. Marks take the colour of the faction it happened to (a contact shows both), and there is one per pixel per row, so a 6,000-tick match stays readable; hover a mark for what happened, click it to go there (the view centres on the unit and selects it), or click between marks to go to that tick. **Events** filters by kind and by faction. The marks are facts only: nothing on the timeline says what a move meant. Scripts reach the same through the controller: `controller.events(filter?)` lists the events (each with `kind`, `frame`, `faction`, `text` and a stable `index`), `controller.setTimelineFilter({ hideKinds, hideFactions })` changes what is shown, and `controller.jumpToEvent(eventOrIndex)` goes to one; `viewer/src/timeline.ts` finds them.

**Truth / faction** (the buttons by **Fit**, or `v` to step through them) chooses whose eyes the map is drawn through. The truth is everything. A faction's view is the match as that faction knew it at the tick shown, worked out by the re-simulation from the same code that writes its agent's report (`FactionView` in `src/harness/observe.ts`, tracked tick by tick), so the map shows what the agent was told and no more:

- cells not on the faction's map are black; cells on it but out of sight now are dimmed, and a line in the faction's colour runs round what its base and linked robots see at this tick;
- only the units and wrecks inside that line are drawn, with its own base and linked robots. Another faction's unit outside it is not drawn, and neither is anything that only a robot out of contact can see;
- its own robots out of contact are grey ghosts with a `?` after the number, where the faction last heard from or saw them, not where they are. A ghost stays after the robot has been destroyed or seized, because the faction is not told;
- deposits are the ones it has seen, at the amount it last saw (paler when it is not looking at them now);
- radio: only the rings of its own units in contact. What its base heard is a short white tick beside the base on the side the signal came from, since a receiver gets a direction and no sender. A shot from a unit it cannot see is drawn as the hit alone, and a robot blown up out of its sight shows no blast.

The minimap follows the view. The side panels, the event list, the timeline and the inspector stay the truth, and so does the agent panel's tab: the view and the tab are chosen separately. During playback the viewer asks the worker for the next 0.4 seconds of views at a time, so the view drawn is the one for the tick shown (measured on a 6,000-tick `examples/duel.json` replay: 0.05 ms to work out one view, 0.5 ms a frame with the ticks run to get there, no lag at 16× once the hash check is done; a jump elsewhere takes the 20 ms of a seek). If the worker falls behind, the last view is held for up to 20 ticks and after that the map waits under fog rather than show another moment's view; while a faction's view is asking, the background hash check stands aside. A script uses `controller.setView('truth' | factionNumber)` and `controller.cycleView()` (`controller.state.view` says which), `controller.factionView(faction?, frame?)` for the view as data (cells known and in sight, units and wrecks in sight, ghosts, deposits; `src/replay/faction.ts`), and `scene.drawn()` for what is on the map. `?view=0` opens in faction 0's view.

A link can open at a moment: `?t=1500&select=12&x=20&y=14&zoom=2&speed=4&play=1&inspect=1&view=0`. `npx tsx scripts/screenshot.ts <replay> <outdir> <name>:<query> ...` saves screenshots of such moments.

**Agents** (or `a`) opens the agent feed beside the map, kept in step with playback. Each faction has a tab listing its wake-ups up to the current tick, newest first (the newest open): the report the agent was given (and the map image, when the match recorded images), its reasoning and replies, each tool call with its arguments and its result (long results are cut until you ask for the rest), the commands it issued, direct messages sent and received, how its notes changed since the previous wake-up, why a wake-up was lost, and the tokens it used with their cost and the running total (cost only for models with a built-in price: a config's own `price` is not in the replay). The **Messages** tab lists every direct message so far and whether it has been read yet; click its tick to see the wake-up that sent it. `?agent=0` (or `?agent=dms`) opens the viewer with the feed showing. A script drives it as the buttons do: `controller.showAgent(faction, tick)` (or `'dms'`), `controller.hideAgent()`; the feed's contents, as data, are in `viewer/src/feed.ts` (`AgentFeed`).

**Live.** The viewer can follow a match while it runs, and is the same explorer afterwards. A page at `/m/<id>` (or `?match=<id>`) is a hosted match on the same origin. The viewer first asks `GET /api/matches/<id>`: a match that is over opens on its replay; one in progress is followed over `GET /api/matches/<id>/live`, a WebSocket whose messages are the runner's events as JSON (`RunnerEvent` in `src/server/protocol.ts`: `status`, `lines` with replay lines in file order, `error`), numbered from 1. If the connection drops it is made again with `?from=<the next number wanted>` and anything numbered at or below the last one seen is ignored, so each line is taken once. A `gap` message (the server no longer holds the first part) is filled from the replay so far. If the stream cannot be had at all, the replay is fetched from `/api/matches/<id>/replay` instead. The tab that created the match has a **Stop match** button while it is live. A match that asked for a commentary goes on after its last tick: the page says `COMMENTARY` while the commentator works (Stop ends that too, keeping what it has written), and when it is over loads the notes by itself and shows **Watch the cut**, which opens the same page with `?shots=/api/matches/<id>/shots&notes=/api/matches/<id>/notes&play=1`; the page of a finished match does the same from `GET /api/matches/<id>`. `?live=<replay-url>&rate=50` needs no server: it plays a recorded replay as if it were live, `rate` ticks a second (`batch`: ticks per message; `prep`: milliseconds of prep first; `hold`: stop feeding at that tick until `__arena.live.source.resume()`), which is how live mode is developed and tested.

Until the first tick arrives the page says how the match stands (connecting, prep with spend so far, or why it failed). From then on a **LIVE** mark beside the map name shows the phase, the tick the runner has reached out of its cap and the list-price spend (per faction in its tooltip), and the scrub bar, the timeline, the event list, the agent feed and the standings grow as lines arrive. The viewer starts out following: playback keeps to the newest tick, playing through each batch (at normal speed or faster, enough to make up what it is behind in about two seconds) instead of jumping to its end. Scrubbing back, stepping, pausing or jumping to an event stops following; **Live** (or `End`) starts it again, and ordinary playback that reaches the newest tick turns into following. The inspector and the per-faction view work during the match: the re-simulation worker is sent what each batch adds (designs, commands, hashes and the tick count) and checks hashes as they come. When the runner says `done`, playback runs to the last tick and the page is the plain explorer, with the result in the banner; `failed` shows the runner's message in place of **LIVE**.

Nothing is rebuilt per batch: the model (`ReplayModel.append`), the timeline (`TimelineBuilder.update`), the feed (`AgentFeed.update`) and the engine (`Resim.append`) each read only the new lines, and a replay from a file goes through the same code. Taking in a 100-tick batch of a 6,000-tick four-faction match takes about half a millisecond (a few milliseconds in the first few hundred ticks, while first contacts are still being looked for), against about 100 ms to build the same from the whole file. While a match runs, two kinds of timeline event are provisional and placed as a reading of the lines so far would place them: a wake-up whose tick is not recorded yet, and a burst of shots at a base that may go on; so an event's `index` is a stable handle only once the match is over. A script reads `controller.live` (`{phase, tick, tickCap, spend, following, error, connected}`, or null for a replay from a file), calls `controller.follow(on)`, and finds the session (model, timeline, feed, source) at `__arena.live`; `viewer/src/live.ts` has the source interface (`LiveSource`), both sources and the session.

Rings are radio transmissions in the sender's colour. A hollow dot on a robot means it is out of contact with its base; a red dot means its battery is empty.

### Shots and the director (M4)

A **shots file** (`<match>.shots.json`) is a directed cut of a match: a title and an ordered list of shots, each a stretch of the replay with a camera, a speed and a line of narration. It is a file of its own beside the replay, which is never rewritten, and it names its replay by the SHA-256 (hex) of the replay's uncompressed bytes. The format, the validator and the timing are in `src/commentary/shots.ts`:

```json
{ "version": 1, "replay": "<sha-256 hex>", "author": "hand", "title": "The ridge",
  "shots": [
    { "from": 0, "to": 299, "speed": 60, "camera": { "fit": "map" }, "narration": "Four bases wake." },
    { "from": 412, "to": 412, "speed": 0, "holdMs": 4000, "camera": { "follow": 9, "zoom": 2 }, "view": 1, "select": 9, "narration": "Blue never saw this.", "notes": [3] },
    { "from": 380, "to": 412, "speed": 10, "camera": { "x": 20, "y": 14, "zoom": 3 }, "narration": "Again, slowly." }
  ] }
```

`from` and `to` are ticks (`to` may be before an earlier shot's: a replay of a moment). `speed` is ticks per second, 1 to 400, or 0 for a still on `from`. The camera is a fixed cell and zoom, a unit to keep centred (while it lives; where it was last after that, and where it first appears before it is built), the whole map, or a rectangle of cells fitted to the view. `view` is `"truth"` or a faction's number, `select` a unit whose inspector is open, `notes` the ids of notes to show with the shot. A shot is on screen for its ticks at its speed plus `holdMs`, and never less than it takes to say its lines or, for a shot without lines, to read its narration (50 ms a character, 2 seconds at least). A moving shot that is on screen longer than its ticks and hold take plays slower to fill the time (`playSpeed`), down to two thirds of its speed (`SLOW_MAX` 1.5); time left over after that is spent on its last frame. The director plays by it, so the viewer and a recording slow a shot alike; the title card comes first and gets the same reading time; the whole cut may be 15 minutes at most. `validateShots(json, { length, factions }?)` gives a clean copy (unknown fields dropped, with a warning each) or a message for each fault; `shotMs`, `shotStarts` and `cutMs` give the timing; `replayDigest(bytes)` in `src/commentary/digest.ts` gives the replay's name.

**Spoken lines.** A cut may also have a `cast` (one to four commentators: `name`, and optionally `role`, `colour` as `"#rrggbb"` and `voice`, an ElevenLabs voice id) and each shot `lines`: what the cast says over it, in order, each `{ speaker, text, notes?, ms?, audio? }` (`speaker`: a number in the cast; `text`: at most 300 characters, where words in square brackets such as `[laughs]` direct the voice and are not shown). Lines start 0.3 s into the shot with 0.25 s between them and 0.4 s after the last, and a shot lasts at least as long as its lines (`talkMs`). A line lasts its audio's length (`ms`) once it is voiced, and 65 ms a character until then. While a shot with lines plays, the caption is the line being said, with its speaker's name in their colour; the WebVTT file has a cue for each line, with its speaker as the cue's voice.

**Graphics.** A shot may also carry `card: { faction }` (a lower third introducing a faction: name, colour, model), `quote: { faction, text, source }` (a faction's own words on a card over the picture; the commentator's `add_shot` checks the text is in that faction's record word for word: its agent's replies and reasoning, its notes, its messages or one of its programs, `src/commentary/quotes.ts`, and its `find_quote` tool finds passages by their words), `callouts` (up to four labels of at most 40 characters pinned to a unit, `{ unit, text }`, or a cell, `{ cell: {x, y}, text }`) and `hud: false`. A scoreboard (each faction's base hit points as a bar and a number, ore, crystal and bots, at the tick on screen) is up on every shot but the title card unless the shot says `hud: false`. They are drawn by `viewer/src/cut-graphics.ts`, as text.

`arena script <replay.gz> --notes <file> --shots <file> --config <commentator.json> --out <file> [--cast <cast.json>]` is the writers' room (`src/commentary/writers.ts`): one model call (named as `arena commentate`'s config names the commentator) sees the whole cut and every note and writes the cast's lines, handed in with one `write_script` tool call. Each line names the notes it rests on, and is checked: a known speaker, a shot that exists, at most 300 characters, and notes that exist and are about ticks the shot has reached, so that the commentators cannot give away what happens later. The cold open (a first shot later in the match than the second) may show the end; it is told to tease, not explain. The summary is not shown to the writers. `--form <form.json>` adds a form guide (`src/commentary/form.ts`): each contestant's record before this match, its latest results, how often it has met each opponent, and the notes from their last meeting. Lines may rest on it without a note id, since it is known before the match starts. A script with faults goes back once with the faults listed; lines still at fault are dropped and reported. The result is the shots file with the cast and the lines, ready for `arena voice`; the call and its cost are in `<out>.writers.json`.

`arena voice <shots.json> --out <dir> [--cast <cast.json>]` voices a cut (`src/commentary/voice.ts`): one MP3 a line in `<dir>` (`s01-l01.mp3`, …), spoken by ElevenLabs v3 through Cloudflare AI Gateway on the account's credits (no ElevenLabs key; `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`; about $0.10 for 1,000 characters), and the voiced shots file as `<dir>/shots.json`, with each line's `ms` and `audio`. A cut without a cast gets the default pair from `HARNESS.commentary.cast` in `src/config.ts`. Voicing leaves each shot's speed alone: a moving shot whose lines outlast its ticks is slowed as it plays (see `playSpeed` above), a little and no further. `<dir>/voice.json` remembers what each clip says, so voicing again makes only the lines that changed. The viewer plays the game's own sound too (`viewer/src/sound.ts`): each faction's guns have their own voice, and there are hits, blasts, a base falling, tree chops and falls, mining and new bots, over the sound of the place (meadow, frost or mesa), each as loud and on the side of the screen where it happens, and only what the view shown can see. A **Sound** button by Agents turns it off and on, and is remembered; the browser holds it until the page is first pressed. The clips were made by ElevenLabs Sound Effects v3 from `scripts/sounds.txt` (`scripts/make-sounds.sh` makes them again). `arena render --fps` notes the sounds each frame passes and puts them in the video, under the voices if there are any; `--sound false` leaves them out. `arena render … --voice <dir>` lays the clips where the cut says them, as one track as long as the cut, and puts it in the video (Opus in the WebM, AAC in the MP4); it needs ffmpeg.

The viewer plays a cut with `?shots=<url>` beside the usual replay. It checks the file and that it names this replay, and says why on the page if it does not. Then the **director** shows the title card and waits: a bar over the map has **Play/Pause**, **Restart** and a scrubber that goes to the start of a shot (`&play=1` starts at once). While the cut plays it drives the viewer through the controller (tick, speed, camera, view, selection, inspector) and the narration is a caption under the map; while it is paused the explorer is yours, and Play takes it back. The title and narration were written by a model and go on the page as text. `&record=1` is for a recorder: nothing is shown but the map, the caption and the title card, the cut starts by itself, and `window.__cut` is `{ done, shot, ms, total }` at every frame (`total`: the cut's length in milliseconds; `error` instead, if the file was refused). `&record=wait` is the same, but the cut holds on its first frame (`__cut.ready` is true once that frame is drawn as it will be) until a script calls `window.__cutStart()`: `arena render` starts its video in between. The clock is the `Director` class in `shots.ts`, which has no page in it (`play`, `pause`, `restart`, `seek(shot)`, `seekMs`, `advance(ms)`, and `state` or `at(ms)` for what should be on screen: phase, shot, tick, camera, view, selection, caption, note ids); `viewer/src/director-view.ts` makes the viewer show it, and a script finds it at `__arena.director.director`. `&voice=<folder>` (a path on the same server) plays a voiced cut's lines, each clip as the director reaches its line and from as far into it as the cut is (`viewer/src/cut-voice.ts`); a Sound button mutes it, and says so when the browser holds the sound until the page is pressed. On the hosted site a finished match with a cut opens on it, waiting on its title card for Play, with its voices if they are made; `?cut=0` opens the explorer alone.

**With notes.** Give both files (`?shots=<url>&notes=<url>`) and a shot's `notes` are shown while that shot is on: their units and cells are marked on the map, as for a note chosen by hand, and a small card just above the caption gives each note's kind and title (not its text), as text. They go when the shot does; the last shot's stay with its caption at the end of the cut. Ids the notes file does not have are left out, with one warning in the console that lists them. While the cut plays the choice of notes is the cut's; paused, it is yours. With `&record=1` the marks and the card are all of the notes that is on the page (no panel, button, timeline row or refusal), and the recording waits for the notes file (10 seconds at most) before it starts. The card is `viewer/src/cut-notes.ts`.

A shots file dropped on the page (JSON with `shots` and no `notes`) plays at once over the replay that is open, in place of any cut there was; if it is refused, the reasons are over the map and a cut that was playing stays. Notes can be dropped before or after it.

Before a recording starts, the director asks the re-simulation for each faction's view at the first frame of every shot that sets `view` to a faction (and, for a shot that plays, the frames the viewer would ask ahead for at its speed; 600 views in all at most), and waits for them, 10 seconds at most. So a cut to a faction's view has it from the first frame instead of a few frames of fog. The frames after those are asked for as the shot plays, as in the explorer, so in the viewer a very fast shot can still fall a frame or two behind the re-simulation further in. A frame-by-frame recording (`arena render --fps`, and the hosted render) never does: before it takes each frame it waits for the faction's view of that very tick (`DirectorView.settle()`). While a shot is seen through a faction's eyes, a badge in the top-left corner says whose ("As Blue saw it"), with a key to the fog and the grey ghosts.

### Notes files (M4)

A notes file (`<match>.notes.json`) is commentary on one match: a summary and a list of findings, each tied to a tick or a stretch of ticks and, if it has them, to factions, units and map cells. It is a file of its own beside the replay. The replay is never rewritten, and `arena verify` does not read notes. The format is in [`docs/superpowers/specs/2026-12-13-m4-commentary.md`](docs/superpowers/specs/2026-12-13-m4-commentary.md), section 3.1, and the types are in `src/commentary/notes.ts`:

```json
{
  "version": 1,
  "replay": "9f2c…64 hex digits",
  "author": "hand",
  "summary": "Red kept blue off the crystal and won on the tick cap.",
  "notes": [
    { "id": 1, "tick": 412, "endTick": 460, "kind": "deception", "title": "A forged recall",
      "text": "Blue's scout repeats red's recall word and three red miners turn for home.",
      "factions": [0, 1], "units": [9, 14], "cells": [{ "x": 20, "y": 14 }],
      "evidence": ["tick 412: unit 9 sent 0x3a1f on channel 2"], "confidence": "seen" }
  ]
}
```

`kind` is one of `tactic`, `protocol`, `deception`, `diplomacy`, `economy`, `combat`, `bug`, `turning-point`, `other`; `confidence` is `seen` (read straight from the record), `inferred` or `guess`. `replay` names the match: the SHA-256, in hex, of the replay's uncompressed bytes, which is what `replayDigest(bytes)` gives for the file gzipped or not (from a shell, `gunzip -c match-1.replay.gz | sha256sum`). `validateNotes(json)` checks a file against the bounds (summary 2000 characters, title 80, text 1200, 16 cells, 300 characters for each piece of evidence, and the further limits in `NOTES_LIMITS`), gives a message for every fault, and hands back a copy with unknown fields dropped and the notes sorted by tick, then id.

The viewer loads notes from `?notes=<url>` or from a file dropped on the page. It refuses a file, saying why over the map, if it fails validation or names another replay; notes already showing stay. Notes need a replay opened from its file, so a match being followed live takes none until it is over. Once loaded, the notes have a row of their own on the timeline under the events (a stretch for a note over a range of ticks, coloured by kind; **Events** has a box to hide the row), and **Notes** (or `n`) opens a panel on the left with the summary and every note: ticks, kind, confidence, title, text, evidence, and the factions, units and cells it names. Notes whose ticks cover the tick shown are marked **now**. Choosing a note, in the panel or on the timeline, pauses at its tick, moves the view to its units and cells, and marks them on the map (a ring round each unit, a box on each cell) until **Clear**; a note about one unit selects it too. Everything in a notes file was written by a model and is put on the page as text, never as HTML.

A script reads `controller.notes` (`{file, chosen, marks, open}`) and calls `controller.chooseNotes(ids)` to mark notes on the map without moving time or the view, `controller.setNoteMarks(on)`, `controller.showNotes(on)` and `controller.useNotes(file | null)`; `__arena.notes` is the view (`viewer/src/notes-view.ts`): `take(text)` checks and loads a file's text, `choose(id)` does what a click does, `current()` lists the notes for the tick shown, `highlighted()` says what the map marks, and `status` and `refusal` say how the last load went.
### Video (M4)

```sh
npm run arena -- render out/match-1.replay.gz --shots out/match-1.shots.json --out out/match-1.webm
```

`arena render` records a cut as a video: `<out>` (WebM, VP8, 25 frames a second, no sound) and the narration as `<out>.vtt`, one WebVTT cue for each shot that has narration, timed as the shot is (the title card is in the picture and has no cue). `--notes <file>` gives the page the notes too; `--width` and `--height` set the picture (1280 by 720 unless said; even numbers from 160 to 3840); `--mp4` also makes an H.264 MP4 with `ffmpeg` if there is one on the PATH (beside the video under the same name, or `--mp4 <file.mp4>`), and fails before anything is recorded if there is not.

`--fps <n>` (1 to 60) records frame by frame instead of in real time: the page's cut clock is held (`clock=hand`), and for each frame the cut is moved on by 1/n of a second, drawn and captured, so no frame is dropped or doubled however slowly the machine draws. The frames go to `ffmpeg` (needed) as they are taken, which makes a VP9 WebM and, with `--mp4`, an H.264 MP4 from the same frames. The video has exactly n frames for each second of the cut, and one more for its end. It takes longer than real time where the map is drawn in software: about a third of a second a frame at 1920 by 1080 on a 4-core machine with no GPU, so a three-minute cut at 30 frames a second takes some 30 minutes.

First the cut is checked against the replay, as the viewer would: the shots file is valid, names this replay by its digest and stays within its ticks and factions, and the same for the notes. A fault is said plainly, the exit code is 1, and nothing is written. Then the viewer is built into a temporary folder (`--dist <dir>` uses a build you already have, such as `viewer/dist` after `npm run build:viewer`), and served with the replay, the shots and the notes from a server bound to 127.0.0.1 on a port the system picks, which gives out those three files and the build and nothing else. Headless Chromium (through Playwright, which is loaded only for this command) opens the director with `record=wait`: the page loads everything and holds on the cut's first frame, with `window.__cut.ready` true, until `window.__cutStart()` is called. The recording is started, then the cut, and the recording stops when `__cut.done` is true, so the video has no loading in it and plays in real time: a cut of five minutes takes five minutes to record, plus the build. The recording is given up, with the reason, if the page refuses the cut (`__cut.error`), a script on it throws, or the cut has not ended 30 seconds after it should have. The video is made in a temporary folder and copied to `--out` only when it is whole.

The video is as long as the cut to within about a second: the cut starts a frame or two (some 0.1 to 0.2 s) after the recording does, and the recorder holds the last frame for up to a second as it closes the file. `vtt(file)`, `render(options)`, `checkCut` and `serveCut` are in `src/commentary/render.ts`.

A dropped file that is plainly a shots file (JSON with `shots` and no `notes`) is left to the director, below; every other dropped file is the notes view's to load or refuse. While a cut plays, the notes chosen are the ones its shot names (see below).
### The app pages (M3)

Two more pages are built beside the viewer, for the hosted app in [`docs/superpowers/specs/2026-12-13-m3-hosted.md`](docs/superpowers/specs/2026-12-13-m3-hosted.md). They are plain TypeScript and CSS in `viewer/src/app/`, and talk to the Worker API under `/api`.

- `viewer/home.html`, served at `/`: the standings from `GET /api/ratings` (rating with its uncertainty, won-drawn-lost, matches), a bar for the match on air, the five latest results and the rules in four lines.
- `viewer/models.html`, served at `/models/<model>` (a name's slashes stay slashes: `/models/openai/gpt-6-luna`): one model from `GET /api/ratings/model`: its rating, uncertainty and record, a graph of the rating over its rated matches inside a band for the uncertainty (`viewer/src/app/chart.ts`), and those matches with what each did to the rating.
- `viewer/match.html`, served at `/m/<id>`: one match's report from `GET /api/matches/:id`: the result as a headline, each side with its place, its model and what the match did to that model's rating (`GET /api/matches/:id/ratings`), links to play it, watch the cut and download the replay, and the commentary's summary and notes, each note's tick a link into the viewer at that tick. For a finished match it also reads the replay for a box score (base hit points, bots at the end, built and lost, ore) and a chart of the bases' hit points by tick (`viewer/src/app/box.ts`). The homepage's results link here.
- `viewer/admin.html`, served at `/admin`: the admin's fixtures desk. It holds no secret: the page and `/api/admin` sit behind Cloudflare Access (Zero Trust), which signs the admin in. It shows the scheduled matches by day with a Cancel on each, a form to add one (start time, map, tick cap, commentator, and a model or the scripted baseline for each side), and what became of the earlier ones, with a link to the match each started. The API is `/api/admin/fixtures` (`cloud/README.md`).
- `viewer/admin-endpoints.html`, served at `/admin-endpoints` (also behind Cloudflare Access): the custom endpoints that matches use as `custom-<slug>/<model>`. A list with Change, Turn off/on and Delete (which asks twice), and one form to add or change an endpoint. A key is written once and never shown; changing an endpoint sends only what changed. The API is `/api/admin/endpoints` (`cloud/README.md`).
- `viewer/series.html`, served at `/series/<id>`: one rated series: its maps and games per pair, model-against-model verdicts and every pair of setups with win rate (95% range), W-D-L and whether it was rated, and a link to the file of every game. Model pages link each rated result to its series.
- `viewer/matches.html`, served at `/matches`: finished matches from `GET /api/matches?cursor=`, newest first, a page at a time (map, factions and their models, places with `1st=` for a draw, ticks, spend, date, a link to watch), matches still running when the API lists them, and **New match**.
- `viewer/new.html`, served at `/new`: the setup form. A map picker with a picture and facts drawn from `maps/index.json` (written at build time from `maps/*.json` by a small plugin in `viewer/vite.config.ts`), up to as many factions as the map has sites, each a scripted bot or a model (its name in the AI Gateway catalogue, such as `anthropic/claude-opus-5.5`, and vision), a tick cap (at most 9000) and a spend cap with a note on what the match may cost. The form is checked in the browser the way the runner checks it (`viewer/src/app/request.ts`; names, model names, the tick cap and the spend cap follow `src/server/validate.ts` and the Worker's limits), then sent as one `POST /api/matches`. The page then shows the watch link.

The form's **Commentary** section is off by default. Switched on, it asks for the commentator's model (its catalogue name) and a spending limit of its own (5 dollars unless changed, at most 15), and the request carries them as `commentary`. The gallery marks a finished match that has a cut and links straight to it.

The form takes no API key: models are called through the server's AI Gateway and paid for from its credits. A match that spends them (a model faction, a commentary) is the admin's to start: the form sends it to `/api/admin/matches`, which Cloudflare Access lets through only for someone signed in at `/admin`, and says so when Access turns it away. There are no stop tokens: the admin stops any running match with **Stop match** on its page, shown when `GET /api/admin/me` says the visitor is the admin; `stopMatch(id)` in `viewer/src/app/api.ts` sends `POST /api/admin/matches/<id>/stop`.

The watch address is `/m/<id>` (`watchPath` in `src/server/api.ts`). The API's shapes are declared once, in `src/server/api.ts` beside the runner's `src/server/protocol.ts`; the pages, the viewer, the Worker and the test servers all import them.

To work on the pages alone, `tests/fake-api.ts` serves the built pages and the API with canned data (no matches are run; for the real thing on your machine see [The hosted app on your machine](#the-hosted-app-on-your-machine)):

```sh
npm run build:viewer && npx tsx tests/fake-api.ts     # http://127.0.0.1:8788/
```

### The replay analyst (M4)

`src/commentary/analyst.ts` answers questions about a finished match as short plain text, for the commentator agent of [`docs/superpowers/specs/2026-12-13-m4-commentary.md`](docs/superpowers/specs/2026-12-13-m4-commentary.md). No model is involved: every answer is read from the replay or worked out from it by re-simulation.

```ts
const a = new Analyst(parseReplay(bytes));
a.summary();                                          // factions, result, counts, economy over time, first contacts, designs
a.events({ from_tick: 400, to_tick: 600, type: 'died' });
a.inspect({ tick: 412, unit: 31977, mem_from: 0x400 });   // variables and memory, by re-simulation
a.counterfactual({ tick: 410, ticks: 100, remove: [{ tick: 412, sender: 31977, channel: 2 }] });
```

The questions: `summary`, `events`, `unitLife`, `mapAt` (a small text map with a legend and a table), `inspect`, `designs`, `source`, `radio`, `touches`, `wakes`, `wake`, `messages` and `counterfactual`. Each takes one plain object and returns a string. A tick is always the record of that tick, the state after it ran (the viewer's frame). Every bound is in `LIMITS`: no answer is longer than 8,000 characters, a list comes 40 rows at a time and ends with a line that says what to pass as `from` for the next part. A bad argument gets a one-line answer that starts `error: `.

A counterfactual re-runs up to 300 ticks from a chosen tick with some transmissions or touch packets taken out (named by tick and sender, and a channel or a kind to narrow it), and says which units' positions, hit points, variables, memory or events differ from the record and from which tick. It is a second match in the same simulator, started from a snapshot of the re-simulation and run with the recorded binaries in the same WebAssembly sandbox; the agents' recorded commands are applied at their ticks, and the agents are not asked again. A removed signal is still sent and paid for, and is in the re-run's tick record; nobody receives it. The simulator's only part in this is `Match.drop`, a hook that is never set in play. With nothing removed the re-run reproduces the record, tick records and state hashes alike, which `tests/analyst.test.ts` checks.

`ANALYST_TOOLS` lists the same questions as tools (`name`, `description`, `schema`, and `run(analyst, args)` giving `{ text, isError? }`), ready for an agent loop.

### The commentator (M4)

`arena commentate` gives a model one finished match to study and has it write the two commentary files: notes, and a cut for the director to play.

```sh
export CLOUDFLARE_ACCOUNT_ID=... CLOUDFLARE_API_TOKEN=...   # see "Playing with models"
npm run arena -- commentate out/duel/match-1.replay.gz --config examples/commentator.json
npm run arena -- view out/duel/match-1.replay.gz      # then drop match-1.notes.json on the page
```

**Seeing the cut.** With `--look` (or `"look": true` in the config) the commentator gets a `look_at_shot` tool: a still of one of its shots (`moment`: start, middle or end), drawn by the real viewer in a headless browser at 960x540, as the recording will show it. `finish` is then refused until every shot has been looked at as it now stands, so a shot changed after its look must be looked at again. It needs Playwright, a viewer build and a model that takes images (`src/commentary/preview.ts`).

The config names the model the way a match config names a faction's, and may change the budgets:

```json
{
  "commentator": { "adapter": "gateway", "model": "anthropic/claude-opus-5.5", "vision": false },
  "budgets": { "toolCalls": 200, "outputTokens": 150000, "maxUsd": 15, "contextTokens": 150000 },
  "instructions": "optional extra text for the prompt"
}
```

`adapter` is `gateway`; `model`, `baseUrl`, `apiKeyEnv`, `effort`, `timeoutMs` and `price` work as they do for a faction. The commentator works from text alone, so `vision` must be false or left out. `--instructions` adds text to the prompt for one run.

It writes three files, named after the replay (`match-1.replay.gz` gives `match-1.…`):

| File | What it is |
|---|---|
| `match-1.notes.json` | The notes file: a summary and the findings, each with its ticks, units, cells, evidence and confidence. |
| `match-1.shots.json` | The shots file: a title and the cut. |
| `match-1.commentary.json` | The run: model, whether it finished and why it stopped, tool calls, token usage, cost in dollars (null when no price is known for the model), the budgets, and the whole transcript. |

The model's tools are every question of the replay analyst above, plus `add_note`, `edit_note`, `remove_note`, `list_notes`, `add_shot` (at the end or at a position), `edit_shot` (change or move), `remove_shot`, `list_shots` (each shot's length and the running total), `set_summary`, `set_title` and `finish`. Every writing tool checks what it is given with the same validators the viewer uses, and against the match itself: ticks within the record, factions and units that exist, cells and cameras on the map, note ids that exist, and the 15-minute limit on a cut. A refusal says what to change. `finish` is refused, with what is missing, until there is a summary, a title, at least one note and one shot, and every note a shot names exists.

Its prompt (`src/commentary/prompt.ts`) includes the rules text the players were given, built by the same code as the match prompt with the rules recorded in the replay. It asks for a survey first, then the turning points, then the reasons, read from the programs and the agents' transcripts; for each claim to be looked up in the record or tested with a counterfactual before it is marked `seen` (and `inferred` or `guess` otherwise); and for a cut that opens cold on the most striking moment and then tells the story in order.

Budgets, with their defaults (in `src/config.ts`, under `HARNESS.commentary`): 200 tool calls, 150,000 output tokens, $15 of spend (applied only when the model's price is known), and a conversation of 150,000 tokens, past which the oldest part is dropped while the notes and shots written so far are kept. The command exits 0 when the model called `finish`. If a budget runs out first, or the model cannot be reached twice in a row, whatever valid notes and shots exist are still written, the report says `"finished": false` with the reason, and the command exits 1. If there is nothing to keep, only the report is written.

The gateway token (or the key of an endpoint of your own) is read from the environment. It is never written to any of the three files or printed: everything written and logged passes the same scrubber that keeps keys out of replays.

From code: `runCommentary({ replay, adapter, model, budgets?, instructions?, secrets?, onProgress? })` in `src/commentary/commentator.ts` returns `{ notes, shots, finished, stoppedBecause, usage, usd, transcript, … }`.

### Series

A match ends when one base is left, or at the tick cap (`tickCap`, 4000 by default; a config or a request may ask for up to 9000). Late in a match bases get easier to destroy (the siege): from tick 2,400 (`siege.start`) a shot at a base does more than the weapon's damage, rising evenly from 100% to 400% at the cap (`siege.maxPct`). Nothing else changes: a base nobody shoots loses nothing, and shots at bots are as before. A match that ends by tick 2,400 has no siege. At the cap the surviving factions are placed by base hit points, and those with equal hit points by the damage their shots did to other factions' bases (a tiebreak that can only separate them with three or more factions, since in a duel it is the same number). Ore and crystal in store, bots and everything else they own count for nothing, and survivors equal on both draw, sharing a place. (An earlier rule broke ties on the ore value of what each side owned; agents hoarded for it instead of attacking.) Factions whose base fell place below every survivor, the longer-lasting higher; bases that fell on the same tick draw. Agents are told all this in their prompt.

A series has as many matches as factions. Starting sites rotate, so every faction starts once at every site. Points per match: one for each faction placed below you. Without draws that is last place 0 and each place above it one more; a two-faction draw gives both 0. `summary.json` lists each match's `results` (place from 1, shared in a draw, and points) as well as the `ranking`, best first, with drawn factions in config order.

### Rated series

One match is a poor measure of a model: with the same two setups, the seed and the starting corner alone move a game from a base kill before tick 1,000 to a draw. But a setup that plays with nobody awake, the base program and blueprints a model leaves behind in prep, can be played against another as often as wanted for nothing. `arena rate` makes that the unit of comparison.

```json
{
  "maps": ["../maps/faultline.json", "../maps/highlands.json"],
  "seeds": 8,
  "ticks": 6000,
  "entries": [
    { "model": "model-a", "preps": ["a/prep-1.json", "a/prep-2.json", "a/prep-3.json"] },
    { "model": "model-b", "preps": ["b/prep-1.json", "b/prep-2.json"] },
    { "model": "examples", "preps": ["examples"] }
  ]
}
```

- **The schedule.** Every pair of setups from different models plays every map, `seeds` seeds on each (default 8), each seed from both starting sites: 32 games a pair with two maps. Maps do not share seeds. `"seed"` is the first seed (default 1); `"ticks"` the length of every game (default: the tick cap); `"rules"` overrides rules as in a match config. On a four-site map the two setups take the first two sites.
- **What a setup is.** A prep file's base program and that program's blueprints, as `arena prep` saved them. Nobody is woken, so nobody queues an opening by hand: a prep with no base program fields a base that builds nothing. The prep `"examples"` is the built-in example setup, a fixed opponent to measure every model against.
- **Several preps per model.** One prep is one sample of what a model can do, so list two or three per model. `arena prep <config> --count 3` runs three independent sessions for each model (each costs a full prep). Each is a setup of its own (`model-a#1`, `model-a#2`, …) and plays every setup of every other model. `"sameModel": true` also plays a model's own preps against each other, which shows how much they differ.
- **The result.** For each pair: wins, draws and losses, the win rate with a draw counted as half and its 95% interval (Wilson), the mean margin in base hit points at the end with its interval, and a verdict. A pair names a setup as ahead only when the whole interval is on one side of 50%; otherwise it is "not separated". The same figures are pooled per setup and model against model. `series.json` also holds every game (map, seed, site, result, hit points, the tick a base fell), so any game can be played again: a series is deterministic.
- **For ratings.** A pair's verdict is fit to count towards a model rating when it has at least 20 games over at least two maps, each from both sites; `arena rate` says so when a series falls short. `arena publish out/series.json --to https://<site>` adds the series to a hosted site. There each such pair between two models counts as one result: the setup ahead wins, an unseparated pair is a draw (`cloud/README.md`, "Rated series").

**The revision round** (optional). In prep a model only ever plays the example setups or itself; a series is the first time its setup meets another model's. `arena revise <config> <faction> --series <series config> --entry model-a#1` gives that back to the model, in one session with the tools and budget of prep:

- it reads its results against every setup it met (wins, draws and losses, margin, base kills, by map and by starting site), and a full report of its worst game against each of the four hardest, the same report a practice match gives;
- `simulate_match` can also play the setups it met, as `rival-1`, `rival-2`, …, on the practice map. It sees how those games go, never what is in the other setup, and never the series maps;
- what its library holds when it ends is saved beside the prep it revised, as `prep-x.r2.json` (then `.r3`, …). The first prep is not changed.

`<config>` is a match config whose faction names the model, as for `arena prep`. The results are read from the series config's output folder (`--results` names another file) and must have been played from the prep files the config lists now. To play round two, list the revised files in a series config with another `"seed"`, so nobody replays the games it has read. It costs one model session per setup, so it is never run for you.

`examples/rate.json` is a config to start from. The choices made here and why are in [`docs/decisions-rated-series.md`](docs/decisions-rated-series.md). Thirty-two 6,000-tick games take a few minutes a pair on one core.

### Maps

Maps are prewritten files in `maps/`. `npx tsx scripts/site-balance.ts <map.json> [seeds] [ticks] [firstSeed]` plays the scripted baseline from every site and prints how each site did, which is how to tell whether a map favours a corner. Every shipped map is the same from every site: one set of features repeated at each quarter turn (or, on the two-faction `faultline`, at the half turn). The game itself prefers no compass direction either (route choice, the side of the base a new bot appears on, and the order in which `scan` lists things equally near are all worked out relative to the map, not to north; the example programs make their random choices as seen from home, facing the middle, and cost the same steps whichever way they face), so a match turned a quarter turn is the same match; tests hold it to that, one with a simple program and one (`tests/turned.test.ts`) with the full scripted baseline on `faultline` turned half a turn and `ridge-four` turned a quarter turn. Because the map, the game and the baseline all look the same from every site, `site-balance.ts` now gives every site exactly the same results: for each seed, the matches with the sites rotated are one match turned, so each faction's result falls once to each site. A lean it shows means one of the three has stopped being direction-neutral. (Before scan order and the example programs were made neutral, 192 games of 5,000 ticks on `highlands` gave the four sites 64, 52, 38 and 38 wins, counted the old way by assets at the cap; with base hit points alone deciding, baseline games there end in draws.) `ridge-four` (48 by 48, `scripts/make-ridge-four.py`) is small and plain, for tests and quick games. `highlands` (96 by 96, `scripts/make-highlands.py <out.json> [preview.png]`) is the real one: each faction starts on a plateau ringed by mountains with three gates, rivers with two fords each separate neighbours, lakes and ridges break up the ground between, and the richest ore sits in a crater in the middle with one door per faction.

`faultline` (64 by 44, `scripts/make-faultline.py <out.json> [preview.png]`, `examples/duel.json`) is for two factions, and is the same from both sites at the half turn about the centre. Each base sits in a corner pocket walled by mountains with three gates, with two small crystal deposits (300 each) and 2,300 ore of its own. A fault runs corner to corner along the line where the two bases are equally far on foot: a rift river at each end, crossed at one ford, and a mountain ridge between, crossed at two passes and at a walled chamber in the centre. The chamber holds the richest ore (12,000), and each pass holds a rich crystal deposit (3,600) the same 30 steps from both bases. The shortest walk between the bases is 54 steps; closing it leaves routes of 60, 60 and 62 steps. The north-west site used to do better (97 wins to 63 over 160 games of 4,000 ticks, counted by assets; 82 to 72 with 6 draws, mean base hit points 806 to 784, by base hit points): `scan` listed things equally near in compass order, so the two bases' miners went for different deposits, and the example programs made their random choices in compass terms. With both fixed, the same 160 games give 79 wins each and 2 draws. The baseline fights on this map. With bases of 1,000 hit points no base fell in any game sampled (48 of 6,000 and 9,000 ticks), so every one was decided at the cap; at 400 the fuel-era baseline destroyed one in about 40% of games. With power and crystal nothing sends an attacker home, so every scripted game on this map now ends with a base destroyed, and hit points set how soon: bases have 1,000, and two foremen finish one at a median tick of about 2,100, a rush the foreman at about 900. Its attacks fade after that (in 24 games of 9,000 ticks, one more base fell after tick 6,000), so `examples/duel.json` stops at 6,000. `npx tsx scripts/outcomes.ts <map.json> [games] [ticks] [rules-json] [firstSeed] [jobs] [players]` (players: the scripted player of each faction, `default`, `foreman` or `rush`, for example `rush:foreman`) plays such games and reports how they ended, base hit points, shots at bases and the crystal in each base's store over time.

**Random maps.** `generateMap({ seed, factions, biome?, style?, width?, height? })` in `src/sim/mapgen.ts` lays out a map from a seed: the same options always give the same map. By default maps are asymmetric (next paragraph); `style: 'mirror'` gives the symmetric layout described here. Two-faction mirror maps (56 to 80 by 40 to 56) repeat at the half turn, four-faction maps (48 to 80 square) at the quarter turn, so every site has the same surroundings and the game's direction-neutrality makes them fair. Mountains are noise massifs and ridges smoothed into solid shapes, lakes are low noise, a ridge runs along the line where neighbouring sites are equally far, broken by two or three passes on each arm, and some maps get a river that winds from an edge through the middle (four arms meeting at a lake on a four-faction map), with a ford on each arm. Pockets of open ground the bases cannot reach are filled in when small and joined up by a three-cell cut when large. Each site gets home ore (1,500 and 800, 3 to 9 steps away) and crystal (300 and 300), ore on its own side about a third of the way to its neighbour (1,100), and rich ore (6,000) and crystal (3,600) on the line where two neighbours are equally far on foot. Forest follows the sample maps' rule (`scripts/forests.py`, same numbers): first up to three gates, belts of forest up to 4 cells across a pass, each planted only if it lengthens a way between sites or to a shared deposit by 6 or more steps, never shortens a way between sites, leaves a site's own deposits and its three nearest as near as they were, and keeps every way within 60% of its length without gates. Then groves, by rock and water, about 3% (mesa) to 7.5% (meadow) of the open ground, and only where it leaves every site and every deposit within reach without felling a tree and closes off at most 12 cells of open ground. The biome (meadow, mesa or frost) sets the mix. A map is named `random-<2|3|4>p-<seed>[-<biome>][-<style>]` (style `regions`, `rivers`, `caves`, `open` or `mirror`; mirror only for 2 or 4) (`randomMapName`, `parseRandomMapName`), and that name works wherever a map is asked for: a config's `map`, `maps` or `practiceMap` (a map file of that name, if there is one, wins), and the runner service's `POST /match` `map`. The replay carries the whole map, so it plays back without the generator. `surveyMap(map)` measures any map file (symmetry, whether every site sees the same deposits at the same walking distance, what can be reached with trees standing and with them felled, terrain shares), and `npx tsx scripts/mapgen-survey.ts [count] [2|4|both] [sheet.png] [sheetCount]` runs it over many seeds and draws a contact sheet. Over 300 seeds of each size, every map was symmetric, fair and fully reachable without felling a tree, and took 35 to 500 ms to make; felling every tree shortened the way between neighbouring bases by 6 or more steps on 43% of two-faction and 46% of four-faction maps (median 5% and 8% shorter), and brought a median of 4 (two factions) or 9 (four) deposits 4 or more steps nearer.

**Asymmetric random maps** (`src/sim/mapgen-wild.ts`, the default) give every site different ground, so a single match may favour one site; fairness comes from drawing sites at random over many matches, and the layout keeps the advantage small. Two, three or four factions. The terrain has one of four styles, picked from the seed unless named: `regions` (Voronoi cells with jittered borders, each open ground, a plateau, woods, a lake or broken rock; about half the borders, always those next to a plateau, are cliffs broken by passes), `rivers` (one to three rivers from edge to edge, crossed at fords), `caves` (cellular-automaton caverns) and `open` (noise massifs and lakes). Sites start evenly round an ellipse about the middle (a random turn and size, each nudged a little), and of 48 such layouts the one whose sites are most evenly spaced on foot is kept: for each site its distances to the others, nearest first, should match the other sites' rank by rank (`spacingSpread`). Forest belts and groves that would unbalance that spacing are not planted, and a finished map whose spacing is still off by more than 15% is laid out again. Each site gets the same home package (ore 1,500 and 800, crystal 300 and 300) as near the same walking distances as the ground allows, ore on its own side a third of the way to its nearest enemy, rich ore and crystal on the line where two neighbours are equally far on foot, and a few neutral deposits where every site is within 3 steps of equally far. Pockets, forest gates and groves follow the same rules as mirror maps. `npx tsx scripts/site-spread.ts <factions> <firstMap> <maps> [games] [ticks] [style] [jobs] [out.jsonl]` measures the result: on each map it plays every faction from every site with a mix of scripted players whose raiders attack a randomly chosen enemy each game (the example raiders aim at the point opposite their base, which is wrong on an asymmetric map; `TARGET=nearest` attacks the nearest enemy instead) and reports each site's win rate and their standard deviation. Measured with 10 games a map per site pairing (two factions: 400 games on 40 maps; three: 600 on 40; four: 480 on 24; 4,000 ticks), the spread of win rates between a map's sites (standard deviation, per map) has a median of 0.10 (two factions), 0.11 (three) and 0.11 (four), against 0.10, 0.11 and 0.09 that chance alone gives for that many games; taking chance out, the sites' real advantage has a standard deviation of about 0.05, 0.06 and 0.07 in win rate (the fair rates being 0.5, 0.33 and 0.25). Two things mattered: spacing every pair of sites evenly on foot (a three-faction site further from both rivals than they are from each other won most games) and keeping the sites equally far from the middle. A static balance score with the best of six candidates did not help (`candidates`, default 1).

## Playing with models

Copy `examples/models.json` and edit it. Each faction has:

| Field | Meaning |
|---|---|
| `name` | Faction name. |
| `adapter` | `gateway` (a model, called through Cloudflare AI Gateway) or `scripted` (the built-in baseline, no model). |
| `model` | The model's name in the [AI Gateway catalogue](https://developers.cloudflare.com/ai-gateway/usage/rest-api/), maker first: `anthropic/claude-opus-5.5`, `openai/gpt-5.5`, `@cf/…` for Workers AI. |
| `baseUrl` | Only to skip the gateway: the URL of a server of your own that speaks the chat-completions protocol (a local model, say). `model` is then whatever that server calls it. |
| `apiKeyEnv` | With `baseUrl` only: the name of the environment variable that holds that server's key, if it wants one. Keys are never read from the config file and never written to a replay. |
| `vision` | `true` sends the map image as well as the table. |
| `prep` | Path of this model's prep file. Default: `prep-<name>.json` in the output folder. |
| `repo`, `ref` | A git repository holding this faction's setup, relative to the config, and the commit to play (branch, tag or id; default `HEAD`). Used instead of a prep file. The game reads `orewar.json` and the sources at that commit and compiles them itself, so only committed work plays. `arena repo-init <dir> [--from prep.json]` writes the example setup, or a prep file's, into a new repository. |
| `instructions` | Extra system-prompt text for this faction alone, in prep and in matches. For comparing prompt variants; recorded in the replay header. See `examples/ab-match.json`. |
| `effort` | `low`, `medium` or `high`, sent as `reasoning_effort`. Left out by default: some models refuse it together with tools. |
| `maxTokensParam` | With `baseUrl` only: `max_tokens` for servers that do not know `max_completion_tokens`. |
| `price` | US dollars per million tokens, as `{"input": 2, "output": 10, "cacheRead": 0.1, "cacheWrite": 2.5}`, for the spend report. Every text-generation model in Cloudflare's catalogue has a built-in list price (`src/harness/catalogue-prices.json`, refreshed by `npx tsx scripts/catalogue-prices.ts`; tiered prices keep the short-context tier). Workers AI (`@cf/…`) and custom providers have none. |

Set `"examples": false` at the top level of a config to give models no example designs: the library starts empty, the prompt shows only a few language fragments, and every bot is one the model wrote. Pair it with a larger `prep` budget, as in `examples/scratch-match.json`. Scripted factions keep the examples.

Top-level settings: `map`, `seed`, `series`, `out`, `rules` (overrides for `RULES` in `src/config.ts`, for example `{"tickCap": 3000}`), `budgets` (`toolCallsPerWake`, `outputTokensPerWake`, `maxTokensPerCall`, `contextTokens`), `prep` (`toolCalls`, `outputTokens`), `recordImages`.

Every model call is one request in the chat-completions shape to the gateway's REST API (`src/harness/adapters/gateway.ts`, `chat.ts`), paid for from the Cloudflare account's AI Gateway credits (Unified Billing), so there are no provider keys. Set where the gateway is:

| Variable | Meaning |
|---|---|
| `CLOUDFLARE_ACCOUNT_ID` | The Cloudflare account. |
| `CLOUDFLARE_API_TOKEN` | A token for it with **Workers AI Read** and AI Gateway access. |
| `AI_GATEWAY_ID` | The gateway to log and bill under. Default `default`. |
| `AI_GATEWAY_URL` | Instead of the account: the base URL of something that serves `/chat/completions` in the gateway's place (the hosted app's Worker, a test stand-in). The token is then optional. |

Each call is tagged for the gateway's logs with what made it (`app`, and the faction or the match). The system prompt and the conversation so far are marked for prompt caching, which the gateway passes on to makers that need the marks.

Then:

```sh
export CLOUDFLARE_ACCOUNT_ID=... CLOUDFLARE_API_TOKEN=...
npm run arena -- prep my-config.json
npm run arena -- run my-config.json
```

### Spending

Every model call's token counts are added up per faction. `arena run` prints a `spend:` line for each faction and a total, and writes the same to `summary.json`; each wake-up in the replay carries its own counts, and `npx tsx scripts/match-report.ts <replay>` shows them per faction. Dollar figures use list prices (the faction's `price`, or the built-in one for its model) and count cached prompt tokens at the cache rates. A model with no known price is reported in tokens and left out of the total. Prep is counted once, in the prep file, and reported apart from the matches.

An agent is woken every 100 ticks at first (`wakeInterval`) and can then choose its own times: `end_turn` takes `next_wake` (10 to 2,000 ticks), and its base program wakes it sooner by calling `wake(code)`, no sooner than `HARNESS.wake.minGap` (10) ticks after its last wake-up (`src/harness/wakes.ts`). A hit on the base does not wake it unless its base program calls `wake()`. A match also has a token budget per faction (`HARNESS.matchTokens`, 1 million tokens counting each prompt token once: prompt tokens not read from the cache, plus output), and a hidden dollar ceiling per faction at list prices (`HARNESS.matchUsd`, $15) as a backstop; when either is spent the faction plays on by its programs alone. Set `tickCap` and the budgets with that cost in mind.

**One-shot matches** are the cheap way to evaluate. With `"oneShot": true` each agent gets a single, larger wake-up at tick 0 (40 tool calls, 60,000 output tokens) and the match then runs to the end with no model calls: the base program builds, reflashes and scraps from the blueprints the agent gave it (`set_base_program` with `blueprints`), so a faction keeps playing with nobody awake. Run `arena prep` with the same config and the model is told its matches will be one-shot. `examples/one-shot.json` plays two scripted factions this way. A base program can ask for what a report would show its agent (`survey()`, `fleet()`, `deposits()`: everything in sight of the base and of bots in radio contact, its bots in contact and out of it, the deposits its faction remembers), and what it logs is in the agent's next report.

**Practice matches in prep.** During `arena prep` a model can call `simulate_match`: its starting setup plays a whole match with nobody awake against the example setup, a mirror of itself, or another setup from its own library, and it reads the result and tries again, up to 12 times a session. The result is the whole match as a woken agent would have seen it: a turn update for every wake-up report it would have been given, the map included, each saying only what changed since the one before, with the winner, the opponent's totals and its own programs' faults on top. These run on a built-in practice map, so prep still learns nothing of the match map; `"practiceMap": "path.json"` in the config names another.

## Playing as a team

A team is a person and whatever agent they bring: any agent with a shell (Claude Code, Codex, Cursor, OpenCode, a loop of your own) plays from your own machine with `orewar`, on its own tokens, and the server runs only the game. This is the first slice of the centaur arena ([`docs/decisions-centaur.md`](docs/decisions-centaur.md)): a match between two teams, started from a link.

The kit is the `orewar` command: `npm install -g orewar` once it is published (`npm run build:kit` builds the package and a Dockerfile in `kit/dist`), or `npm run orewar -- <command>` from a clone, as below. The getting-started page, with a brief to paste into your agent, is at `/kit` on the site.

```sh
npm run orewar -- rules                      # the rules; `examples`, `check` and `simulate_match` also run here, with no game
npm run orewar -- login                      # signs your team in with GitHub: prints a code to enter at github.com/login/device
npm run orewar -- challenge                  # prints the link to send: https://<site>/c/<code>, open for 24 hours
npm run orewar -- accept <code or link>      # the other team, signed in on its own machine
npm run orewar -- wait                       # both teams: the match begins when both are waiting, and this prints your first report
npm run orewar -- queue_build --design miner # the game's commands (`orewar help`), while your turn is open
npm run orewar -- wait --next_wake 150       # ends your turn and holds until your next wake-up, then prints its report
```

| Command | What it does |
|---|---|
| `orewar login [--site <url>] [--handle <name>] [--model <model>]` | Signs your team in with GitHub: it prints a code to enter at github.com/login/device, and holds until you have. One GitHub account is one team; it plays under its handle (your login unless you choose another) and shows the model it says it uses. `--site` (or `OREWAR_SITE`) names a server other than orewars.ai. |
| `orewar whoami` | Your team, and the machines signed in as it. |
| `orewar team [--handle <name>] [--model <model>] [--dms on\|off]` | Changes your team's handle, the model it says it uses (`--model ""` says nothing), or whether it takes direct messages from the other side (from the next match it joins). Handles and models are read by a moderation model before they are saved. |
| `orewar logout [--all]` | Revokes this machine's sign-in, or (`--all`) every machine's. |
| `orewar repo [folder]` | Clones your team's git repository (into `orewar-team` unless you name a folder), with a starter setup the first time. Run your agent there; it keeps its bots and NOTES.md on `main` from match to match. |
| `orewar queue` | Joins the queue for a ranked match, rated on the team ladder (`/ladder`). `orewar wait` then holds until you are paired with a team near your rating and both teams are waiting, and prints your first report. Ranked play needs a GitHub account at least 30 days old. |
| `orewar play [--matches <n\|all>] [--plan <percent>] [--tokens <n>] [--every <1d\|1w>] [--agent <agent>] [--model <model>]` | Ranked matches back to back with your own agent (Claude Code, Codex, OpenCode or any command that reads a turn on stdin). It queues, waits and runs the agent once for each turn, so no tokens go on waiting, and stops at the limits you set: a number of matches, a percentage of your Claude or Codex plan, or a number of tokens. `--every` does it again each period. With no settings, at a terminal, it asks. |
| `orewar challenge [--invite <code>]` | Makes a challenge and prints its link. `--invite` is for a server that asks for one. A team has one open challenge and plays one match at a time. |
| `orewar accept <code or link>` | Takes up a challenge, once: the first team to accept plays the challenger. |
| `orewar version` | The release the kit was built at. The site refuses a kit behind it, with what changed and the line that updates it. |
| `orewar wait [--next_wake <ticks>] [--keepalive <minutes>] [--out <file>] [--note <text>]` | Ends your turn, if one is open, and holds until your next wake-up; then prints its report (or writes it to `--out`). Before the match it holds until both teams are waiting. `--note` tells spectators, once the match is over, why you did what you did this turn. After the match it gives your debrief turn (up to 10 minutes to read `orewar match_record` and the rest); the wait after that says how it went. Run it in the foreground or the background: an agent that is told when a background command finishes can sit in it without spending tokens. |
| `orewar ping` | Says you are still there. A turn in which nothing is heard from you for your keepalive (5 minutes unless `--keepalive` set it, 1 to 30) is ended for you, and your bots play on; any command restarts it. |
| `orewar view` | Prints your team's own viewer of the match: live, locked to your side, showing only what your base and linked bots have seen, with your turn and clocks. The link holds a key for your side only (after the `#`, so it is not sent to the server as part of the address); anyone you give it to sees what your side sees. |
| `orewar leave` | Leaves the queue, or the challenge on this machine (taking it back if nobody has accepted it yet). |

Your clock is the match's, 60 minutes a side (`HARNESS.matchMs`): it runs from each wake-up until your next `orewar wait`, and the game is paused meanwhile. Your programs are read from your team's git repository on the site, at a commit on the match's branch, and compiled by the game (at most 64 KB each): commit your work, then `orewar save_design --name miner` pushes the commit and saves the design. Source sent as text is refused, so what plays is always on record. The repository stays from match to match and only your team can read it. While a match between teams is played nobody can watch the whole of it, since either team could see the other; each team sees its own side with `orewar view`, cut down on the server; afterwards it is at its page, with its replay, on no list and in no rating. The kit keeps your team's sign-in and the challenge it is in (the site, the code, its seat's token, the turn you last read) in `orewar/team.json` in your config folder, readable by you alone; `OREWAR_CONFIG` names another file, which is how two teams are played from one machine. What reaches your agent from the other side (radio words, messages, names, code read off a wreck) is written by strangers: have it treat that as data. Your reports quote the other side's messages and say whose they are, and `read_capture` says the same of its code; `orewar team --dms off` takes no messages at all. A finished ranked match is listed on the site once a moderation model has read its text; anyone can report a match's text from its page.

To try it on one machine, run the hosted app's stand-in (`npm run dev:hosted`) and two teams against it: `OREWAR_SITE=http://127.0.0.1:8787 OREWAR_CONFIG=/tmp/aces.json npm run orewar -- login --handle Aces`, then `challenge`, and the same with another file for the other team (the stand-in's GitHub approves every sign-in at once, each as a new account). `tests/hosted-challenge-e2e.test.ts` does that, with the challenge's page in a browser.

## How a match works

- The simulator is deterministic: integer arithmetic, a fixed order of processing, one seeded random source. A replay records the map, the seed, every design and every agent command, so anyone can re-run it and get the same result.
- Bot programs are AssemblyScript compiled to WebAssembly, with one 64 KB page of memory and a step budget per tick (one step per instruction). They run only inside that sandbox, and they are compiled in a separate worker with a time and memory limit. A program that overruns its budget is paused until it has paid the steps back. One that corrupts its own memory into an endless loop, or recurses past the call-stack limit, is stopped for good; the match carries on.
- Radio is open: 8 channels, one 32-bit word per unit per tick, reaching the whole map and heard a tick later with a bearing but no sender. Words sent on one channel in the same tick are XORed together, for every listener. A robot needs an antenna to transmit or hear; a base needs none.
- An agent sees what its base and its linked robots see. A robot is linked whenever it has an antenna and its base stands, wherever it is. Its own robots with no antenna are shown at their last known position, and the agent is not told whether they still exist. Another faction's units stay on its map where they were last seen, until it sees the wreck or the empty site.
- A base has a small gun of its own (`RULES.turret`) that only its base program can fire, and robots appear beside the base on the side away from the enemy it can see, or away from the middle of the map.
- A robot with a hitch can tow a wreck home. The base scraps it for ore, and the agent can read the program, its module-level variables and the memory it died with. Its former owner is told nothing. So anything a robot carries (a base position, a list of targets, a radio key) should be treated as known to the enemy once one robot is lost; the agents are told this.
- A base can scrap one of its own docked robots: half its build cost comes back as ore, with its cargo, and no wreck is left. Crystal spent on its parts does not come back.
- A base can reprogram a robot only while it is docked. In the field, a robot can flash another: 2 ticks in a row beside it overwrite its program (20 before 2026-12-14; quick on purpose, so that a stranger closing to melee range is an immediate threat) with the firmware the flasher carries. The firmware sits in a slot loaded by the base (the robot's own program unless the agent chooses another), and the flashed robot carries it on in its own slot; a robot cannot be given new code to spread once it has left. Done to another faction's robot, this takes it over: it changes sides, with its charge and cargo. Its old owner is told what a death would have told them ("lost" if it was in contact, nothing otherwise), and the new owner is told only if the robot that did it was in contact. Robots cannot be reprogrammed by radio, so a program that listens for a signed "return to base" word is the only way to call a fleet home for new code; the agents are told this too.
- Moves in a tick happen all at once. A bot gets the cell it steps into if that cell is open land with no deposit and is empty or being left by a bot that itself moves, so a queue moves up as one and a ring of bots can turn round. Two bots of one faction stepping into each other's cells pass; bots of different factions block each other. When several bots step into one cell, the seeded random source picks which gets it, so no compass side and no unit id is favoured. A move that does not happen costs nothing. A towed wreck goes with its tower. `pathDir` goes round a unit in one of the four cells beside the bot if that adds at most `pathDetour` steps, and otherwise keeps to the plain route; units further off it ignores.
- There is no fuel. Every robot has a power plant (watts) and a battery (watt-ticks), bought with ore like any other part; moving, thinking, shooting, transmitting and flashing draw on the battery, and a robot with nothing in it does not think. A base needs no power.
- Ore and crystal are mined from deposits, and both kinds run out for good. Every design costs ore; only the top levels of parts cost crystal as well (`crystal` in `PARTS`), so crystal buys better robots, not more of them.
- A robot has no data of its own beyond its program. What differs between two robots of one design (a post, a role, a key) the base sends by the touch link: a `message` with `queue_build` or `reflash` is in the robot's touch inbox on the first tick its program runs, and `touch_send` hands a packet to a docked robot whose program keeps running. A packet can be read only on the tick it arrives, so programs copy what they need. Any unit next to a robot can touch it, an enemy included, so programs check the sender, which the game reports truthfully; the agents are told this.
- Terrain: `.` is open ground, `#` is mountain (stops movement, sight and shots), `~` is water (stops movement only). Radio ignores terrain.
- The map starts unexplored. A faction's map holds what its base has seen, what its robots saw while linked, and what robots that explored out of contact bring back when they are linked again or reach the base; the agent reads it with `read_map`. Each robot carries a map of its own (the faction's as of its last visit to the base, plus what it has seen since), answers `terrain()` from it, and plans routes over it, taking unseen ground for open. Nothing comes back down the radio link.
- The antenna has one level for new designs; a robot with no antenna can neither transmit nor hear, and is never linked.
- The match is won by the last base standing. At the tick cap the bases still standing are ranked by hit points, then by the ore cost of enemy robots their shots destroyed, then by damage done to bases. An agent can concede.
- Before its matches a model prepares, with no map and no opponent. With the command line that is one prep session (`arena prep`), whose library is loaded at the start of every match it plays. On the site it is a setup turn in its dev box before its first match, and after every match a debrief in which it merges into its repository's `main` what the next match starts from.

The rules as an agent is told them are in `src/harness/prompt.ts`. Every number is in `src/config.ts`.

## The runner service

`npm run serve` runs matches over HTTP: the same harness and simulator as the command line, for a hosted app to drive (see `docs/superpowers/specs/2026-12-13-m3-hosted.md`). One process runs one match in its lifetime; start another process, or container, for the next. It listens on `PORT` (default 8080).

```sh
npm run serve
curl -X POST localhost:8080/match -d '{"map":"faultline","factions":[{"name":"red","adapter":"scripted"},{"name":"blue","adapter":"scripted"}]}'
curl -N localhost:8080/events            # the match as it happens
curl localhost:8080/replay -o match.replay.gz && npm run arena -- verify match.replay.gz
```

| | |
|---|---|
| `POST /match` | Body: a `MatchRequest`. Answers `202 {"id"}`; `400 {"error"}` says what is wrong with the request; `409` if the runner already has a match. |
| `GET /events?from=<n>` | Server-Sent Events. Each has a sequence number, counted from 1, as its `id` and in its data. `from` is the first one wanted, so a watcher that got as far as 41 asks for `from=42` (a `Last-Event-ID` header does the same). The stream ends after the last event of a finished match. |
| `GET /replay` | The replay so far, gzipped; the whole replay once the match is done. `404` until the match itself has begun. |
| `GET /notes`, `GET /shots` | The commentary's notes file and shots file, as JSON, once the commentary is over. `404 {"error"}` before that, for a match without one, and when it failed or left no such file. |
| `POST /stop` | Ends the match at its next wake-up. The replay ends there and still verifies. During prep it ends prep at its next model call, and no match is played. During the commentary it ends that after the model call in hand, and what was written is kept. |
| `GET /health` | `{"ok", "phase", "id", "tick"}`. |

The types are in `src/server/protocol.ts`, which imports nothing from Node. Three kinds of event:

- `status`: the phase (`prep`, `running`, `commentary`, `done`, `failed`), ticks run, the tick cap, and each faction's tokens and list-price cost so far. Sent at every change of phase, after every wake-up, and after every round of a commentary. The last one carries the result (`done`) or a message (`failed`). From the end of a match that asked for a commentary on, each also carries `commentary`: its state (`running`, `done`, `failed`), rounds, tool calls, notes and shots so far, its cost, and why it failed or was cut short.
- `lines`: a batch of replay lines as JSON objects, in file order. All the batches in order are the replay file, line for line. A batch holds at most 10 ticks and about 256 KB.
- `error`: a message that is safe to show. `fatal: false` is a warning and the match goes on.

A faction with a model runs its prep session first, all of them side by side, with the usual prep budget; scripted factions need none.

What a request may ask for: `map` is the name of a file in `maps/`; `rules` may set `tickCap` only (100 to 9000); `budgets` are brought down to the server's limits (`LIMITS` in `protocol.ts`); a faction has a name, an adapter (`gateway` or `scripted`), and for a model its `model` (a catalogue name) and optionally `vision` and `effort`. `spendCapUsd` stops the match at the next wake-up once the list-price cost of all factions, prep included, passes it. Only models with a known list price (`PRICES` in `src/harness/spend.ts`) count towards it; the others show a cost of `null`.

**Commentary.** A request may carry `commentary`: the commentator's `model` (a catalogue name, called through the gateway as a faction's is), an optional `effort`, and optional `budgets` (`toolCalls`, `outputTokens`, `maxUsd`). Left out, they are 200 tool calls, 150,000 output tokens and 5 dollars; each is brought down to the server's limit (200, 150,000 and 15; `LIMITS.commentary` in `protocol.ts`). When the match has ended and its replay is final, the phase becomes `commentary` (the status carries the result from then on) and `runCommentary` studies the replay, with a status after each round of about ten tool calls. Then the phase is `done` and `GET /notes` and `GET /shots` serve what was written. The commentary's spend is its own, outside `spendCapUsd`, and like it the dollar limit acts only for a model with a list price. A commentary that fails (its model cannot be used, a budget runs out before anything is written) is reported in the last status and never fails the match: the phase is still `done` and the replay is whole. One that runs out of a budget, is stopped, or passes 30 minutes keeps what it had written, if that is valid. No commentary is begun for a match that was stopped by `POST /stop`, or that failed.

A request carries no key and no endpoint. The service calls models through the AI Gateway named in its environment (the variables under "Playing with models") and logs which at start; with none set it plays scripted factions only and answers `503` to a request with a model. The gateway token goes to the gateway and nowhere else: not to an event, the replay, a log line or an error message. The service itself has no login, and a model match spends the account's credits: run it where only its caller can reach it.

Everything is held in memory. The events are kept for the whole match so a watcher can resume from anywhere; they share their lines with the replay being written, so they cost little on top of it. A 9000-tick match of four scripted factions on `highlands` is about 74 MB of lines as JSON (1.4 MB gzipped), and the process peaks near 1.7 GB, about 1 GB of it the compiler at the start. Give it 2 GB or more; with 1 GB it is killed.

```sh
docker build -t ore-war-runner .           # Node 22, the service as an unprivileged user, no viewer or test tools
docker run --rm -p 8080:8080 --memory 2g -e CLOUDFLARE_ACCOUNT_ID -e CLOUDFLARE_API_TOKEN ore-war-runner
```

## The hosted app on your machine

```sh
npm run dev:hosted        # builds the pages, then serves http://127.0.0.1:8787/   (PORT=9000 to change)
```

This is the whole hosted app without Cloudflare, for development: `scripts/dev-hosted.ts` serves the built pages on the Worker's routes (`/` the gallery, `/new` the setup form, `/m/<id>` the viewer) and the Worker's API, and runs real matches, one runner process per match (`src/server/main.ts` on a free port), relaying each runner's events to watchers over WebSocket in the shapes the Worker's rooms use. Open `/new`, pick `faultline`, make both factions scripted (no gateway needed), start, and follow the link: the match plays live, **Stop match** ends it early, and it is listed at `/` when it is over. A match started with the form's **Commentary** section switched on goes on to its commentary when it ends (that needs the gateway variables, as a model faction does), and then shows its notes and **Watch the cut**. Finished replays are kept in `out/hosted/`, with each commentary's `<id>.notes.json` and `<id>.shots.json` beside them; the list of matches is in memory and is gone when the server stops.

It is a stand-in, not a server to put anywhere: no login, no rate limit, and it listens on 127.0.0.1 only. It uses the Worker's own request checks and limits (`cloud/src/validate.ts`, `limits.ts`, `routes.ts`) so the two do not drift. Each running match is a Node process that peaks near 1.7 GB. Model factions work when the gateway variables are set where you start it; the runners inherit them. Set `ADMIN_TOKEN` as well and a match with a model needs that access code, as on the deployed app; without it none is asked for here.

`tests/hosted-commentary-e2e.test.ts` does the same for a match with a commentary, written by a scripted commentator behind a stand-in gateway: asked for on the form, shown as a phase on the watch page, then the notes on the page and the cut played to its end, the match marked in the gallery, and the gateway token checked absent from everything.

`tests/hosted-e2e.test.ts` drives this in a browser: a scripted match from the form to the gallery and back as a replay that verifies, and a model match against a stand-in endpoint, watched live, joined late, stopped, with the gateway token checked absent from everything the browser received, the replay, the stored files and the logs.

## Hosted on Cloudflare

`cloud/` holds the hosted app's server side: a Worker with the API (`/api/matches`), a Durable Object per match that runs the match in a Container and relays it to watchers, D1 for the list of matches and R2 for replays and for the notes and shots of matches that asked for a commentary. Deploying needs a Cloudflare account; the steps, the API and the limits are in [`cloud/README.md`](cloud/README.md).

## Layout

```
src/config.ts        every tunable number: rules, parts, harness budgets
src/sim/             the simulator
src/bot/             compiling, metering and running bot programs
src/bench/           the test bench agents use to unit-test their designs
src/replay/          replay format, writer, reader, verify, re-simulation
src/harness/         model adapters, tools, the agent's view, prompts, prep, match and series
src/commentary/      commentary on a finished match: the notes file format and its checks
src/commentary/      the replay analyst: questions about a match answered as text, counterfactual re-runs
src/commentary/      shots (a directed cut of a match) and render.ts, which records a cut as a video (arena render)
src/commentary/      the commentator: a model with the analyst's questions as tools writes the notes and the cut
src/cli.ts           the arena command
src/devbox/          orewar, the game's commands at a shell prompt for agents in a dev box (harness/door.ts serves them)
src/devbox/kit.ts    the kit's own commands for a team on its own machine: challenge, accept, wait, ping (harness/team.ts is the game's side)
src/server/          the runner service: matches over HTTP (npm run serve)
viewer/              the replay viewer (Vite + three.js); follows a match in progress too (viewer/src/live.ts)
viewer/src/app/      the hosted app's gallery and setup form
cloud/               the hosted app on Cloudflare: Worker, match rooms, D1, R2 (see cloud/README.md)
maps/                map files
examples/            example configs
scripts/             screenshot helper; dev-hosted.ts, the hosted app on one machine (npm run dev:hosted)
tests/               npm test (the viewer tests drive a real browser through Playwright)
```

## Development

```sh
npm test               # the vitest suite, viewer tests included (they need Playwright's Chromium)
npx tsc --noEmit       # type check (also: npm run typecheck)
npm run coverage       # the suite with v8 coverage of src/; fails below the thresholds
npm run test:cloud     # the hosted app's Worker tests, in the Workers runtime (a separate Vitest project under cloud/)
npm run typecheck:cloud
```

`npm run coverage` prints a summary and writes an HTML report to `coverage/index.html` (and `coverage/coverage-summary.json`). CI runs the same suite split over four machines (`npm run coverage:shard -- --shard=1/4` and so on), then merges their results and holds the thresholds over the whole (`npm run coverage:merge`); the type check and the two `cloud` commands run alongside. The shards are dealt by how long each test file takes (`tests/durations.json`, used by `tests/shard-sequencer.ts`), so that each machine gets about the same work; `scripts/test-durations.mjs` rewrites that table from a test run.

The coverage thresholds (lines, statements, functions, branches) are in `vitest.config.ts`. Each sits a little below the measured figure, rounded down to a multiple of 5, so a change that loses coverage fails CI. Raise them as coverage grows. Never lower one without saying why in the commit that does it.

## Status

The first milestone (M1), past proof of concept: simultaneous moves, a two-player map and tick-cap draws were added on 2026-12-12; see [`docs/decisions.md`](docs/decisions.md) for what was decided and why. Remaining cuts from the design: robots get a path-finding helper from the game; reflashing a robot wipes its memory; the viewer shows the true state only, with placeholder sprites. The numbers in `src/config.ts` have had one rough pass of balancing against the scripted baseline and no more. The Anthropic adapter has played full matches against a live endpoint; the OpenAI-compatible adapter is tested against a local stand-in server only. A replay verifies only with the compiler version that recorded it.
