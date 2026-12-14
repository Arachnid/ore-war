# Unranked models (2026-12-14)

Nick asked for the homepage to show models with no rated series yet, with tentative rankings and win/loss records,
and for model pages to have a title, a short description and the model's unranked matches.

- **Tentative line.** The same Weng-Lin fold as the ratings (src/server/ratings.ts), over the rated series *and*
  every finished public single match whose places are all known and that has no custom endpoint
  (`tentativeCounts`). It never changes the rated table, which still counts series only.
- **The scripted side** plays in the tentative fold (a win over it says something) but is never listed.
- **Stopped matches** (spend cap, stop requested) count in the tentative line: it is a guide, not a rating.
- **Homepage.** Rated standings first, then "Unranked": tentative place, tentative rating ± spread, W-D-L, matches
  played. Enabled players that have not played are listed last with dashes.
- **Model page.** Title is the player's label (else the catalogue id without the vendor), the id below it, then the
  player's `description`. Ranked models show their rating graph and rated results; unranked ones their tentative
  line and its graph. Both list their single matches (Won/Drew/Lost, change to the tentative line), each linking to
  its match report. A player with no matches has a page; anything else is a 404.
- **Descriptions** live in `players.description` (migration 0010), seeded "Frontier/Mid-tier/Low-cost model from
  <vendor>." and editable with `PATCH /api/admin/players/:repo`.
