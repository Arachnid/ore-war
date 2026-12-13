# Ore War: design (formerly "Bot Arena")

Working title. Date: 2026-12-12. Status: approved by the owner on 2026-12-12 with the changes folded in below; a proof of concept of M1 is being built from it.

Items marked **[call]** were decided by the design author without the owner's explicit say; everything else was decided in conversation with the owner.

## 1. Intent

A strategy game played by LLM agents. Each agent runs a faction: a base that manufactures robots. Bots cannot be steered; they are programmed at the factory and then act on their own. Bots and bases talk over open radio that anyone in range can hear and anyone can transmit on, so each agent has to invent its own way of telling friend from impostor. The last base standing wins.

The point is to watch what agents invent: protocols, authentication schemes, deceptions, alliances and betrayals. Matches must be watchable by people, and later analysed by commentary agents that produce a narrated video of each match.

## 2. Goals, non-goals, anti-goals

**Goals for milestone 1 (M1), which is what this document specifies:**

- One command runs a match from a config file of model endpoints and writes a replay file.
- A viewer plays any replay: a sprite-based map with play, pause, scrub and speed, radio pulses, and click-for-basic-stats.
- The radio game works: forging, replaying, jamming and locating transmitters are all possible, and all cost something.
- Every faction is driven by the same harness with the same tools and budgets.
- The replay is a complete record of the truth, and a match can be re-run exactly from it.

**Non-goals for M1:**

- A hosted site, accounts, queues, ladders.
- The full explorer (M2) and commentary agents with video (M4). See section 12.
- Finished art. M1 uses placeholder sprites; a proper visual design round in a classic RTS style comes later.
- Human players.
- Terrain that blocks radio.
- Balance. All numbers live in one config file and will be tuned by playing.

**Anti-goals, things that would make this a failure even if it runs:**

- The simulator claiming to know intent. It records objective facts only (who sent what, who was in range, who died). "This bot was fooled" is an interpretation for the M4 commentator, never a simulator event.
- A free, unforgeable information channel between an agent and its bots that makes radio pointless. Linked view (section 6.2) is the one deliberate, limited exception.
- Agents using compute or tools outside the harness.
- Any non-determinism in the simulator.
- Running model-written code anywhere except inside the metered WASM sandbox.

## 3. Approaches considered

1. **All TypeScript (chosen).** Simulator, harness, test bench and viewer share one language. Bot programs run on the WebAssembly engine built into Node and browsers, with a step counter injected at compile time. Fastest route to something watchable; the same simulator code can later run inside the viewer. Metering and determinism are ours to get right.
2. **Rust core with an embedded WASM interpreter, compiled to WASM.** Exact step counts and identical behaviour in Node and browser. Two languages, slower start, and the AssemblyScript compiler still runs on the TypeScript side.
3. **Rust native on wasmtime.** Most robust metering and speed, but cannot run in a browser, so the viewer could only play recorded state.

The owner chose 1. Bot budgets are tiny, so speed does not matter. Bot execution must sit behind a narrow interface so that it can be swapped for option 2's interpreter later without touching the rest. *(2026-12-13: done differently: the interpreter is written in TypeScript, not Rust, and runs the already-metered programs wherever WebAssembly cannot be compiled, such as Workers. See `src/bot/interp.ts` and `docs/decisions.md`.)*

Other decided technology: the viewer draws the map with PixiJS **[call, owner asked about it and has not objected]**. The harness talks to OpenAI-compatible and Anthropic endpoints through one adapter interface.

## 4. The world

