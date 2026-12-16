// The dev box image (cloud/devbox/Dockerfile) and what survives from one match to the next (start.sh). A new image
// reaches every existing player's box at its next match only because the saved disk holds /home/node and /work alone:
// the tools, /tmp and the game's files always come from the image the box was started from (review #11, 2026-12-15).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (f: string) => readFileSync(join(__dirname, '../cloud/devbox', f), 'utf8');

describe('the dev box image', () => {
  it('has ripgrep (OpenCode\'s grep and glob tools) and python3, and leaves /tmp to the agent', () => {
    const docker = read('Dockerfile');
    expect(docker).toMatch(/apt-get install[^\n]*\bripgrep\b[^\n]*\bpython3\b/);
    // The global npm install runs as root and leaves root-owned folders in /tmp (/tmp/opencode among them).
    expect(docker).toMatch(/npm install -g[^]*?rm -rf \/tmp\/\*/);
    expect(docker.indexOf('rm -rf /tmp/*')).toBeLessThan(docker.indexOf('USER node'));
    expect(read('AGENTS.md')).toMatch(/python3 \(no pip\), ripgrep/);
  });

  it('saves only /home/node and /work between matches, so a new image replaces everything else', () => {
    const start = read('start.sh');
    const saves = start.split('\n').filter((l) => /\btar c/.test(l));
    expect(saves).toHaveLength(1);
    expect(saves[0]).toContain('"${HOMEDIR#/}" "${WORK#/}"');
    expect(saves[0].replace(/--exclude="[^"]*"/g, '').match(/"\$\{[A-Z]+#\/\}"/g)).toEqual(['"${HOMEDIR#/}"', '"${WORK#/}"']);
    // The game's notes for agents come from the image at every start, not from the saved disk.
    expect(start).toContain('cp "$GAME_SRC/AGENTS.md" AGENTS.md');
  });

  it('asks only a player told to think out loud (OREWAR_NARRATE=1) to summarise its thoughts, in its AGENTS.md', () => {
    expect(read('Dockerfile')).toContain('cloud/devbox/NARRATE.md /opt/ore-war/NARRATE.md');
    const narrate = read('NARRATE.md');
    expect(narrate).toMatch(/summary of your thoughts/);
    expect(narrate.split(/\s+/).length).toBeLessThan(200);
    const start = read('start.sh');
    expect(start).toContain('if [ "${OREWAR_NARRATE:-}" = 1 ] && [ -f "$GAME_SRC/NARRATE.md" ]; then cat "$GAME_SRC/NARRATE.md" >> AGENTS.md; fi');
    expect(start.indexOf('>> AGENTS.md')).toBeGreaterThan(start.indexOf('cp "$GAME_SRC/AGENTS.md" AGENTS.md'));
  });
});
