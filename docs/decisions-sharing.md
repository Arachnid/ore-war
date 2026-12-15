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

## Embeds and the Share button

- **oEmbed** at `/api/oembed?url=<match page>` (JSON only, CORS open), discovered from each match page's
  `<link rel="alternate" type="application/json+oembed">`. Type `video`; the player is the small viewer
  (`/m/<id>?frame=small`, muted highlights) at 16:9, 640x360 or smaller to fit `maxwidth`/`maxheight`.
  Notion, WordPress, Ghost, Discourse and iframely-based unfurlers read this.
- **The small viewer outside our own page** (an embed elsewhere, or opened on its own) says "ORE WARS · HIGHLIGHTS"
  on its chip, and a press opens the match page (a new tab when framed). Inside our match page nothing changes.
- **Share button** beside Full screen on the match page. On a touch device with a system share sheet it opens that
  (that is where people's apps are). Elsewhere a panel: the link with Copy, post to X / Bluesky / Reddit (intent
  links, no scripts or tracking from those sites), Copy embed code, and Download the video when there is one.
