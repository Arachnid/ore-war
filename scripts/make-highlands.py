"""Lays out "highlands", a 96x96 map for four factions.

One set of features is painted and repeated at each quarter turn about the centre, so every starting site
has the same surroundings. Each faction starts on a plateau ringed by mountains with three ways out. Rivers
run in from the middle of each edge, crossed at two fords; the middle of the map is a crater with one door
per faction and the richest ore inside.

usage: python3 scripts/make-highlands.py <out.json> [preview.png]
"""
import json, math, random, sys

N = 96
MOUNTAIN, WATER, LAND = '#', '~', '.'
grid = [[LAND] * N for _ in range(N)]
keep = set()          # cells that scattered rocks and ponds must leave alone
rng = random.Random(20261212)

def turn(x, y): return N - 1 - y, x

def four(cells):
    out = set()
    for x, y in cells:
        for _ in range(4):
            if 0 <= x < N and 0 <= y < N: out.add((x, y))
            x, y = turn(x, y)
    return out

def disc(cx, cy, r):
    return {(x, y) for x in range(int(cx - r) - 1, int(cx + r) + 2) for y in range(int(cy - r) - 1, int(cy + r) + 2)
            if (x - cx) ** 2 + (y - cy) ** 2 <= r * r}

def line(points, r, wobble=0.0):
    """Cells within r of a path through the points; the width wanders a little if asked."""
    cells, phase = set(), rng.random() * 6
    for (ax, ay), (bx, by) in zip(points, points[1:]):
        steps = max(1, int(math.hypot(bx - ax, by - ay) * 2))
        for i in range(steps + 1):
            t = i / steps
            x, y = ax + (bx - ax) * t, ay + (by - ay) * t
            cells |= disc(x, y, r + wobble * math.sin(phase + (x + y) * 0.9))
    return cells

def paint(cells, what, protect=False):
    for x, y in four(cells):
        grid[y][x] = what
        if protect: keep.add((x, y))

def protect(cells): keep.update(four(cells))

SITE = (12, 12)
C = (N - 1) / 2  # the centre, between cells

# --- the home plateau: a mountain arc round the base, open at three gates
arc = [(3.5, 27), (10, 28.5), (17, 27.5), (23, 24.5), (27, 19), (28.5, 12), (27.5, 5), (27, -1)]
paint(line(arc, 1.9, 0.6), MOUNTAIN)
paint(disc(21.5, 25.8, 3.0), LAND, True)                 # main gate, towards the middle
paint(disc(28.3, 8.5, 2.8), LAND, True)                  # north gate, along the edge to the next site
paint(line([(0, 27.5), (2, 27.5)], 2.6), LAND, True)       # west gate, a gap between the arc and the map edge

# --- rivers: in from the middle of the north edge, bending, ending short of the crater
river = [(47.5, -1), (46, 7), (48.5, 15), (49.5, 22), (47, 29), (46.5, 35.5)]
paint(line(river, 1.15, 0.45), WATER)
paint(line([(43, 5.5), (52, 5.5)], 1.3), LAND, True)     # outer ford
paint(line([(43, 26), (52, 26)], 1.6), LAND, True)       # inner ford
protect(line(river, 3.0))

# --- the crater in the middle: a ring of mountain with a door facing each site
ring = [(C + 10.5 * math.cos(a / 20 * math.pi), C + 10.5 * math.sin(a / 20 * math.pi)) for a in range(41)]
paint(line(ring, 1.7, 0.4), MOUNTAIN)
d = 10.5 / math.sqrt(2)
paint(disc(C - d, C - d, 2.7), LAND, True)
protect(disc(C, C, 14))

# --- between plateau and crater: a lake on the direct road, a ridge to one side, a pond to the other
paint(line([(33, 33.5), (35.5, 35)], 2.9, 0.5), WATER)
paint(line([(37, 21), (41, 27), (40.5, 32.5)], 1.6, 0.5), MOUNTAIN)
paint(line([(21.5, 35.5), (27, 40), (32.5, 40.5)], 1.6, 0.5), MOUNTAIN)
paint(disc(24, 31.5, 1.6), WATER)

# --- an ore pocket on the bank of the river to the west: walled on three sides, open to the water,
#     so it can be reached along the bank and seen (and shot at) from the far side
paint(line([(4.5, 42), (5, 36.5), (10, 34), (15.5, 36), (16.5, 42)], 1.5, 0.4), MOUNTAIN)
protect(disc(10.5, 40, 5))

# --- a spur off the plateau wall, and two outcrops inside it for cover
paint(line([(31.5, 13.5), (36, 11.5), (40, 14)], 1.5, 0.5), MOUNTAIN)
# --- a massif on the edge road, so the outer ford is a pass between rock and river
paint(line([(35.5, -1), (37, 3.5), (39.5, 6)], 2.3, 0.6), MOUNTAIN)
paint(disc(19.5, 19.5, 1.2), MOUNTAIN)
paint(disc(7, 6, 1.3), MOUNTAIN)

