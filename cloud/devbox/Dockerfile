# A faction's dev box: OpenCode (the standard coding-agent harness), git, and the game's `orewar` command line.
# One Container per player, kept for good, its disk saved between matches (cloud/src/devbox.ts). It has no internet:
# its model calls, its game commands, its git traffic and its saved disk each go to one host that the Worker answers
# (outbound handlers), and nothing else gets out. Its model is a chat-completions provider at ai.internal (start.sh),
# which OpenCode serves with a package it carries, so nothing is fetched when it runs.
#   docker build -f cloud/devbox/Dockerfile -t ore-war-devbox .
ARG NODE_IMAGE=node:22-slim

# The game's own scripts for the box, bundled: `orewar` (with the AssemblyScript compiler, for `orewar check`), the
# starter-setup writer and the API declarations writer. The box gets these bundles and the compiler, not the game's
# source: agents read the rules and the API docs, not the engine, the harness or the commentator's prompts.
FROM ${NODE_IMAGE} AS bundle
WORKDIR /app
COPY package.json package-lock.json tsconfig.json ./
RUN npm install --prefix /opt/esbuild --no-audit --no-fund "esbuild@$(node -p "require('./package-lock.json').packages['node_modules/esbuild'].version")" \
 && mkdir /out && cd /out \
 && npm install --no-audit --no-fund --ignore-scripts "assemblyscript@$(node -p "require('/app/package-lock.json').packages['node_modules/assemblyscript'].version")" \
 && npm cache clean --force
COPY src ./src
RUN /opt/esbuild/node_modules/.bin/esbuild src/devbox/orewar.ts src/devbox/init.ts src/devbox/types.ts --bundle --platform=node \
      --format=esm --target=node22 --outdir=/out --out-extension:.js=.mjs --external:assemblyscript \
      "--banner:js=import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" \
 && cp src/bot/asc-worker.mjs /out/

FROM ${NODE_IMAGE}
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates curl \
 && rm -rf /var/lib/apt/lists/*
# Pinned: a new OpenCode is a change to the arena, made on purpose. tsx is kept for agents' own scripts.
ARG OPENCODE_VERSION=1.19.6
ARG TSX_VERSION=4.23.15
RUN npm install -g --no-audit --no-fund "opencode-ai@${OPENCODE_VERSION}" "tsx@${TSX_VERSION}" && npm cache clean --force
COPY --from=bundle /out /opt/ore-war
COPY cloud/devbox/orewar /usr/local/bin/orewar
COPY cloud/devbox/start.sh /usr/local/bin/devbox-start
COPY --chown=node:node cloud/devbox/opencode.json /home/node/.config/opencode/opencode.json
COPY --chown=node:node cloud/devbox/AGENTS.md /opt/ore-war/AGENTS.md
RUN chmod +x /usr/local/bin/orewar /usr/local/bin/devbox-start && mkdir /work && chown node:node /work
USER node
WORKDIR /home/node
ENV OPENCODE_DISABLE_AUTOUPDATE=1 OPENCODE_DISABLE_MODELS_FETCH=1 OPENCODE_DISABLE_LSP_DOWNLOAD=1 \
    OPENCODE_DISABLE_PROJECT_CONFIG=1 OPENCODE_DISABLE_EMBEDDED_WEB_UI=1 \
    OREWAR_GAME_URL=http://game.internal
EXPOSE 4096
CMD ["devbox-start"]
