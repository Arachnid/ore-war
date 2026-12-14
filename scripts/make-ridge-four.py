"""Builds a 48x48 map with four-fold rotational symmetry: one set of features, turned a quarter at a time."""
import json, sys

N = 48
turn = lambda x, y: (N - 1 - y, x)

def four(x, y):
    out = []
    for _ in range(4):
        out.append((x, y)); x, y = turn(x, y)
    return out

# Walls, as inclusive (x0, x1, y0, y1) boxes. Each is repeated at every quarter turn.
WALLS = [
    (4, 9, 13, 14),     # a block south of the base
    (20, 22, 8, 18),    # one arm of the ridge; the four arms make a pinwheel round an open middle
    (26, 31, 3, 4),     # a block on the edge road to the next site
]
# Deposits, as (x, y, kind, amount), each repeated at every quarter turn.
DEPOSITS = [
    (9, 8, 'ore', 1200),     # home ore
    (12, 5, 'crystal', 500),   # home crystal
    (15, 16, 'ore', 1000),   # second ore, a walk away
    (23, 7, 'crystal', 1200),   # shared with the next site round
    (23, 23, 'ore', 2250),    # the middle: four cells, 9000 in all
]
SITE = (5, 5)

grid = [['.'] * N for _ in range(N)]
for x0, x1, y0, y1 in WALLS:
    for y in range(y0, y1 + 1):
        for x in range(x0, x1 + 1):
            for tx, ty in four(x, y):
                grid[ty][tx] = '#'
deposits = []
for x, y, kind, amount in DEPOSITS:
    for tx, ty in four(x, y):
        assert grid[ty][tx] == '.', (tx, ty)
        deposits.append({'x': tx, 'y': ty, 'kind': kind, 'amount': amount})
sites = [{'x': x, 'y': y} for x, y in four(*SITE)]
for s in sites:
    assert grid[s['y']][s['x']] == '.'

from forests import add_forests
print(f'forest cells: {add_forests(grid, four, sites, deposits, seed=13)}')

rows = [''.join(r) for r in grid]
body = ['{', '  "name": "ridge-four",', '  "biome": "mesa",', f'  "width": {N},', f'  "height": {N},', '  "rows": [']
body += [f'    "{r}"' + (',' if i < N - 1 else '') for i, r in enumerate(rows)]
body += ['  ],', '  "deposits": [']
body += ['    ' + json.dumps(d) + (',' if i < len(deposits) - 1 else '') for i, d in enumerate(deposits)]
body += ['  ],', '  "sites": ' + json.dumps(sites), '}']
open(sys.argv[1], 'w').write('\n'.join(body) + '\n')

show = [list(r) for r in rows]
for d in deposits: show[d['y']][d['x']] = 'o' if d['kind'] == 'ore' else 'f'
for i, s in enumerate(sites): show[s['y']][s['x']] = str(i)
for r in show: print(''.join(r))
