"""Lays out "faultline", a 64x44 map for two factions.

One set of features is painted and repeated at the half turn about the centre, so both starting sites have the
same surroundings. A fault runs corner to corner across the map, along the line where the two bases are equally
far away on foot. Its middle stretch is a mountain ridge, crossed at a chamber in the centre (the richest ore)
and at two passes, each holding a rich crystal deposit; its two ends are a rift river, crossed at one ford each. Each
faction starts in a corner pocket walled by mountains with three gates, with two small crystal deposits and ore of its
own; outside the pocket there is more ore on its own side and by the far ford.

usage: python3 scripts/make-faultline.py <out.json> [preview.png]
"""
import json, math, random, sys
from collections import deque

W, H = 64, 44
MOUNTAIN, WATER, LAND = '#', '~', '.'
grid = [[LAND] * W for _ in range(H)]
keep = set()          # cells that scattered rocks and ponds must leave alone
rng = random.Random(20261212)

def half(x, y): return W - 1 - x, H - 1 - y

def both(cells):
    out = set()
    for x, y in cells:
        for p in ((x, y), half(x, y)):
            if 0 <= p[0] < W and 0 <= p[1] < H: out.add(p)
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
    for x, y in both(cells):
        grid[y][x] = what
        if protect: keep.add((x, y))

def protect(cells): keep.update(both(cells))

SITE = (12, 15)
C = ((W - 1) / 2, (H - 1) / 2)  # the centre, between cells: (31.5, 21.5)
# The fault follows x + y = 53, the cells as far on foot from one base as from the other.

# --- the home pocket: a mountain wall from the north edge round to the west edge, with three gates
wall = [(19.5, -1), (21, 5), (22.5, 12), (22, 19), (18.5, 24), (12, 26.5), (5, 26), (-1, 25)]
paint(line(wall, 1.5, 0.4), MOUNTAIN)
paint(disc(22.3, 9.5, 2.4), LAND, True)                 # north-east gate, towards the north pass and ford
paint(disc(20.6, 21.6, 2.4), LAND, True)                # south-east gate, towards the centre
paint(disc(7.5, 26.3, 2.4), LAND, True)                 # south gate, to the south-west quarter and the far ford

# --- the fault, from the north edge to the centre (the half turn draws the rest)
paint(line([(54.5, -1.5), (45.5, 7.5)], 1.2, 0.35), WATER)       # the rift river
paint(line([(45.5, 7.5), (C[0], C[1])], 1.5, 0.35), MOUNTAIN)     # the ridge
protect(line([(54.5, -1.5), (C[0], C[1])], 2.5))
paint(line([(47.2, 3.5), (52.2, 8.5)], 1.2), LAND, True)          # the ford, across the river
paint(line([(33.5, 12.5), (38.5, 17.5)], 1.7), LAND, True)        # the pass, with crystal in it
ring = [(C[0] + 4.4 * math.cos(a / 16 * math.pi), C[1] + 4.4 * math.sin(a / 16 * math.pi)) for a in range(33)]
paint(line(ring, 1.0), MOUNTAIN)                                   # the chamber in the centre ...
paint(disc(C[0], C[1], 3.3), LAND, True)
paint(line([(C[0], C[1]), (C[0] - 7, C[1] - 2)], 1.0), LAND, True)    # ... with a door facing each base

# --- no man's land: a ridge spur screening the north pass, a lake on the road to the centre, a pond by the ford
paint(line([(30, 6), (34.5, 9.5)], 1.3, 0.4), MOUNTAIN)
paint(line([(27, 11.5), (28.5, 13.5)], 1.3, 0.3), WATER)
paint(disc(41.5, 3.0, 1.4), WATER)
paint(disc(6, 33.5, 1.5), MOUNTAIN)                                 # cover outside the south gate

