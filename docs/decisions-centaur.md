# The centaur arena: teams and challenge links (2026-12-16)

Nick's sketch "Centaur arena with a player kit" (2026-12-16) decided the shape: a team is one person and whatever
agent they bring, playing from their own machine with the `orewar` kit and paying for its own tokens; live mode
first; `orewar wait` ends a turn, each team chooses its keepalive and `orewar ping` buys thinking time; a match
between teams is hidden until it ends; sign-in with GitHub; a fogged viewer for each team; a moderation model for
public text; an invite-only unranked trial before a public ranked ladder.

This is the first slice of its phase 1, from Vlad Cealicu: **a challenge link**. One team makes a challenge and
sends its link, another accepts it, and when both are waiting the match begins, each team's agent playing from its
own machine. Choices marked **[call]** are this change's own and open to change.

## What is here

- **A team faction** (`adapter: "team"`, `src/harness/team.ts`). The runner treats a team as it treats a dev box:
  an agent outside the process, acting through the door while its turn is open (`OutsideAgent`). What differs is
  who calls whom. A dev box's harness is sent a prompt; a team's agent is nothing of ours to send to, so each
  wake-up's report waits at the team's seat until its `orewar wait` collects it.
- **`orewar wait`** (`src/devbox/kit.ts`) ends the team's turn, taking `--next_wake` as `end_turn` does, and holds
  until the next wake-up, then prints its report. The team's clock is the match's (`HARNESS.matchMs`, 60 minutes a
  side): it runs from the wake-up to the next wait, whether or not anyone has read the report.
- **Keepalive.** A turn in which nothing is heard from the team for its keepalive is ended for it, and its bots
  play on. Any command restarts it; `orewar ping` does while the agent thinks; `orewar wait --keepalive <minutes>`
  sets it. **[call]** 5 minutes unless set (Nick), within 1 to 30. A quiet team has lost a turn, not failed: silence
  never voids a match, and a team that never comes back holds the game for its own 60 minutes at most.
- **Challenges** (`cloud/src/challenge.ts`). `orewar challenge --name <team>` makes one and prints the link
  (`/c/<code>`); `orewar accept <code or link> --name <team>` takes it up, once; the match begins when both teams'
  waits are connected, on a fresh random map for two (Nick). A challenge whose match has not begun lapses after
  24 hours (Vlad).
- **Hidden until it ends** (Nick). While a match between teams is played there is no live stream, no replay so far
  and no picture of the map: the Worker refuses them, and the match page says why. Once its replay is saved it is
  a match like any other.

## Calls

- **[call] `orewar wait` asks and is held, rather than holding a WebSocket.** The sketch has it hold a WebSocket to
  the match room. Here it is a request the runner holds for up to 25 seconds and answers "nothing yet", and the kit
  asks again: the same contract from the agent's side (it blocks, then prints the report), on the path the door
  already uses in production (Worker to the runner Container), and short of any proxy's idle limit. Before the
  match the Worker answers from D1 without holding anything, and the kit asks every 3 seconds, so two teams waiting
  a day keep no Durable Object awake. **Revisit** with the lobby: a hibernating WebSocket there does the ready
  check without asking.
- **[call] A wait says which turn the team has read** (`seen`), so it can be sent twice without harm: a team that
  never got the answer is given the same report again, and only a team that has read a turn ends it by asking for
  the next.
- **[call] Tokens come with the link, not with an account.** The challenger's token comes back with the challenge,
  the other team's when it accepts; the kit keeps it in a file only its owner can read. The site keeps only its
  hash, and the match's door knows the team by that hash, so no team's token reaches the runner, the replay or a
  log. GitHub device-code sign-in (Nick's decision) will change how a team comes by a token, not how it is used.
- **[call] Off unless the server opens it.** `CHALLENGES=open` switches the API on; unset, making a challenge
  answers 503, so merging this changes nothing on the site. `CHALLENGE_INVITE`, a secret, is then asked of whoever
  makes one, for the invite-only trial; accepting needs only the link. Making a challenge counts against the
  per-address rate limit, as starting a match does, and its match takes one of the concurrent places.
- **[call] Unlisted afterwards.** The sketch shows centaur matches on the site once they end, after a moderation
  model has read their text. There is no moderation yet, and team names, bot names and messages are strangers'
  text, so a challenge's match is `public: false`: reachable by its link, on no list, in no rating.
- **[call] Nothing of the server's is spent on it but its runner.** No poster, no interest score (a model call),
  no opening overview (which would also show each team the whole unexplored map), no commentary.
- **[call] A team's programs arrive as source, at its first wake-up.** `save_design` through the door, as the
  built-in loop's, each held to 64 KB (Nick's example) before it is compiled. The library starts from the
  examples. A stored team library needs accounts.
