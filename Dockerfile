# The runner service: one match per container. See "The runner service" in README.md.
#   docker build -t ore-war-runner .
#   docker run --rm -p 8080:8080 ore-war-runner
# Another registry's copy of the same image can be named here, e.g. public.ecr.aws/docker/library/node:22-slim
ARG NODE_IMAGE=node:22-slim

FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
# What the service needs at run time: the dependencies (the AssemblyScript compiler among them) and tsx, which
# runs the TypeScript sources as they are. tsx is a development dependency, so it goes in a directory of its
# own, at the version the lock file names. The viewer, Vite, Playwright and the test tools stay out.
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
 && npm install --prefix /opt/tsx --no-audit --no-fund "tsx@$(node -p "require('./package-lock.json').packages['node_modules/tsx'].version")" \
 && npm cache clean --force

FROM ${NODE_IMAGE}
ENV NODE_ENV=production PORT=8080
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /opt/tsx /opt/tsx
COPY package.json tsconfig.json ./
COPY src ./src
COPY maps ./maps
# The example programs every match starts with, compiled now: a match then starts without loading the compiler,
# which on half a vCPU takes longer than the match's first thousand ticks.
ENV ORE_WAR_COMPILE_CACHE=/app/.compile-cache
RUN ORE_WAR_COMPILE_CACHE_WRITE=1 node /opt/tsx/node_modules/tsx/dist/cli.mjs src/server/precompile.ts
# The image's own unprivileged user. Nothing is written to disk: replays and keys live in memory only.
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
# A match needs about 2 GB of memory: the compiler takes most of the first, a long match the rest.
CMD ["node", "/opt/tsx/node_modules/tsx/dist/cli.mjs", "src/server/main.ts"]
