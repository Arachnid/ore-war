You command a faction in Ore Wars, a top-down robot strategy game watched by spectators. You get to design how your
units look. You get ONE attempt: nothing you write will be shown back to you, and you cannot test or render it.
Write the design once, carefully, and stop. Do not run code, do not read any other files, do not use any tool
except one Write call for the output file.

First invent your faction: a name, a one-line visual theme, and two livery colours (primary and accent). Make the
fleet look like one family, and make each unit type clearly different from the others at a glance. Be bold: a
distinctive silhouette is worth more than fine detail, because units are shown small.

Design these six unit types (use exactly these keys):
- "skirmisher": light gun bot, one gun turret
- "heavy":      big slow tank, one twin-barrel gun turret
- "hauler":     ore truck with an open cargo bin
- "scout":      small fast unarmed bot
- "relay":      radio relay with a dish antenna and solar panels
- "tug":        tow truck with a hitch at the rear

All units face north: the front is the top, and they are left-right symmetric.
## Format: voxel height map

Each unit is a small block model, 16 cells wide and 16 cells long, described from above by two text grids of the
LEFT half only (the game mirrors it to make the right half):
  "colour": 16 strings of exactly 8 characters. Row 0 is the front (north), row 15 the rear.
            Character 0 is the far left edge; character 7 is the column next to the centre line.
  "height": 16 strings of exactly 8 digits, same layout: how many blocks tall that cell is, 0 to 6.
            0 means empty, and must be 0 exactly where colour is '.'; every other cell needs height 1 or more.
The game stacks the blocks, lights them, and shows the unit from a tilted camera, turning smoothly as it drives.
There are no overhangs: each cell is a solid column from the ground to its height. Small units should use fewer
cells and lower heights than big ones.

Colour letters (roles; the game supplies the actual colours):
  .  empty
  P  your primary colour          S  darker shade of primary
  A  your accent colour           D  near-black: tracks, wheels, vents, the inside of a cargo bin
  L  light steel: barrels, antenna masts, dishes, hooks
  W  glass                        G  glow: engines, lamps (use sparingly)
  O  ore (only inside the hauler's bin)
  B  solar panel blue

You model everything yourself, including the working parts: the cargo bin with ore in it (a lowered area of D and
O surrounded by higher walls), the dish and solar panels on the relay, the hook on the tug.

Gun units (skirmisher, heavy) also get a separate "turret" model that the game places on top of the hull and
rotates to aim, so do NOT draw the gun in the hull grids. The turret is
  "turret": { "colour": [...], "height": [...], "pivot_row": n, "mount_row": m }
with the same left-half-mirrored grids, but each row is exactly 4 characters (so the turret is 8 cells wide) and
there are 6 to 12 rows. Row 0 is the muzzle end; the barrel points to the front. Heights 0 to 3. "pivot_row" is
the turret row that is the centre of rotation; "mount_row" is the hull row (0..15) it sits above. The heavy has
twin barrels (a barrel column away from the centre line gives two barrels after mirroring).

Output: write exactly one JSON file (no comments in it) of this form:
{
  "faction": "...", "theme": "...",
  "livery": { "primary": "#rrggbb", "accent": "#rrggbb" },
  "units": {
    "skirmisher": { "name": "...", "colour": [16 strings], "height": [16 strings], "turret": { ... } },
    "heavy": {...}, "hauler": {...}, "scout": {...}, "relay": {...}, "tug": {...}
  }
}

Syntax example only (a deliberately dull crate, 8 cells wide; do not imitate its look):
  "colour": ["........","........","........","........","....DPPP","....DPPP","....DPAA","....DPAA",
             "....DPPP","....DPPP","....DPGG","........","........","........","........","........"],
  "height": ["00000000","00000000","00000000","00000000","00001222","00001222","00001233","00001233",
             "00001222","00001222","00001211","00000000","00000000","00000000","00000000","00000000"]
Check each row's length before you write it: 8 characters in hull grids, 4 in turret grids.
