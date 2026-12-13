// Rewrites tests/durations.json, the table CI's shards are dealt by (tests/shard-sequencer.ts), from a vitest JSON
// report: `npx vitest run --reporter=json --outputFile=out/tests.json`, then `node scripts/test-durations.mjs out/tests.json`.
// Only the proportions matter, so a run on any machine will do. Run it again when slow test files are added or change a lot.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const report = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const table = {};
for (const file of report.testResults) table[relative(root, file.name).split('\\').join('/')] = Math.max(1, Math.round((file.endTime - file.startTime) / 1000));
const sorted = Object.fromEntries(Object.entries(table).sort(([a], [b]) => (a < b ? -1 : 1)));
writeFileSync(join(root, 'tests/durations.json'), JSON.stringify(sorted, null, 2) + '\n');
console.log(`tests/durations.json: ${Object.keys(sorted).length} files`);
