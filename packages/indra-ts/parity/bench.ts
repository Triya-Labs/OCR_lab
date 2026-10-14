// Per-stage timing of the TypeScript pipeline in Node (onnxruntime-web WASM,
// one thread) over the fixture pages of a config (default ocr):
//   pnpm bench [--config auto] [--runs 3] [--out lab/bench/<name>.json]
// Each document runs once to warm up, then --runs times; a page's time is the
// median over the runs. Pages report indra-ocr's own timing keys (render, text,
// orient = upright, det, rec, order), as lab/bench/python_ref.py does for the
// Python reference (native onnxruntime, same machine), plus OrtOCR's finer stages.

import { cpus } from 'node:os';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { REPO } from '@ocr-lab/golden';
import { CONFIGS, fixturesFor, loadOcr, runFixture } from './harness';

const { values } = parseArgs({
  options: {
    config: { type: 'string', default: 'ocr' },
    runs: { type: 'string', default: '3' },
    out: { type: 'string' },
    only: { type: 'string' },
  },
});
const config = values.config!;
const cfg = CONFIGS[config];
if (!cfg) throw new Error(`unknown config ${config}`);
const out = values.out ?? resolve(REPO, `lab/bench/${config}-node-wasm1.json`);
const runs = Number(values.runs);
const only = values.only?.split(',');

/** indra-ocr's timing keys (Page.timings), as python_ref.py reports them. */
export const KEYS = ['render_ms', 'text_ms', 'orient_ms', 'det_ms', 'rec_ms', 'order_ms'];

const median = (v: number[]) => {
  const a = v.slice().sort((x, y) => x - y);
  const m = a.length >> 1;
  return a.length % 2 ? a[m]! : (a[m - 1]! + a[m]!) / 2;
};

const ocr = await loadOcr(cfg.models, cfg.furniture);
type Row = { page: string; keys: Record<string, number>; stages: Record<string, number> };
const pages: Row[] = [];
const medianOf = (rs: Record<string, number>[]) => {
  const keys = new Set(rs.flatMap((r) => Object.keys(r)));
  return Object.fromEntries([...keys].map((k) => [k, median(rs.map((r) => r[k] ?? 0))]));
};
for (const fx of fixturesFor(config)) {
  if (only && !only.includes(fx)) continue;
  await runFixture(fx, config, ocr); // warm-up
  const per: Awaited<ReturnType<typeof runFixture>>[] = [];
  for (let r = 0; r < runs; r++) per.push(await runFixture(fx, config, ocr));
  per[0]!.pages.forEach((_, i) => {
    const t = medianOf(per.map((run) => run.timings[i]!));
    pages.push({
      page: `${fx}/p${i}`,
      keys: Object.fromEntries(KEYS.map((k) => [k, t[k] ?? 0])),
      stages: medianOf(per.map((run) => run.stages[i]!)),
    });
  });
  process.stdout.write('.');
}
console.log();

const stageNames = [...new Set(pages.flatMap((p) => Object.keys(p.stages)))];
const sum: Record<string, number> = {};
for (const p of pages) {
  for (const k of [...KEYS, ...stageNames]) {
    sum[k] = (sum[k] ?? 0) + (p.keys[k] ?? p.stages[k] ?? 0);
  }
}
const result = {
  generator: 'packages/indra-ts/parity/bench.ts',
  config,
  date: new Date().toISOString(),
  machine: { cpu: cpus()[0]?.model, cores: cpus().length, node: process.version },
  runtime: { onnxruntime_web: '1.30.0', threads: 1, simd: true },
  runs,
  pages: pages.map((p) => ({ page: p.page, ...p.keys, stages: p.stages })),
  totals: { pages: pages.length, ...sum },
};
writeFileSync(out, JSON.stringify(result, null, 1) + '\n');

const fmt = (v: number) => v.toFixed(0).padStart(10);
console.log(`${'page'.padEnd(28)}${KEYS.map((k) => k.padStart(10)).join('')}     total`);
for (const p of pages) {
  const t = KEYS.reduce((a, k) => a + p.keys[k]!, 0);
  console.log(`${p.page.padEnd(28)}${KEYS.map((k) => fmt(p.keys[k]!)).join('')}${fmt(t)}`);
}
console.log('\nOrtOCR stages, ms over all pages (median of runs; assemble includes order_*):');
for (const k of stageNames.sort((a, b) => sum[b]! - sum[a]!))
  console.log(`  ${k.padEnd(14)}${fmt(sum[k]!)}`);
console.log(`\nwrote ${out}`);