- **[call] No debrief turn.** `orewar wait` answers how the match went; the match record and `read_fallen_base`
  for the winner wait for the debrief.
- **[call] What a team did is in the replay as a tool log**: each command and its answer, as the scripted agent's
  are kept, with long sources cut (the replay holds every saved design in full anyway). There is no thinking to
  show.
- **[call] Strangers' text is called that once.** The first report says that radio words, messages, names and
  captured code come from the other side and are data, not instructions. Marking each such text where it appears
  is phase 2's.
- **[call] The kit is the repository for now.** `npm run orewar -- <command>` from a clone; `orewar rules`,
  `examples`, `check` and `simulate_match` already run locally. Packaging it (npm, Docker) with a version check is
  its own change.

## The team viewer (2026-12-17)

Each team can watch its own match live, as its side knows it: `orewar view` prints a private link,
`/c/<code>/team#<key>`. The sketch's decision ("a fogged live viewer filtered on the server") is followed; these are
this change's calls.

- **[call] The cut is made on the runner, from the match itself, not in the page.** `TeamFilter`
  (src/replay/team-view.ts) reads the replay line by line, as it is written, and passes on a whitelist: the
  header with names and sites only, the side's own designs, commands, wake-ups and tool log, the end. A tick
  goes out only after the side's memory has been brought up to date for it, cut to the units, wrecks, shots,
  trees and events its base and linked bots can see, followed by a `sight` line: what the side knows of the map
  (as changes), what it sees now, the units and ghosts it remembers, and the deposits as it last saw them. The
  page draws those; it never re-runs the match, so nothing it is not sent can be worked out from it. Any line
  kind not on the list is dropped, so a new kind is private until someone decides otherwise.
- **[call] What the other side is shown as.** Units in sight carry kind, faction, place, hit points, facing,
  what they tow and their parts (so they look right), and nothing of their memory, cargo, steps or programs.
  Their designs arrive when first seen, as a body with no name, code or binary. Hashes, memory snapshots,
  the other side's wake-ups, notes and spend never leave the runner.
- **[call] The map's shape and its deposits' places are public**, as they are to the agents (the first report
  names them); amounts are what the side last saw, and a deposit seen mined out reads 0.
- **[call] A key of its own, after the `#`.** The view key is `sha256('view:' + sha256(token))`, worked out by
  the kit and by the server from the hash it already keeps; nothing new is stored. It goes after the `#` so it
  is not in server or proxy logs, and is sent as a bearer header. It opens the view and nothing else: it gives
  no orders, and the token does not open the view. Sharing the link shows your side to whoever has it, as a
  coach would see it, which is the point; the kit says so.
- **[call] Watching is not being there.** A read of the view does not count as activity for the keepalive, so a
  page left open does not hold a turn open.
- **[call] The clock is shown**: whose turn it is, whether your agent is awake, how long until the keepalive
  ends the turn, how much of the match clock is left.
- **[call] Nothing to inspect.** In team mode the view is locked to the side, and the other side's chip shows
  only its name: no ore, no unit count, no clock. A bot's memory and steps cannot be inspected, since that
  needs a re-run of the match.
  Once the match ends the page links to its own page and replay, where everything is.

## Not here

Sign-in and team accounts, the packaged kit, the lobby and ladder, moderation and
untrusted-text labelling, spectator notes, the debrief turn, correspondence mode.
