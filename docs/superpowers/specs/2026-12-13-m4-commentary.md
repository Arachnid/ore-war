# M4: commentary

Date: 2026-12-13. Status: being built. Parent: `2026-12-12-bot-arena-design.md`, section 12.

## 1. What it is

After a match, a **commentator** agent studies the replay and produces two files:

- **notes** (`<match>.notes.json`): findings tied to ticks, units and places, shown over the replay in the viewer.
- **shots** (`<match>.shots.json`): an ordered list of shots, each a stretch of the match with a camera, a speed and a line of narration. The viewer plays it as a directed cut of the match, and a headless browser records that cut as a video.

The commentator works from the replay alone. It has the same facts a person has in the explorer: every tick, every design's source, bot memory by re-simulation, every agent's transcript and direct messages. The simulator still records only objective facts; "this bot was fooled" is the commentator's claim, and each note says what it rests on.

## 2. Rules that carry over

- API keys come from environment variables and are never written to notes, shots, video or logs.
- Model-written code runs only in the WebAssembly sandbox. The commentator writes no code that runs; its counterfactual re-runs go through the same simulator and sandbox as the match.
- Text a model wrote (titles, notes, narration) is untrusted: the viewer puts it on the page as text, never as HTML.
- Notes and shots are separate files. A replay is never rewritten, and `arena verify` does not read them.

## 3. File formats

Both are JSON, both name the replay they belong to by the SHA-256 of the replay's uncompressed bytes (hex), and the viewer refuses a file whose `replay` does not match.

### 3.1 Notes

```ts
interface NotesFile {
  version: 1;
  replay: string;              // sha-256 hex of the uncompressed replay
  author: string;              // model name, or "hand"
  summary: string;             // the match in a paragraph, at most 2000 characters
  notes: Note[];               // sorted by tick, then id
}
interface Note {
  id: number;                  // unique in the file, from 1
  tick: number;                // where it starts
  endTick?: number;            // inclusive; left out, the note is about one tick
  kind: 'tactic' | 'protocol' | 'deception' | 'diplomacy' | 'economy' | 'combat' | 'bug' | 'turning-point' | 'other';
  title: string;               // at most 80 characters
  text: string;                // at most 1200 characters
  factions?: number[];
  units?: number[];            // unit ids
  cells?: { x: number; y: number }[];   // at most 16
  evidence?: string[];         // what it rests on, each at most 300 characters ("tick 412: unit 9 sent 0x3a1f on channel 2")
  confidence?: 'seen' | 'inferred' | 'guess';   // seen: read straight from the record
}
```

### 3.2 Shots

```ts
interface ShotsFile {
  version: 1;
  replay: string;
  author: string;
  title: string;               // at most 100 characters
  shots: Shot[];               // played in order; ticks may jump backwards (a replay of a moment)
}
interface Shot {
  from: number;                // first tick shown
  to: number;                  // last tick shown, >= from
  speed: number;               // ticks per second, 1..400; 0 holds on `from` (a still)
  holdMs?: number;             // extra time to stay on the last frame (or the still), at most 20000
  camera:                      // where to look
    | { x: number; y: number; zoom: number }                 // fixed: map cell at the centre
    | { follow: number; zoom: number }                       // keep a unit centred while it lives
    | { fit: 'map' }                                         // the whole map
    | { fit: { x: number; y: number; width: number; height: number } };
  view?: 'truth' | number;     // per-faction sight; default truth
  select?: number;             // unit whose inspector is open
  narration: string;           // at most 400 characters; shown as a caption for the length of the shot
  notes?: number[];            // ids of notes to show while the shot plays
}
```

A shot's length on screen is `(to - from + 1) / speed` seconds (or 0 for a still) plus `holdMs`, and at least long enough to read its narration: 50 ms per character, minimum 2 seconds. The whole cut is at most 15 minutes; a validator rejects longer.

Narration is captions only in M4. Spoken narration needs a text-to-speech service and a key, and is left for the owner to decide.

## 4. Features (one pull request each)

1. **Notes in the viewer.** `src/commentary/notes.ts`: types, `validateNotes` (bounds above, unknown fields dropped, a message per fault), `replayDigest(bytes)`. The viewer loads notes from `?notes=<url>` or by dropping the file, marks them on the timeline (their own row and filter), lists them in a panel, and on choosing one jumps to its tick and highlights its units and cells. Works in a browser test.
2. **Replay analyst.** `src/commentary/analyst.ts`: a class over a replay and `Resim` that answers the commentator's questions as short text, with no model involved: match summary (factions, result, length, counts by event type, per-faction economy curve in a few rows); events in a tick range filtered by type, faction, unit; a unit's life (built when, design, where it went, what it carried, how it ended); the state around a cell at a tick as a small text map; a unit's inspection (program variables, memory bytes, source line) at a tick; a design's source by page; radio heard in a range by channel, sender or word; touch exchanges; an agent's wake-ups (what it saw, said, called) and direct messages; and a **counterfactual**: re-run from tick T for N ticks (N at most 300) with chosen transmissions or touch packets removed, and report which units' positions, memory or events differ from the record. Every answer is bounded in size and pages when long.
3. **Shots in the viewer.** `src/commentary/shots.ts`: types, `validateShots`, timing (`shotMs`, total). The viewer gains a director: `?shots=<url>` (with optional `&notes=`) plays the cut through the existing `Controller` (go to tick, speed, camera, view, select), shows the title card, the narration caption and the named notes, and offers play, pause, restart and a shot scrubber. With `&record=1` it hides every control, starts by itself, and sets `window.__cut = { done, shot, ms }` so a recorder knows when it ends. Works in a browser test.
4. **Commentator agent.** `src/commentary/commentator.ts` and `arena commentate <replay> --config <file> [--out dir]`: an agent loop on the existing adapters with the analyst's questions as tools, plus `add_note`, `edit_note`, `remove_note`, `add_shot`, `list_shots`, `remove_shot`, `set_summary`, `finish`. Budgets for tool calls, output tokens and spend, with the spend written beside the outputs. The prompt asks for a cold open, the turning points, and anything agents invented (protocols, authentication, deceptions, deals), each claim checked against the record or a counterfactual before it is stated as seen. Tested with a scripted model; no live model in CI.
5. **Video.** `arena render <replay> --shots <file> [--notes <file>] --out <file.webm>`: serves the built viewer, opens the director with `record=1` in headless Chromium, records the page, and stops when the cut ends. Also writes the narration as WebVTT beside the video. Tested on a three-shot cut of a short scripted match: the file exists, is a video, and is as long as the cut within a second.
6. **Hosted.** After a hosted match ends, the runner can run the commentator when the match was created with a `commentary` object (the commentator's model, key and budgets; see the M3 spec's API section), stores notes and shots in R2 beside the replay, and the match page offers "watch the cut" and shows notes. Rendering video on the platform is not in M4: a container that records a browser is a second, heavier image, and the cut already plays in the page.

1, 2 and 3 are independent. 4 needs 2 and the types of 1 and 3. 5 needs 3. 6 needs 1, 3 and 4.

## 5. Testing

As everywhere: unit tests beside each module, browser tests for what the page does, coverage thresholds unchanged. A live commentary on the 2026-12-13 live duel is run once at the end, by hand, within what is left of the evaluation budget, and its notes, shots and video are kept as the sample.
