"""Forest clumps for the map generators: groves of '^' beside rock and water, the same in every symmetric copy.

`add_forests(grid, orbit, sites, deposits, seed, share)` changes `grid` (rows of one-character cells) in place.
`orbit(x, y)` lists a cell and its symmetric copies. A cell becomes forest only if it and all its copies are open
ground, it is 5 or more cells from every site and 2 or more from every deposit, and (for most of it) it lies within 2
cells of rock or water. About `share` of the open ground is turned to forest. Afterwards every site must still reach
every other site and every deposit without passing through a forest, or it fails.
"""
import math
from collections import deque


def _hash(x, y, seed):
    h = (x * 374761393 + y * 668265263 + seed * 2246822519) & 0xFFFFFFFF
    h = ((h ^ (h >> 13)) * 1274126177) & 0xFFFFFFFF
    return (h ^ (h >> 16)) / 4294967296


def _noise(x, y, seed):
    xi, yi = math.floor(x), math.floor(y)
    s = lambda t: t * t * (3 - 2 * t)
    u, v = s(x - xi), s(y - yi)
    a, b = _hash(xi, yi, seed), _hash(xi + 1, yi, seed)
    c, d = _hash(xi, yi + 1, seed), _hash(xi + 1, yi + 1, seed)
    return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v


def _reach(grid, start):
    H, W = len(grid), len(grid[0])
    seen, todo = {start}, deque([start])
    while todo:
        x, y = todo.popleft()
        for nx, ny in ((x + 1, y), (x - 1, y), (x, y + 1), (x, y - 1)):
            if 0 <= nx < W and 0 <= ny < H and (nx, ny) not in seen and grid[ny][nx] == '.':
                seen.add((nx, ny)); todo.append((nx, ny))
    return seen


def add_forests(grid, orbit, sites, deposits, seed, share=0.05):
    H, W = len(grid), len(grid[0])
    near = lambda x, y, r, chars: any(0 <= x + dx < W and 0 <= y + dy < H and grid[y + dy][x + dx] in chars
                                      for dx in range(-r, r + 1) for dy in range(-r, r + 1))
    def allowed(x, y):
        return (grid[y][x] == '.'
                and all(math.hypot(s['x'] - x, s['y'] - y) >= 5 for s in sites)
                and all(max(abs(d['x'] - x), abs(d['y'] - y)) >= 2 for d in deposits))
    # Score each class of symmetric cells once, at its first member, so all copies agree.
    scores = {}
    for y in range(H):
        for x in range(W):
            cells = orbit(x, y)
            key = min(cells)
            if key in scores or not all(allowed(cx, cy) for cx, cy in cells):
                continue
            kx, ky = key
            n = _noise(kx / 4.5, ky / 4.5, seed) * 0.75 + _noise(kx / 1.7, ky / 1.7, seed + 1) * 0.25
            scores[key] = (n + (0.12 if near(kx, ky, 2, '#~') else 0), cells)
    open_cells = sum(row.count('.') for row in grid)
    ranked = sorted(scores.values(), key=lambda s: -s[0])
    planted = 0
    for score, cells in ranked:
        if planted >= share * open_cells:
            break
        for cx, cy in cells:
            grid[cy][cx] = '^'
        # Never cut a site off from another site or from a deposit.
        reach = _reach(grid, (sites[0]['x'], sites[0]['y']))
        ok = all((s['x'], s['y']) in reach for s in sites) and all(
            any((d['x'] + dx, d['y'] + dy) in reach for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1))) for d in deposits)
        if ok:
            planted += len(cells)
        else:
            for cx, cy in cells:
                grid[cy][cx] = '.'
    return planted
