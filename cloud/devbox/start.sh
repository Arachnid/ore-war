#!/bin/sh
# Starts a dev box: the player's repository checked out in /work (the starter setup written into it the first
# time), then OpenCode's server, which the game drives one wake-up at a time.
set -eu
# Model calls are HTTPS, which the Worker intercepts: trust the certificate it answers with.
CA=/etc/cloudflare/certs/cloudflare-containers-ca.crt
if [ -f "$CA" ]; then export NODE_EXTRA_CA_CERTS="$CA"; fi
git config --global user.name "Ore War agent"
git config --global user.email "agent@ore-war.invalid"
git config --global init.defaultBranch main
# git.internal is the player's repository; the Worker adds the credentials on the way out.
if [ ! -d /work/.git ]; then git clone -q http://git.internal/repo.git /work; fi
tsx /opt/ore-war/src/devbox/init.ts /work
cp /opt/ore-war/AGENTS.md /work/AGENTS.md
grep -qx AGENTS.md /work/.git/info/exclude 2>/dev/null || echo AGENTS.md >> /work/.git/info/exclude
cd /work
exec opencode serve --hostname 0.0.0.0 --port 4096
