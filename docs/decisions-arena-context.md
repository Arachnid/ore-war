# Arena context for commentary (2026-12-16)

The commentator and the writers' room studied each match in a vacuum, so the same tricks (GLM's boarding soldier,
keys read off wrecks, lone raiders dying at a door) were explained from scratch as the story of film after film.
Nick chose to give both of them context from earlier matches (thread "Give commentary context on the meta").

- **What they get** (src/commentary/scouting.ts, built by cloud/src/scouting.ts): the arena's latest 15 commented
  matches (tagline + first paragraph of the summary); per contestant its latest 3 commented matches (summary + the
  notes about its side), the last words of its last debrief (Nick 22:17: the agent's plans are fine to include), and
  a diff of the designs it brings against those it ended its last match with.
- **Built in code, not by a model.** No extra model call, nothing a model made up about the meta. The diff is exact:
  replays name each design's repository blob.
- **Only public, unvoided matches that ended before this one began.** Never the interest score, its tagline or story.
- **The commentator gets it all; the writers get the gist** (digest taglines, two sentences of each film, design
  changes by name, the debrief). It is a lead, never evidence: the prompt says so.
- **Notes say whether a finding is news** (`novelty`: new, new-for-side, familiar); the writers give a familiar idea
  one line and the new one the room.
- **Transport.** With design sources the context is ~80 KB, too big for the `x-commentary` header an afterword used,
  so the commentary asked for now goes at the start of the body (`x-commentary-bytes`). The header still works.
- Cost: about 6K more prompt tokens for the commentator; one A/B run cost $1.44 against $1.30.
