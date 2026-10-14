// Browser benchmark (stage S6): the 30-page document through the page-worker
// pool under several pool shapes (?workers=N&threads=M), in this Chromium.
// Not part of the test suite: BENCH=1 pnpm exec playwright test e2e/bench.spec.ts
// writes lab/bench/s6-browser.json (lab/bench/README.md reads it). BENCH_SHAPES='[[4,1],[2,2]]'
// picks the shapes.
import { expect, test } from '@playwright/test';
import { cpus } from 'node:os';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildLongDoc, LONG_PAGES } from './long-doc';
import { controlledBySW, CORE, installPacks, openPdf, ROOT } from './helpers';

test.skip(!process.env.BENCH, 'set BENCH=1 to run the browser benchmark');

const SHAPES: [number, number][] = process.env.BENCH_SHAPES
  ? (JSON.parse(process.env.BENCH_SHAPES) as [number, number][])
  : [
      [1, 1],
      [1, 2],
      [2, 1],
      [2, 2],
      [4, 1],
    ];

interface Run {
  ms: number;
  pages: { index: number; source: string; timings: Record<string, number> }[];
}

test('30-page document under each pool shape', async ({ page }) => {
  test.setTimeout(3_600_000);
  const doc = await buildLongDoc();
  await controlledBySW(page);
  await installPacks(page, CORE);
  const results: Record<string, unknown>[] = [];
  for (const [workers, threads] of SHAPES) {
    await page.goto(`/?workers=${workers}&threads=${threads}`);
    await openPdf(page, doc);
    await expect(page.getByTestId('doc')).toHaveText('30 pages', { timeout: 30_000 });
    const runs: Run[] = [];
    for (let k = 0; k < 3; k++) {
      // the first run also creates the workers and sessions: kept apart as the cold run
      await page.getByRole('button', { name: 'Run', exact: true }).click();
      await expect(page.getByTestId('ocr-status')).toHaveAttribute('data-status', 'done', {
        timeout: 600_000,
      });
      runs.push(
        await page.evaluate(() => (globalThis as unknown as { __ocrLastRun: Run }).__ocrLastRun),
      );
    }
    const warm = runs.slice(1);
    const wall = warm.map((r) => r.ms).sort((a, b) => a - b);
    const perPage = (src: (s: string) => boolean) =>
      warm
        .flatMap((r) => r.pages.filter((p) => src(p.source)).map((p) => p.timings.total_ms ?? 0))
        .sort((a, b) => a - b);
    const median = (v: number[]) => (v.length ? v[Math.floor(v.length / 2)]! : 0);
    const row = {
      workers,
      threads,
      coldMs: runs[0]!.ms,
      wallMs: median(wall),
      pagesPerS: 30 / (median(wall) / 1000),
      textPageMedianMs: median(perPage((s) => s === 'text')),
      ocrPageMedianMs: median(perPage((s) => s === 'ocr')),
      stagesMs: Object.fromEntries(
        ['text_ms', 'render_ms', 'orient_ms', 'det_ms', 'rec_ms', 'order_ms'].map((k) => [
          k,
          warm[0]!.pages.reduce((a, p) => a + (p.timings[k] ?? 0), 0),
        ]),
      ),
    };
    console.log(JSON.stringify(row));
    results.push(row);
  }
  const ua = await page.evaluate(() => navigator.userAgent);
  writeFileSync(
    join(ROOT, 'lab/bench/s6-browser.json'),
    JSON.stringify(
      {
        generator: 'e2e/bench.spec.ts',
        date: new Date().toISOString(),
        machine: { cpu: cpus()[0]?.model, cores: cpus().length, browser: ua },
        document: { pages: LONG_PAGES.length, sources: LONG_PAGES },
        runs: 'median of 2 warm runs (the cold run creates workers and sessions)',
        shapes: results,
      },
      null,
      1,
    ) + '\n',
  );
});
