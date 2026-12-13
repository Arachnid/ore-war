// Can a model design its fleet's looks at the first attempt? Asks each model for a whole fleet (six bot designs
// and a base) in one tool turn, through the real Looks rules and tools, and draws what came back.
// It calls live models, so it costs money: it is never run by the tests.
// usage: npx tsx scripts/look-trial.ts --models anthropic/claude-opus-5.5,anthropic/claude-sonnet-5.5 --out out/look-trial
//          [--runs 1] [--preview true]
// The models are called through the AI Gateway the environment names (CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gatewayFromEnv, makeAdapter } from '../src/harness/adapters/gateway';
import { runLookTrial, type TrialFleet } from '../src/harness/look-trial';
import { PRICES, describeUsage, usd } from '../src/harness/spend';
import { sheetPng } from '../src/look/sheet';
import { FACTION_COLOURS } from '../src/palette';

const flags: Record<string, string> = {};
for (let i = 2; i < process.argv.length; i += 2) flags[process.argv[i].replace(/^--/, '')] = process.argv[i + 1] ?? '';
const models = (flags.models ?? '').split(',').filter(Boolean), runs = Number(flags.runs ?? 1), out = flags.out ?? 'out/look-trial';
const gateway = gatewayFromEnv(process.env);
if (!models.length || !gateway) { console.error(!gateway ? 'no AI Gateway: set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN' : 'give --models a,b,c'); process.exit(2); }
const hide = (text: string) => (gateway.token ? text.split(gateway.token).join('[key]') : text);

mkdirSync(out, { recursive: true });
const fleets: TrialFleet[] = [], lines = ['| model | run | looks kept | first-attempt repairs | base | calls | spend |', '|---|---|---|---|---|---|---|'];
for (const model of models) for (let run = 1; run <= runs; run++) {
  const adapter = makeAdapter({ model, metadata: { app: 'ore-war-look-trial' } }, gateway);
  const f = await runLookTrial(adapter, model, { preview: flags.preview === 'true' });
  fleets.push(f);
  writeFileSync(join(out, `${model.replace(/[^A-Za-z0-9._-]/g, '_')}-${run}.json`), JSON.stringify(f, null, 1));
  const repaired = f.units.filter((u) => u.warnings.length).map((u) => `${u.name} (${u.warnings.length})`);
  const spend = f.usage ? describeUsage(f.usage, usd(f.usage, PRICES[model])) : 'unknown';
  lines.push(`| ${model} | ${run} | ${f.units.filter((u) => u.given).length} of ${f.units.length} | ${repaired.join(', ') || 'none'} | ${f.base.given ? (f.base.warnings.length ? `repaired (${f.base.warnings.length})` : 'clean') : 'default'} | ${f.calls} | ${spend} |`);
  console.log(lines[lines.length - 1] + (f.skipped ? `  SKIPPED: ${hide(f.skipped)}` : ''));
}
// One band per fleet, in the order of the table; team colours in turn, as a match would give them.
writeFileSync(join(out, 'sheet.png'), sheetPng(fleets.map((f, i) => ({ livery: f.livery, team: FACTION_COLOURS[i % FACTION_COLOURS.length], units: f.units.map((u) => u.look), base: f.base.look }))));
writeFileSync(join(out, 'summary.md'), lines.join('\n') + '\n');
console.log(`sheet and summary in ${out}`);
process.exit(0); // the compile worker would otherwise keep the script alive
