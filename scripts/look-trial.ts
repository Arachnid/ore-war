// Can a model design its fleet's looks at the first attempt? Asks each model for a whole fleet (six bot designs
// and a base) in one tool turn, through the real Looks rules and tools, and draws what came back.
// It calls live models, so it costs money: it is never run by the tests.
// usage: npx tsx scripts/look-trial.ts --models claude-opus-5-5,claude-sonnet-5-5 --out out/look-trial
//          [--runs 1] [--adapter anthropic|openai] [--key-env ANTHROPIC_API_KEY] [--base-url URL] [--preview true]
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AnthropicAdapter } from '../src/harness/adapters/anthropic';
import { OpenAiAdapter } from '../src/harness/adapters/openai';
import { runLookTrial, type TrialFleet } from '../src/harness/look-trial';
import { PRICES, describeUsage, usd } from '../src/harness/spend';
import { sheetPng } from '../src/look/sheet';
import { FACTION_COLOURS } from '../src/palette';

const flags: Record<string, string> = {};
for (let i = 2; i < process.argv.length; i += 2) flags[process.argv[i].replace(/^--/, '')] = process.argv[i + 1] ?? '';
const models = (flags.models ?? '').split(',').filter(Boolean), runs = Number(flags.runs ?? 1), out = flags.out ?? 'out/look-trial';
const keyEnv = flags['key-env'] ?? 'ANTHROPIC_API_KEY', key = process.env[keyEnv];
if (!models.length || !key) { console.error(!key ? `no key in ${keyEnv}` : 'give --models a,b,c'); process.exit(2); }

mkdirSync(out, { recursive: true });
const fleets: TrialFleet[] = [], lines = ['| model | run | looks kept | first-attempt repairs | base | calls | spend |', '|---|---|---|---|---|---|---|'];
for (const model of models) for (let run = 1; run <= runs; run++) {
  const adapter = flags.adapter === 'openai'
    ? new OpenAiAdapter({ model, apiKey: key!, baseUrl: flags['base-url'] ?? 'https://api.openai.com/v1' })
    : new AnthropicAdapter({ model, apiKey: key!, baseUrl: flags['base-url'] || undefined });
  const f = await runLookTrial(adapter, model, { preview: flags.preview === 'true' });
  fleets.push(f);
  writeFileSync(join(out, `${model}-${run}.json`), JSON.stringify(f, null, 1));
  const repaired = f.units.filter((u) => u.warnings.length).map((u) => `${u.name} (${u.warnings.length})`);
  const spend = f.usage ? describeUsage(f.usage, usd(f.usage, PRICES[model])) : 'unknown';
  lines.push(`| ${model} | ${run} | ${f.units.filter((u) => u.given).length} of ${f.units.length} | ${repaired.join(', ') || 'none'} | ${f.base.given ? (f.base.warnings.length ? `repaired (${f.base.warnings.length})` : 'clean') : 'default'} | ${f.calls} | ${spend} |`);
  console.log(lines[lines.length - 1] + (f.skipped ? `  SKIPPED: ${f.skipped.split(key!).join('[key]')}` : ''));
}
// One band per fleet, in the order of the table; team colours in turn, as a match would give them.
writeFileSync(join(out, 'sheet.png'), sheetPng(fleets.map((f, i) => ({ livery: f.livery, team: FACTION_COLOURS[i % FACTION_COLOURS.length], units: f.units.map((u) => u.look), base: f.base.look }))));
writeFileSync(join(out, 'summary.md'), lines.join('\n') + '\n');
console.log(`sheet and summary in ${out}`);
process.exit(0); // the compile worker would otherwise keep the script alive
