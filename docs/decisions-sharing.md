# Sharing: link previews and embeds

Decisions made while improving how Ore Wars links look when shared (thread "Improve sharing of Ore Wars links", 2026-12-15).

- **A match never borrows another match's poster.** Before, a match with no poster of its own showed the latest
  poster, which put a different match's battle under this match's result. Now it shows the brand's share card.
  Pages that are not one match's (home, lists, models) still show the latest poster: they are about the site.
- **Previews speak spectator words.** The description is the tagline plus "Two AI models built robot armies and
  programmed them; watch a 3-minute match (with commentary)". No map ids or tick counts.
- **Live matches say so**: "Live: A v B".
- **The page's `<title>` is the preview's title**, so crawlers that read only `<title>` (and search results) see the
  result, not "Ore Wars: match". The pages still set their own title once they load.
- **Commentary videos go in the preview** as `og:video` (1280x720 MP4, ranges served), so Discord, Slack, Telegram and
  Facebook can play it inline. `og:type` is `video.other` then. The same match gets schema.org `VideoObject` data for
  search, with the small viewer as its embed address. We do not use a Twitter/X `player` card: X only plays those
  for approved domains; it gets `summary_large_image`.
- **`og:image:alt`**, **`rel=canonical`** (path without query) and **`og:locale`** on every public page.
- **HEAD** is answered for `/api/matches/<id>/poster` and `/video` (some unfurlers ask HEAD first; it was 405).