DEPOSITS = [
    (16, 14, 'ore', 1500),    # home ore
    (9, 17, 'crystal', 500),    # home crystal
    (22, 7, 'ore', 800),      # second ore, inside the plateau by the north gate
    (10, 40, 'ore', 6000),    # the pocket by the west river
    (33, 20, 'ore', 1000),    # open ground outside the main gate
    (42, 23, 'crystal', 400),   # by the inner ford of the north river
    (30, 30, 'crystal', 300),   # on the lake shore, on the road to the crater
    (34, 44, 'crystal', 250),   # outside the crater wall
    (47, 47, 'ore', 4500),    # the crater floor: four cells, 18000 in all
]
protect(disc(SITE[0], SITE[1], 4))
for x, y, _k, _a in DEPOSITS: protect(disc(x, y, 2.2))

# --- scatter: small rock outcrops and ponds in the seed quarter, repeated at each turn
def scatter(count, what, rmin, rmax):
    placed = 0
    for _ in range(4000):
        if placed == count: break
        x, y = rng.uniform(2, 46), rng.uniform(2, 46)
        blob = set()
        for _i in range(3):  # three overlapping discs make an uneven lump
            blob |= disc(x + rng.uniform(-1.6, 1.6), y + rng.uniform(-1.6, 1.6), rng.uniform(rmin, rmax))
        halo = set().union(*(disc(cx, cy, 2.6) for cx, cy in blob))
        if any(c in keep or grid[c[1]][c[0]] != LAND for c in four(halo) if 0 <= c[0] < N and 0 <= c[1] < N): continue
        paint(blob, what)
        placed += 1
scatter(6, MOUNTAIN, 1.1, 1.9)
scatter(2, WATER, 1.3, 2.1)

# --- deposits and sites
deposits = []
for x, y, kind, amount in DEPOSITS:
    px, py = x, y
    for _ in range(4):
        assert grid[py][px] == LAND, f'deposit at {px},{py} is not on open ground'
        deposits.append({'x': px, 'y': py, 'kind': kind, 'amount': amount})
        px, py = turn(px, py)
sites, (px, py) = [], SITE
for _ in range(4):
    sites.append({'x': px, 'y': py}); px, py = turn(px, py)

# --- checks: every site and deposit can be reached on foot from the first site; bases have room round them
blocked = {(d['x'], d['y']) for d in deposits}
seen, todo = {SITE}, [SITE]
while todo:
    x, y = todo.pop()
    for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
        nx, ny = x + dx, y + dy
        if 0 <= nx < N and 0 <= ny < N and (nx, ny) not in seen and grid[ny][nx] == LAND and (nx, ny) not in blocked:
            seen.add((nx, ny)); todo.append((nx, ny))
for s in sites:
    assert (s['x'], s['y']) in seen, f'site {s} cannot be reached'
    assert all(grid[s['y'] + dy][s['x'] + dx] == LAND for dx in (-1, 0, 1) for dy in (-1, 0, 1)), f'site {s} is cramped'
for dep in deposits:
    assert any((dep['x'] + dx, dep['y'] + dy) in seen for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1))), f'deposit {dep} cannot be reached'
land = sum(r.count(LAND) for r in grid)
print(f'{land} open cells, {len(seen)} reachable, {sum(r.count(MOUNTAIN) for r in grid)} mountain, {sum(r.count(WATER) for r in grid)} water')
assert land - len(seen) - len(blocked) <= 40, 'too much open ground is cut off'

from forests import add_forests
print(f'forest cells: {add_forests(grid, lambda x, y: [(x, y), turn(x, y), turn(*turn(x, y)), turn(*turn(*turn(x, y)))], sites, deposits, seed=12)}')

rows = [''.join(r) for r in grid]
body = ['{', '  "name": "highlands",', '  "biome": "frost",', f'  "width": {N},', f'  "height": {N},', '  "rows": [']
body += [f'    "{r}"' + (',' if i < N - 1 else '') for i, r in enumerate(rows)]
body += ['  ],', '  "deposits": [']
body += ['    ' + json.dumps(dep) + (',' if i < len(deposits) - 1 else '') for i, dep in enumerate(deposits)]
body += ['  ],', '  "sites": ' + json.dumps(sites), '}']
open(sys.argv[1], 'w').write('\n'.join(body) + '\n')

if len(sys.argv) > 2:
    from PIL import Image
    S = 8
    img = Image.new('RGB', (N * S, N * S), (43, 48, 56))
    px = img.load()
    colour = {MOUNTAIN: (120, 130, 142), WATER: (40, 96, 143), '^': (46, 107, 58)}
    def fill(x, y, c, inset=0):
        for j in range(inset, S - inset):
            for i in range(inset, S - inset): px[x * S + i, y * S + j] = c
    for y in range(N):
        for x in range(N):
            if grid[y][x] != LAND: fill(x, y, colour[grid[y][x]])
            elif (x, y) not in seen: fill(x, y, (90, 40, 40))
    for dep in deposits: fill(dep['x'], dep['y'], (217, 138, 61) if dep['kind'] == 'ore' else (76, 195, 217), 1)
    for s in sites:
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1): fill(s['x'] + dx, s['y'] + dy, (229, 72, 77))
    img.save(sys.argv[2])
