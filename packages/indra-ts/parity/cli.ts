// End-to-end parity run from the command line (every golden config by default, math included):
//   pnpm parity [--out .work/parity] [--configs auto,ocr] [--only scan-article,form]
// writes the candidate tree, scores it with score.ts (the port of compare.py),
// and exits non-zero when a page fails the gates. Then, for the reference scorer:
//   tools/reference/.venv/bin/python -I tools/reference/compare.py .work/parity --configs auto,ocr,text,auto-furniture,auto-nopass,auto-scripts,ocr-scripts,auto-math,ocr-math

import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { GOLDEN, REPO } from '@ocr-lab/golden';
import { CONFIGS, fixturesFor, loadOcr, runFixture, writeResult } from './harness';
import { compare, formatRows, loadTree } from './score';

const { values } = parseArgs({
  options: {
    out: { type: 'string', default: resolve(REPO, '.work/parity') },
    configs: { type: 'string', default: Object.keys(CONFIGS).join(',') },
    only: { type: 'string' },
  },
});
const configs = values.configs!.split(',');
const only = values.only?.split(',');
for (const config of configs) {
  const spec = CONFIGS[config];
  if (!spec) throw new Error(`unknown config ${config} (runs ${Object.keys(CONFIGS)})`);
  const ocr = await loadOcr(spec.models, spec.furniture);
  for (const fx of fixturesFor(config)) {
    if (only && !only.includes(fx)) continue;
    const t0 = performance.now();
    const r = await runFixture(fx, config, ocr);
    writeResult(values.out!, fx, config, r);
    console.log(
      `${fx}/${config}: ${r.pages.length} page(s), ${(performance.now() - t0).toFixed(0)} ms`,
    );
  }
}
let golden = loadTree(GOLDEN, configs);
if (only)
  golden = Object.fromEntries(
    Object.entries(golden).filter(([k]) => only.includes(k.split('/')[0]!)),
  );
const { rows, ok } = compare(golden, loadTree(values.out!, configs));
console.log('\n' + formatRows(rows));
console.log(
  `\n${ok ? 'PASS' : 'FAIL'}: ${rows.filter((r) => r.pass).length}/${rows.length} rows pass the parity gates`,
);
process.exit(ok ? 0 : 1);