DEPOSITS = [
    # x, y, kind, amount, regen, cap
    (8, 11, 'ore', 1500, None, None),     # home ore, behind the base
    (16, 7, 'ore', 800, None, None),      # second home ore, by the north-east gate
    (6, 18, 'crystal', 300, None, None),  # home crystal
    (16, 19, 'crystal', 300, None, None), # home crystal, by the south-east gate
    (5, 39, 'ore', 1200, None, None),     # outside the south gate, on this side of the rift
    (44, 2, 'ore', 1000, None, None),     # by the north ford: on this side of the river, but nearer the other base
    (34, 14, 'crystal', 3600, None, None),       # in the north pass, as far on foot from one base as the other
    (31, 21, 'ore', 6000, None, None),    # the centre chamber: two cells, 12000 in all
]
protect(disc(SITE[0], SITE[1], 3.5))
for x, y, *_ in DEPOSITS: protect(disc(x, y, 1.8))

# --- scatter: small rock outcrops and ponds on this half, repeated at the half turn
def scatter(count, what, rmin, rmax):
    placed = 0
    for _ in range(4000):
        if placed == count: break
        x, y = rng.uniform(2, W - 3), rng.uniform(2, H - 3)
        if x + y > 50: continue                                     # this side of the fault
        blob = set()
        for _i in range(2):  # overlapping discs make an uneven lump
            blob |= disc(x + rng.uniform(-1.2, 1.2), y + rng.uniform(-1.2, 1.2), rng.uniform(rmin, rmax))
        halo = set().union(*(disc(cx, cy, 2.4) for cx, cy in blob))
        if any(c in keep or grid[c[1]][c[0]] != LAND for c in both(halo)): continue
        paint(blob, what)
        placed += 1
scatter(5, MOUNTAIN, 0.8, 1.4)
scatter(2, WATER, 0.9, 1.5)

# --- deposits and sites
deposits = []
for x, y, kind, amount, regen, cap in DEPOSITS:
    for px, py in ((x, y), half(x, y)):
        assert grid[py][px] == LAND, f'deposit at {px},{py} is not on open ground'
        d = {'x': px, 'y': py, 'kind': kind, 'amount': amount}
        if regen is not None: d['regen'], d['cap'] = regen, cap
        deposits.append(d)
sites = [{'x': SITE[0], 'y': SITE[1]}, dict(zip('xy', half(*SITE)))]

# --- checks
blocked = {(d['x'], d['y']) for d in deposits}
def open_cell(x, y, shut=frozenset()):
    return 0 <= x < W and 0 <= y < H and grid[y][x] == LAND and (x, y) not in blocked and (x, y) not in shut
def bfs(start, shut=frozenset()):
    dist, prev, todo = {start: 0}, {}, deque([start])
    while todo:
        x, y = todo.popleft()
        for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            n = (x + dx, y + dy)
            if n not in dist and open_cell(*n, shut):
                dist[n] = dist[(x, y)] + 1; prev[n] = (x, y); todo.append(n)
    return dist, prev

s0, s1 = (sites[0]['x'], sites[0]['y']), (sites[1]['x'], sites[1]['y'])
seen, prev = bfs(s0)
assert s1 in seen, 'the bases cannot reach each other'
path_len = seen[s1]
for s in sites:
    assert all(grid[s['y'] + dy][s['x'] + dx] == LAND and (s['x'] + dx, s['y'] + dy) not in blocked
               for dx in (-1, 0, 1) for dy in (-1, 0, 1)), f'site {s} is cramped'
for dep in deposits:
    assert any((dep['x'] + dx, dep['y'] + dy) in seen for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1))), f'deposit {dep} cannot be reached'
# Routes: take the shortest path, close the part of it outside both home pockets, and look again.
HOME = 13                   # a home pocket, as the test counts it: open ground within this distance of the base
near = lambda c, s: (c[0] - s[0]) ** 2 + (c[1] - s[1]) ** 2 <= HOME * HOME
shut, routes = set(), []
while True:
    d, p = bfs(s0, frozenset(shut))
    if s1 not in d: break
    routes.append(d[s1])
    c = s1
    while c != s0:
        if not near(c, s0) and not near(c, s1): shut.add(c)
        c = p[c]
