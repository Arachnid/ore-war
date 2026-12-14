# Page addresses as paths (2026-12-14)

Nick asked for pages to use paths instead of query strings where that makes sense.

- What a page shows goes in the path: `/m/<id>` (a match), `/m/<id>/code/<side>/<commit>[/<path>]` (a side's code),
  `/m/<id>/commit/<side>/<commit>` (what a commit changed), `/models/<name>`, `/series/<id>`. All in `src/pages.ts`,
  shared by the pages, the Worker and the local stand-ins.
- Code pages sit under the match because a commit only means something on that match's branch; `commit` (what it
  changed) and `code` (a tree or file) follow the usual git-host words. Sides stay numbers, as in the API.
- A model's name keeps its own slashes (`/models/openai/gpt-6-luna`); each part is encoded on its own.
- Real options stay queries: the viewer's `?t=`, `?frame=`, `?shots=`/`?notes=`/`?play=`, test handles
  (`?clock=hand`, `?feed=hand`), `/matches?tests`.
- Old query addresses (`/match?id=`, `/models?name=`, `/series?id=`, `/code?match=&side=&commit=&path=&diff=1`)
  answer 301 to the new path, any other query kept, so links already shared keep working (`movedTo` in
  `cloud/src/routes.ts`).
- Pages now load at any depth, so every built page links its own files from the root (`rootLinks` on all pages,
  not only 404.html), and the map index is fetched from `/maps/index.json`.
