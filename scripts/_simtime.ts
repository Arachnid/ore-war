import { ToolExecutor } from '../src/harness/tools';
import { Library } from '../src/harness/library';
async function main() {
  let s = Date.now();
  const lib = await Library.withExamples();
  console.log('lib', Date.now() - s);
  const t = new ToolExecutor(lib);
  for (const opp of ['examples', 'mirror', 'rush']) { s = Date.now(); const r = await t.call('simulate_match', { opponent: opp }); console.log(opp, Date.now() - s, 'ms', r.text.length, r.text.slice(0, 100)); }
}
main();
