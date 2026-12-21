# The player kit as an image (built by scripts/build-kit.ts, next to the package it installs). The kit keeps a team's
# sign-in and challenge in /root/.config/orewar: mount a volume there to keep them between runs, and your working
# folder at /work for your designs.
#
#   docker build -t orewar .
#   docker run --rm -it -v orewar-config:/root/.config/orewar -v "$PWD":/work orewar login
FROM node:22-slim
# git: a team's programs are played from its repository (`orewar repo`).
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /kit
COPY package.json orewar.mjs asc-worker.mjs README.md ./
RUN npm install --omit=dev --no-audit --no-fund && npm link
WORKDIR /work
ENTRYPOINT ["orewar"]
CMD ["help"]