# Gates: the home pocket is the open ground reachable from the base without going further than HOME from it.
# Its rim is the pocket's cells more than HOME - 1 away; a gate is a run of rim cells (touching, diagonals too)
# from which the other base can be reached without coming back into the disc.
def gates(s, other):
    reach, todo = {s}, [s]
    while todo:
        x, y = todo.pop()
        for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            n = (x + dx, y + dy)
            if n not in reach and near(n, s) and open_cell(*n): reach.add(n); todo.append(n)
    rim = {c for c in reach if not near(c, (s[0], s[1])) or (c[0] - s[0]) ** 2 + (c[1] - s[1]) ** 2 > (HOME - 1) ** 2}
    outside = bfs(other, frozenset(c for c in seen if near(c, s)))[0]
    count, left = 0, set(rim)
    while left:
        run, todo = set(), [left.pop()]
        while todo:
            x, y = todo.pop(); run.add((x, y))
            for dx in (-1, 0, 1):
                for dy in (-1, 0, 1):
                    if (x + dx, y + dy) in left: left.discard((x + dx, y + dy)); todo.append((x + dx, y + dy))
        if any((x + dx, y + dy) in outside for x, y in run for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1))): count += 1
    return count
land = sum(r.count(LAND) for r in grid)
print(f'{W}x{H}: {land} open cells, {len(seen)} reachable, {sum(r.count(MOUNTAIN) for r in grid)} mountain, {sum(r.count(WATER) for r in grid)} water')
print(f'base to base: {path_len} steps; routes found by closing each in turn: {routes}; gates out of each pocket: {gates(s0, s1)}, {gates(s1, s0)}')
for dep in deposits[::2]:
    if dep['kind'] == 'crystal' or dep['amount'] >= 1000:
        n = [(dep['x'] + dx, dep['y'] + dy) for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1))]
        d0 = min(seen.get(c, 999) for c in n); d1 = min(bfs(s1)[0].get(c, 999) for c in n)
        print(f'  {dep["kind"]} at {dep["x"]},{dep["y"]}: {d0} steps from base 0, {d1} from base 1')
assert 50 <= path_len <= 60, f'base to base is {path_len} steps'
assert len(routes) >= 3 and gates(s0, s1) >= 3
assert land - len(seen) - len(blocked) <= 20, 'too much open ground is cut off'

from forests import add_forests
print(f'forest cells: {add_forests(grid, lambda x, y: [(x, y), half(x, y)], sites, deposits, seed=11)}')

rows = [''.join(r) for r in grid]
body = ['{', '  "name": "faultline",', '  "biome": "meadow",', f'  "width": {W},', f'  "height": {H},', '  "rows": [']
body += [f'    "{r}"' + (',' if i < H - 1 else '') for i, r in enumerate(rows)]
body += ['  ],', '  "deposits": [']
body += ['    ' + json.dumps(dep) + (',' if i < len(deposits) - 1 else '') for i, dep in enumerate(deposits)]
body += ['  ],', '  "sites": ' + json.dumps(sites), '}']
open(sys.argv[1], 'w').write('\n'.join(body) + '\n')

if len(sys.argv) > 2:
    from PIL import Image
    S = 10
    img = Image.new('RGB', (W * S, H * S), (43, 48, 56))
    px = img.load()
    colour = {MOUNTAIN: (120, 130, 142), WATER: (40, 96, 143), '^': (46, 107, 58)}
    def fill(x, y, c, inset=0):
        for j in range(inset, S - inset):
            for i in range(inset, S - inset): px[x * S + i, y * S + j] = c
    for y in range(H):
        for x in range(W):
            if grid[y][x] != LAND: fill(x, y, colour[grid[y][x]])
            elif (x, y) not in seen and (x, y) not in blocked: fill(x, y, (90, 40, 40))
    for dep in deposits: fill(dep['x'], dep['y'], (217, 138, 61) if dep['kind'] == 'ore' else (76, 195, 217), 1)
    for s in sites:
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1): fill(s['x'] + dx, s['y'] + dy, (229, 72, 77))
    img.save(sys.argv[2])
