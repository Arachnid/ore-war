# Ore Wars brand kit

The designer's logo files, kept as given (Nick, 2026-12-14; `ore-wars-line-color.svg`, the one-line logo, came after the kit). The brand book itself (a 4-page PDF) is in the project's
uploads, not here; what the site takes from it:

| Role | Colour | Share | Use |
|---|---|---|---|
| Background | `#FAFAF8` | 60% | page ground |
| Text | `#1A1410` | 25% | text, rules (17.5:1 on background) |
| Logo | `#D4651D` | 10% | the logo and icons only: Nick asked to keep it out of the page chrome. As text, large only (3.5:1) |
| Accent | `#FFC107` | 5% | the marker: highlights, primary buttons. Never under light text (1.6:1) |

The symbol is an ore chunk that reads as a clenched fist. The app icon is a white fist on an orange square.
The book names no typeface, so the site keeps Archivo (headings) and IBM Plex Sans/Mono.

`node scripts/brand-assets.mjs` makes the site's files from these: `viewer/public/favicon.svg`, `apple-touch-icon.png`,
`brand/logo.svg` (the one-line logo, cropped: used wherever there is width, on light pages and the dark viewer bar) and the PNG icons.
