# Ore Wars brand kit

The designer's logo files, kept as given (Nick, 2026-12-14). The brand book itself (a 4-page PDF) is in the project's
uploads, not here; what the site takes from it:

| Role | Colour | Share | Use |
|---|---|---|---|
| Background | `#FAFAF8` | 60% | page ground |
| Text | `#1A1410` | 25% | text, rules (17.5:1 on background) |
| Logo | `#D4651D` | 10% | the logo, the on-air bar, the header rule. Light text on it, or it as text, only when large (3.5:1) |
| Accent | `#FFC107` | 5% | the marker: highlights, primary buttons. Never under light text (1.6:1) |

The symbol is an ore chunk that reads as a clenched fist. The app icon is a white fist on an orange square.
The book names no typeface, so the site keeps Archivo (headings) and IBM Plex Sans/Mono.

`node scripts/brand-assets.mjs` makes the site's files from these: `viewer/public/favicon.svg`, `apple-touch-icon.png`,
`brand/logo.svg` (colour, cropped, for light pages), `brand/logo-inverse.svg` (white, for the dark viewer) and the PNG icons.