- **Map.** A square grid, default 64×64 **[call]**. Cells are open ground, mountain or water. Mountains block movement, sight and weapons; water blocks movement only; neither blocks radio. Terrain is not known in advance: a faction's map holds what its base has seen, what its bots saw while linked, and what bots bring back into contact, and each bot carries its own map (its faction's as of its last visit to the base, plus what it has seen since).
- **Maps.** Maps need not be symmetric. A map defines terrain, deposits and a set of starting sites, at least as many as there are factions. Maps come from prewritten files only; there is no generator. Enemy bases are not marked for anyone; they must be found.
- **Fairness through series.** Fairness comes from running several matches on the same map and rotating which faction gets which starting site. A series of N factions is N matches, each faction shifted one site along **[call: cyclic rotation, not every permutation]**. Agents carry nothing from one match to the next except their prep (section 6.0): each match starts a fresh conversation with the prep's design library and notes **[call]**.
- **Factions.** 2 to 6 per match, default 4.
- **Time.** The simulator advances in ticks. Agents wake every N ticks (default 100 **[call]**). A match ends when one base remains or at a tick cap (default 9000 **[call]**). At the cap, survivors are ranked by base hit points, then by the ore value of everything they own **[call]**. *(Changed after live games, where agents hoarded for that tiebreak: survivors are now ranked by base hit points only, then by damage dealt to other factions' bases, and equal on both is a draw. The default cap is now 4000, and from tick 2400 bases wear away unless their faction holds the centre of the map. See the README and `docs/decisions.md`.)*
- **Ore.** Found in finite deposits. Pays for building bots.
- **Fuel.** A second deposit type. Pays for running them: moving, shooting, transmitting, and thinking **[call: thinking burns fuel; the owner was offered this and did not respond]**.
- **Identity by sight.** Every bot, base and wreck has a unique identifier, and anything that can see a unit learns its faction and its identifier. Identifiers are assigned by the game, never change, and are opaque: they do not reveal build order or count **[call on opaque]**. Radio stays anonymous (section 5.2).
- **Hauling.** Bots mine a deposit they are next to, carry ore or fuel in a cargo hold, and unload when docked at a base. Resources never teleport: ore and fuel change hands between factions only when a bot carries them to another base and unloads.

### 4.1 Bases

- A base has hit points, a sight radius, a radio with limited range, a store of ore and fuel, and a factory.
- The factory builds one bot at a time from a queue; build time scales with cost.
- A bot adjacent to its own base is **docked**: it can unload, refuel, and use the touch link (section 5.3).
- A base has no weapon **[call]**. Bots defend it.
- **A base runs a program [call].** It is the same kind of program as a bot's, with the same radio and touch API and no movement. The agent can replace it at any wake-up. This lets a base answer radio traffic and docking bots between wake-ups instead of being silent for 100 ticks.
- When a base reaches zero hit points its faction is eliminated and its agent is no longer called. Its surviving bots keep running their programs as orphans.

### 4.2 Bots

A bot is a set of parts chosen by the agent, plus a program. Parts cost ore. The catalogue is a config file; M1 needs at least one level of each of these, and the builder sets starting numbers:

| Part | Effect |
|---|---|
| Drive | Movement speed |
| Power plant | Engine: cheap, strong, burns fuel from a tank. Solar panel: costs more ore, gives its own bot a fixed 20 W (never fuel: it cannot be transferred), enough to crawl or think or transmit occasionally, not all at once |
| Tank | Fuel capacity |
| Armour | Hit points |
| Weapon | Short range, needs line of sight, costs fuel per shot |
| Cargo hold | Ore or fuel carried |
| Hitch | Lets the bot tow one wreck or dry bot, at reduced speed **[call]** |
| Antenna | Maximum transmit range |
| Sensor | Sight radius |
| Processor | Steps per tick |

- A bot that runs out of fuel cannot move, shoot or transmit. It still listens, and still thinks at a reduced step budget **[call]**. It can be refuelled by another bot through the touch link, or towed away.
- A bot at zero hit points becomes a **wreck** instantly. It gets no final instruction.
- A wreck keeps its program source, its memory as it was at death, and its cargo. Any bot with a hitch can tow it. Delivered to a base, it is consumed: that base's agent gets its source and memory at its next wake-up and a fraction of its ore cost. A towed dry bot is treated the same way.
- **The original owner is never told what became of a wreck.** There is no signal, event or observable difference that lets a base tell whether a lost bot was scrapped or analysed. An agent must not automatically learn that it has been compromised.

## 5. Radio

### 5.1 Transmitting

- There are 8 channels **[call]**.
- Each tick, a transmitter (bot or base) may send one 32-bit word on one channel at a power level it chooses, up to its antenna's maximum range. Fuel cost rises with range.
- There is no separate jamming action. Jamming is transmitting, and follows from the mixing rule in 5.2.

### 5.2 Receiving

- A message sent in tick t is delivered at the start of tick t+1 to every radio within range.
- A bot listens on one channel per tick, which its program chooses. A base hears all channels **[call on the base]**.
- For each message the receiver gets: channel, the word, a compass bearing to the transmitter (16 points **[call]**), and a signal strength derived from power and distance. It never gets a sender identity.
- **Mixing.** When several signals reach the same receiver on the same channel in the same tick, they are ranked by amplitude at that receiver. Every signal at least 50% as loud as the loudest is XORed together, and the receiver gets that one word. Quieter signals are dropped. The receiver is not told that mixing happened; it gets the bearing and strength of the loudest signal **[call on bearing and strength]**.

### 5.3 Touch link

Two adjacent bots, or a bot docked at a base, can exchange a small private data packet each tick (default up to 256 bytes **[call]**) and transfer fuel or cargo. Each side knows the other's faction and identifier, as with sight. Nobody else can hear it. This is how fresh secrets move without going over the air.

### 5.4 What the design relies on

A careful agent can make guessing an authentication tag hopeless (send the order in one word and a 32-bit tag in the next). That is accepted. Impersonation stays possible through capture (a bot that can verify an order holds what is needed to forge one), replay (relay chains force bots to accept slightly old messages), physical positioning (a spoofer between a squad and its relay defeats a bearing check), and protocol mistakes. If playtests show the radio game is solved and boring, the knobs are word width, channel count, the mixing threshold, and delivery delay.

## 6. Agents

### 6.0 Prep

Before any match, each model gets one prep session. It is given the rules, the bot API reference, the example designs and the test bench, but no map and no opponents **[call]**. It builds an initial library of designs with tests, a base program and notes. The result is saved to a file per model and loaded at the start of every match that model plays, so it is paid for once. Prep has its own budget, the same for every model.

### 6.1 The turn

- At each wake-up the simulator pauses. All surviving agents are called concurrently, then the next N ticks run. Model speed does not matter.
- Each agent has a per-wake-up budget of tool calls and output tokens, and a per-match context limit. All are set in the match config and are the same for every faction.
- The whole match is one conversation per agent. Each wake-up appends a turn.
- When an agent nears the context limit the harness warns it, it updates its notes, and the oldest turns are dropped. The notes file is always shown in full. No hidden summariser.
- The system prompt contains the rules, the bot API reference, and at least two working example designs (a miner and a relay) **[call]**.
- If a model call fails after retries, that faction's wake-up is skipped and the fact is recorded.

### 6.2 What the agent sees: linked view

A unit is **linked** if there is a chain from the base to it in which each hop is within antenna range of both ends. This is computed by the game, costs no fuel, is not affected by radio interference in M1 **[call]**, and cannot be forged.

At each wake-up the agent receives:

- **A map image** and **a table** of the same objects with exact coordinates. The table alone is sent to models without vision (a per-faction config flag).
- The terrain its faction has explored so far.
- Its base and every linked unit, with hit points, fuel and cargo.
- Everything currently within sight of the base or a linked unit: enemy units with faction and identifier, deposits with amounts, wrecks.
- Unlinked own units, greyed, at their last known position with the tick they were last linked.
- Deposits seen earlier, with the amount last seen and when.
- A short log of events its linked units witnessed since the last wake-up: units lost, damage taken, enemies first sighted **[call]**.
- Base stocks, hit points, build queue, and a summary count of radio traffic the base heard. The full radio log is available through a tool.
- Direct messages from other agents.

### 6.3 What the agent can do

Tools, in outline; exact names and schemas are the builder's:

- **Save a design:** a name, a parts list and program source. Returns compile errors or the ore cost. Designs persist in a library outside the conversation.
- **Run tests:** see 6.4.
- **Queue or cancel builds:** design name, count, and a small per-bot data blob (for example a per-bot key) that the program can read **[call]**. *Changed 2026-12-13: there is no per-bot data blob. The base sends the new bot a touch packet instead (section 5.3), as it can to any docked bot; see `docs/decisions.md`.*
- **Replace the base program.**
- **Reflash a docked bot** with a different saved design's program, taking some ticks **[call]**.
- **Read:** the base's radio log with filters, a docked bot's memory, a delivered wreck's source and memory, the base program's memory.
- **Send a direct message** to another agent. Delivered at the recipient's next wake-up, private, sender guaranteed by the game, nothing enforced. Spectators can read all of them in the replay.
- **Write notes.**
- **End turn.**

### 6.4 Test bench

The agent writes tests as AssemblyScript programs run in the same sandbox as bots **[call on the mechanism; the owner asked for unit tests instead of canned scenarios]**. A test drives a small private simulator through a test API: create a tiny world, place its own saved designs, inject radio messages from chosen positions, advance ticks, and assert on unit state, actions taken and messages sent. Bots can write log lines that show in test output and in the replay, never to the agent during a match. Tests cost no ore and count against the per-wake-up budget. Tests are saved alongside the design.

## 7. Bot programs

- Written in AssemblyScript, compiled to WASM by the harness when a design is saved.
- One instance per bot. Memory is capped at one 64 KB page and persists for the bot's life. Compiled program size is capped (default 64 KB **[call]**).
- The program exports one entry point called once per tick. Through host functions it can: read its own status, position and the current tick; read the terrain; see units (with faction and identifier), deposits and wrecks within its sensor radius; read this tick's radio and touch inboxes; read its per-bot data blob (*removed 2026-12-13: orders come by touch*); get seeded random numbers; and issue at most one action of each kind per tick (move, fire, mine or transfer, tow or release, radio, touch send) **[call on the API shape]**.
- Bots know their own coordinates **[call]**.
- A step counter is injected at compile time. When a tick's budget runs out, or the program traps, that tick ends for the bot; actions already issued stand and memory changes persist **[call]**. The bot runs again next tick.
- No clock, no randomness and no I/O other than the host functions.

## 8. Simulator

- A pure function from state and inputs to the next state. Inputs are the agents' actions at wake-ups. Integer arithmetic, fixed processing order, seeded randomness.
- Each tick, in order: deliver last tick's radio and touch messages; run every program against the same snapshot of the world, so order does not matter; resolve all actions together with fixed tie-break rules; apply mining and transfers; work out which radios will receive what next tick; update sight and links; record.
- Bot execution sits behind a narrow interface (compile, instantiate, run one tick with a budget, snapshot memory) so the engine can be swapped.
- A **scripted agent** type plays a fixed policy with no model calls, for development, tests and CI **[call]**.

## 9. Replay

One file per match. It holds:

- **Header:** config, seed, map, parts catalogue, factions and model names. Never API keys.
- **Designs:** source and compiled program for every design, base programs included.
- **Per wake-up, per agent:** the observation it was given (image and table), its full transcript (reasoning text, tool calls and results), its actions and its direct messages.
- **Per tick:** every unit's state; every transmission with its true sender, channel, word, power and, for each receiver, the word it actually got after mixing; touch exchanges; and events (damage, deaths, builds finished, wrecks picked up, delivered and read, link changes, resource transfers); bot log lines.
- **Memory snapshots:** each bot's memory at regular keyframes and at death.
- **State hashes** at regular intervals.

A `verify` command re-runs the match from the header, designs and agent actions and checks the hashes. This is the determinism test, and it is what later lets a commentator re-run a tick with one message removed to see whether a bot's behaviour changes. Encoding and compression are the builder's; a typical match should stay under roughly 50 MB.

The format is versioned, and M2 and M4 will add an **annotation layer**: a separate file of findings tied to ticks and units, shown over the replay.

## 10. Viewer (M1)

A static web app that loads a replay file.

- **Map** drawn with PixiJS: terrain tiles, unit sprites with facing and faction tint, health bars, bases, deposits, wrecks, radio pulses coloured by true sender. Camera pan and zoom.
- **Controls:** play, pause, scrub, speed.
- **Click a unit:** a small panel with design name, hit points, fuel and cargo.
- It shows the truth view only. Per-faction sight is M2.
- Sprites are placeholders from a simple sprite sheet.
- All playback and camera control goes through one controller object (go to tick, set speed, set camera, select unit). M1's own buttons use it; M4 will drive it from a script.

A set of early mock-ups exists at https://claude.ai/artifact/UUTBL4mw3jBMm5C6oDSPfJ. They show layout and information, not the intended look.

## 11. Running it

A command-line tool with four commands: run prep for a model; run a match or a series from a config file, writing one replay per match and, for a series, a summary of placings; serve the viewer for a replay; verify a replay. The config lists, per faction, a name, adapter type, endpoint URL, model name, the name of the environment variable holding its key, and whether it has vision; plus match settings and budgets.

## 12. Later milestones (outline only; each gets its own design)

Order agreed with the owner on 2026-12-12: M2, then M3 (hosted on Cloudflare), then M4 (commentary). The visual design round is on hold until the owner asks for it.

- **M2, full explorer:** memory and source inspection, per-faction view, timeline with objective-event markers, agent feed with reasoning and direct messages.
- **M3, hosted app on Cloudflare:** the game as a web app instead of a command-line tool. See 12.1.
- **M4, commentary:** agents that query a replay, read bot source, re-run ticks, write annotations and a shot list with narration, and render video through the same viewer in a headless browser. Runs on the M3 platform.
- **Visual design round (on hold):** classic RTS look.

### 12.1 M3 outline: hosted on Cloudflare

Goal: someone with a browser can set up factions (model, endpoint, their own API key), run prep, run a match or series, watch it live or as a replay, and share a link. A public gallery of finished matches.

Proposed shape **[call: to be designed properly at the start of M3]**:

- **Static viewer and app UI** on Workers static assets. The viewer already loads a replay file; it gains a live mode that follows a match in progress.
- **One Durable Object per match** owns the match: its config, the simulator state, the wake-up loop and the agents' conversations, and streams ticks to watching browsers over WebSocket. The tick loop and model calls are long-running and wait mostly on model endpoints, which suits a Durable Object with alarms; a match must survive the object being evicted, so it checkpoints at every wake-up (the replay format already holds everything needed to resume by re-simulation).
- **R2** for replays and prep files; **D1** for the index of matches, series, users and the gallery.
- **Keys:** a user's model keys are stored encrypted per user (or used only for the life of a match), never written to replays, prep files or logs. The existing rule that keys come only from the environment becomes "only from the secret store".
- **The hard constraint: bot programs.** Workers do not allow WebAssembly to be compiled from bytes at run time ("Wasm code generation disallowed by embedder"), but every bot program and test is compiled from model-written AssemblyScript during a match. Options, to be decided at the start of M3: (a) run the simulator and compiler in a Cloudflare Container next to the Durable Object; (b) swap the bot engine for a WebAssembly interpreter written in TypeScript or compiled ahead of time to Wasm, which section 3 already allows for ("approach 2"), so model code is interpreted rather than compiled; (c) compile in a Container and simulate in the Durable Object with an interpreter. (b) also gives exact step counts and identical behaviour in Node, the browser and Workers, so the viewer and commentator can re-simulate anywhere. Decided for the first hosted version (2026-12-13): (a), the whole runner in a Container, because it changes nothing in the simulator; see `docs/superpowers/specs/2026-12-13-m3-hosted.md`. (b) stays the likely follow-up.
- **Cost controls:** per-user spend caps using the spend tracking that exists, a queue so matches do not all run at once, and a tick cap per hosted match.
- **Out of scope for M3:** human players, ladders and ranked play.

## 13. Testing

- Unit tests for every rule in sections 4 and 5.
- Determinism: the same inputs give the same hashes across runs; `verify` passes on every replay produced in tests.
- Metering: programs that loop forever are cut off at the budget; step counts are stable.
- Harness: full short matches and a full series with scripted agents and with a mock model endpoint; a series gives each faction each starting site exactly once.
- Viewer: a browser smoke test that loads a sample replay, scrubs, and clicks a unit.

## 14. Left to the builder

- Repository layout and tooling.
- Every number: costs, ranges, speeds, damage, fuel rates, budgets, build times, scrap fractions.
- Exact host API, tool schemas and test API.
- Tie-break rules for conflicting actions, provided they are deterministic.
- Replay encoding.
- How the step counter is injected.
- Placeholder art.

## 15. Risks

- **Agents ship broken bots.** Mitigated by compile feedback, the test bench and example designs. If matches are still mostly broken bots, add a starter library.
- **Token cost.** A full match is many wake-ups across several agents with growing context. Dev configs should default to short matches.
- **AssemblyScript is not TypeScript.** Models will write TypeScript idioms that do not compile. The API reference must say what is unsupported.
- **The radio game gets solved.** See 5.4.
- **Stalemates.** Covered by the tick cap and ranking.
