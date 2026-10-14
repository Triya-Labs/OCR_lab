// Per-stage timing of the TypeScript pipeline in Node (onnxruntime-web WASM,
// one thread), mode=ocr over the fixture pages:
//   pnpm bench [--runs 3] [--out lab/bench/s4-node-wasm1.json]
// Each document runs once to warm up, then --runs times; a page's stage time is
// the median over the runs. Stages roll up into indra-ocr's own timing keys
// (render, orient = upright, det, rec, order) for comparison with
// lab/bench/python_ref.py (native onnxruntime, same machine).

import { cpus } from 'node:os';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { REPO } from '@ocr-lab/golden';
import { fixturesFor, loadOcr, ocrFixture } from './harness';

const { values } = parseArgs({
  options: {
    runs: { type: 'string', default: '3' },
    out: { type: 'string', default: resolve(REPO, 'lab/bench/s4-node-wasm1.json') },
    only: { type: 'string' },
  },
});
const runs = Number(values.runs);
const only = values.only?.split(',');

/** indra-ocr's timing keys, from the TS stages (assemble includes the order_* stages). */
export const ROLLUP: Record<string, string[]> = {
  render_ms: ['render'],
  orient_ms: ['orient_pre', 'orient_run', 'rot90', 'skew_estimate', 'skew_rotate'],
  det_ms: ['det_pre', 'det_run', 'det_post'],
  rec_ms: ['rec_crop', 'rec_script', 'rec_run', 'rec_post'],
  order_ms: ['assemble'],
};

const median = (v: number[]) => {
  const a = v.slice().sort((x, y) => x - y);
  const m = a.length >> 1;
  return a.length % 2 ? a[m]! : (a[m - 1]! + a[m]!) / 2;
};

const ocr = await loadOcr('core');
const pages: { page: string; stages: Record<string, number> }[] = [];
for (const fx of fixturesFor('ocr')) {
  if (only && !only.includes(fx)) continue;
  await ocrFixture(fx, 'ocr', ocr); // warm-up
  const per: Record<string, number>[][] = [];
  for (let r = 0; r < runs; r++) per.push((await ocrFixture(fx, 'ocr', ocr)).stages);
  per[0]!.forEach((_, i) => {
    const keys = new Set(per.flatMap((run) => Object.keys(run[i]!)));
    const stages: Record<string, number> = {};
    for (const k of keys) stages[k] = median(per.map((run) => run[i]![k] ?? 0));
    pages.push({ page: `${fx}/p${i}`, stages });
  });
  process.stdout.write('.');
}
console.log();

const stageNames = [...new Set(pages.flatMap((p) => Object.keys(p.stages)))];
const total = (p: { stages: Record<string, number> }, ks: string[]) =>
  ks.reduce((s, k) => s + (p.stages[k] ?? 0), 0);
const rollup = (p: { stages: Record<string, number> }) =>
  Object.fromEntries(Object.entries(ROLLUP).map(([k, ks]) => [k, total(p, ks)]));

const sum: Record<string, number> = {};
for (const p of pages) for (const k of stageNames) sum[k] = (sum[k] ?? 0) + (p.stages[k] ?? 0);
const result = {
  generator: 'packages/indra-ts/parity/bench.ts',
  date: new Date().toISOString(),
  machine: { cpu: cpus()[0]?.model, cores: cpus().length, node: process.version },
  runtime: { onnxruntime_web: '1.30.0', threads: 1, simd: true },
  runs,
  pages: pages.map((p) => ({ page: p.page, ...rollup(p), stages: p.stages })),
  totals: {
    pages: pages.length,
    ...Object.fromEntries(Object.entries(sum).map(([k, v]) => [k, v])),
  },
};
writeFileSync(values.out!, JSON.stringify(result, null, 1) + '\n');

const fmt = (v: number) => v.toFixed(0).padStart(7);
console.log(
  `${'page'.padEnd(28)}${Object.keys(ROLLUP)
    .map((k) => k.padStart(10))
    .join('')}     total`,
);
for (const p of pages) {
  const r = rollup(p);
  const t = Object.values(r).reduce((a, b) => a + b, 0);
  console.log(
    `${p.page.padEnd(28)}${Object.values(r)
      .map((v) => fmt(v).padStart(10))
      .join('')}${fmt(t).padStart(10)}`,
  );
}
console.log('\nper stage, ms over all pages (median of runs):');
for (const k of stageNames.sort((a, b) => sum[b]! - sum[a]!))
  console.log(`  ${k.padEnd(14)}${fmt(sum[k]!)}`);
console.log(`\nwrote ${values.out}`);
