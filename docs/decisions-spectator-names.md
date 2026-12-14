# Spectator names for bots (2026-12-14)

Site review 2 found five-digit bot ids (64857), ticks and catalogue ids in text spectators read. Nick asked for
phonetic names with a role ("Miner Alpha", "Fighter Charlie", or "Gemini's third miner" in prose), and that the
commentator and writers' room can still find bots and moments to build the video.

- A bot's name is its role and a call sign: `src/replay/bot-names.ts`. Role by parts: cargo makes a Miner (armed or
  not), else a weapon a Fighter, else a hitch a Tug, else a Scout. Call signs run Alpha to Zulu per faction in the order
  its bots first appear (by id within a tick), then "Alpha 2" and so on. Letters are per faction, not per role, so
  "Charlie" alone is unique within a side; "the third miner" counts per role.
- A name depends only on the record up to the bot's first tick, so the live viewer, the finished replay and the
  commentator agree and a name never changes. A bot taken over keeps its name and its maker.
- Ids stay wherever a machine reads them: tool answers, notes' units, shots' follow/select/callouts, evidence. Only
  text people read uses names. The inspector shows both.
- Match time is ticks at the viewer's normal speed, 10 a second: tick 650 is 1:05.
- The commentator's prompt and the writers' room get the id-to-name table (`botTable`, src/commentary/spectator.ts)
  and one rule: what people read or hear uses names and match time. The tools turn down tick numbers and unit ids
  ("tick 691", "unit 5", "#64857", or a bare number that is a unit id) in narration, callouts, quote sources, the
  title, summary and tagline, and the writers' room sends such lines back like any other fault. Evidence, notes'
  units and shots' ticks keep ids and ticks, so finding bots and moments works as before.
