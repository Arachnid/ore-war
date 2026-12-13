"""Forest clumps for the map generators: groves of '^' beside rock and water, the same in every symmetric copy.

`add_forests(grid, orbit, sites, deposits, seed, share)` changes `grid` (rows of one-character cells) in place.
`orbit(x, y)` lists a cell and its symmetric copies. A cell becomes forest only if it and all its copies are open
ground, it is 5 or more cells from every site and 2 or more from every deposit, and (for most of it) it lies within 2
cells of rock or water. About `share` of the open ground is turned to forest. Afterwards every site must still reach
every other site and every deposit without passing through a forest, or it fails.

Before the clumps, `add_gates` puts belts of forest across narrow passes on the ways between sites and from each site
to the deposits it shares with others, so that felling a belt opens a shorter way (to attack, or to the middle) than
going round. It never lengthens a site's way to its own deposits, and never makes a way more than `detour` longer than
it was. Every gate is checked like the clumps: all sites and deposits stay reachable without cutting a tree.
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


def _steps(grid, start):
    """Steps from `start` to every cell reachable over open ground, and each cell's parent on a shortest way."""
    H, W = len(grid), len(grid[0])
    dist, parent, todo = {start: 0}, {start: None}, deque([start])
    while todo:
        x, y = todo.popleft()
        for nx, ny in ((x + 1, y), (x - 1, y), (x, y + 1), (x, y - 1)):
            if 0 <= nx < W and 0 <= ny < H and (nx, ny) not in dist and grid[ny][nx] == '.':
                dist[(nx, ny)] = dist[(x, y)] + 1; parent[(nx, ny)] = (x, y); todo.append((nx, ny))
    return dist, parent


def _to(dist, target):
    """Steps to a target cell: itself if open, else to its nearest open neighbour plus one (a deposit's cell is not entered)."""
    if target in dist:
        return dist[target], target
    near = [(dist[n] + 1, n) for n in ((target[0] + 1, target[1]), (target[0] - 1, target[1]), (target[0], target[1] + 1), (target[0], target[1] - 1)) if n in dist]
    return min(near) if near else (None, None)


def _routes(grid, sites, deposits, home_range):
    """The ways that matter: (kind, site index, target) for each pair of sites and each site's shared deposits."""
    starts = [(s['x'], s['y']) for s in sites]
    steps = [_steps(grid, st)[0] for st in starts]
    routes = []
    for i in range(len(sites)):
        for j in range(i + 1, len(sites)):
            routes.append(('site', i, starts[j]))
        for d in deposits:
            t = (d['x'], d['y'])
            n = _to(steps[i], t)[0]
            mine = n is not None and n <= home_range and n == min(_to(st, t)[0] or 10**9 for st in steps)
            routes.append(('home' if mine else 'shared', i, t))
    return routes


def _lengths(grid, sites, routes):
    steps = [_steps(grid, (s['x'], s['y']))[0] for s in sites]
    return [_to(steps[i], t)[0] for _, i, t in routes]


def add_gates(grid, orbit, sites, deposits, gates=3, width=4, detour=0.6, gain=6, home_range=16, clear=6):
    """Belts of forest across passes: see the module's notes. Returns the cells planted."""
    H, W = len(grid), len(grid[0])
    routes = _routes(grid, sites, deposits, home_range)
    before = _lengths(grid, sites, routes)
    def allowed(x, y):
        return (grid[y][x] == '.'
                and all(math.hypot(s['x'] - x, s['y'] - y) >= clear for s in sites)
                and all(max(abs(d['x'] - x), abs(d['y'] - y)) >= 2 for d in deposits))
    planted = []
    for _ in range(gates):
        now = _lengths(grid, sites, routes)
        # Passes on the present shortest ways: at each cell of a way, the line of open ground across it, up to `width` wide.
        candidates = set()
        for s_i, s in enumerate(sites):
            dist, parent = _steps(grid, (s['x'], s['y']))
            for kind, i, t in routes:
                if i != s_i or kind == 'home':
                    continue
                cell = _to(dist, t)[1]
                while cell is not None and parent.get(cell) is not None:
                    px, py = parent[cell]
                    ax, ay = (0, 1) if py == cell[1] else (1, 0)   # across the way
                    line = [cell]
                    for sign in (1, -1):
                        x, y = cell
                        while len(line) <= width:
                            x, y = x + sign * ax, y + sign * ay
                            if not (0 <= x < W and 0 <= y < H) or grid[y][x] != '.':
                                break
                            line.append((x, y))
                    if len(line) <= width:
                        candidates.add(tuple(sorted(line)))
                    cell = (px, py)
        best = None
        for line in candidates:
            cells = sorted({c for x, y in line for c in orbit(x, y)})
            if not all(allowed(x, y) for x, y in cells):
                continue
            for x, y in cells:
                grid[y][x] = '^'
            after = _lengths(grid, sites, routes)
            for x, y in cells:
                grid[y][x] = '.'
            if any(a is None for a in after):
                continue                                    # cut something off
            if any(a != b for (kind, _, _), a, b in zip(routes, after, now) if kind == 'home'):
                continue                                    # a site's own deposits stay as near as they were
            if any(a > b * (1 + detour) for a, b in zip(after, before)):
                continue                                    # going round costs too much
            score = sum(a - b for a, b in zip(after, now)) / len(cells)
            if min(a - b for (kind, _, _), a, b in zip(routes, after, now) if kind == 'site') < 0 or max(a - b for a, b in zip(after, now)) < gain:
                continue
            if best is None or score > best[0]:
                best = (score, cells)
        if best is None:
            break
        for x, y in best[1]:
            grid[y][x] = '^'
        planted += best[1]
    return planted


def add_forests(grid, orbit, sites, deposits, seed, share=0.05, gates=3):
    H, W = len(grid), len(grid[0])
    gated = add_gates(grid, orbit, sites, deposits, gates=gates) if gates else []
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
    planted = len(gated)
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
