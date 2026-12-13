// How CI's shards are dealt (`vitest run --shard=N/M`). Vitest's own way orders the files by a hash of their paths and
// cuts that list into equal runs, which put four of the slowest browser tests on one machine and none on another.
// Here the files are dealt by how long each took (tests/durations.json), slowest first, each to the shard with the
// least so far: every shard gets about the same amount of work. A file the table does not know counts as a middling one.
import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { BaseSequencer, type TestSpecification } from 'vitest/node';

/** Deal `files` into `count` shards of about equal weight. The same files and weights always give the same shards. */
export function deal<T>(files: readonly T[], count: number, weight: (f: T) => number, name: (f: T) => string): T[][] {
  const shards = Array.from({ length: count }, () => ({ files: [] as T[], weight: 0 }));
  const order = [...files].sort((a, b) => weight(b) - weight(a) || (name(a) < name(b) ? -1 : 1));
  for (const f of order) {
    const least = shards.reduce((m, s) => (s.weight < m.weight ? s : m));
    least.files.push(f);
    least.weight += weight(f);
  }
  return shards.map((s) => s.files);
}

/** The weight of each file: its seconds in the table, or the table's median for a file it does not have. */
export function weights(table: Record<string, number>): (path: string) => number {
  const known = Object.values(table).sort((a, b) => a - b), middling = known.length ? known[known.length >> 1] : 1;
  return (path) => table[path] ?? middling;
}

export default class ShardSequencer extends BaseSequencer {
  override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const { root, shard } = this.ctx.config;
    const weight = weights(JSON.parse(readFileSync(join(import.meta.dirname, 'durations.json'), 'utf8')));
    const path = (s: TestSpecification) => relative(root, s.moduleId).split('\\').join('/');
    return deal(files, shard!.count, (s) => weight(path(s)), path)[shard!.index - 1];
  }
}
