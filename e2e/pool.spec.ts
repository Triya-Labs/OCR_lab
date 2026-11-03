// Stage S6 acceptance: the page-worker pool in the browser.
import { WORKER_MB } from '../packages/engine-api/src/sizing';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { buildLongDoc, LONG_PAGES } from './long-doc';
import {
  controlledBySW,
  convertButton,
  expectPages,
  FIXTURES,
  goldenFinal,
  install,
  markdownSource,
  openPdf,
} from './helpers';

let longDoc = '';
test.beforeAll(async () => {
  longDoc = await buildLongDoc();
});

/** Packs installed, the 30-page document open; `query` sets the pool shape (?workers=N&threads=M). */
async function ready(page: Page, query = '') {
  await controlledBySW(page);
  await install(page);
  if (query) await page.goto(`/${query}`);
  await openPdf(page, longDoc);
  await expectPages(page, 30);
}

const status = (page: Page) => page.getByTestId('ocr-status');
const run = (page: Page) => convertButton(page).click();

test('30 pages: results arrive out of order, are shown in order, and equal the reference', async ({
  page,
}) => {
  test.setTimeout(300_000);
  // Two workers whatever the runner's core count (the default plan gives one on
  // 2 cores): page 0 (a slow scan) runs on one while the other finishes later pages.
  await ready(page, '?workers=2&threads=1');
  await run(page);
  await expect(status(page)).toHaveAttribute('data-status', 'done', { timeout: 240_000 });

  const sections = page.locator('[data-testid^="result-page-"]');
  const ids = await sections.evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')));
  expect(ids).toEqual(LONG_PAGES.map((_, i) => `result-page-${i}`)); // document order
  const arrival = await sections.evaluateAll((els) =>
    els.map((e) => Number(e.getAttribute('data-arrival'))),
  );
  expect(arrival[0]).toBeGreaterThan(0); // page 0 did not finish first: later pages arrived before it
  expect([...arrival].sort((a, b) => a - b)).toEqual(LONG_PAGES.map((_, i) => i));

  await markdownSource(page);
  for (const [i, [fixture, index]] of LONG_PAGES.entries()) {
    const want = goldenFinal(fixture, 'auto', index).markdown ?? '';
    const md = page.getByTestId(`result-md-${i}`);
    if (want)
      await expect(md, `page ${i}: ${fixture} p${index}`).toHaveText(want, { useInnerText: false });
    else await expect(md).toHaveCount(0);
  }
});

test('cancel stops the run mid-way; the next run completes', async ({ page }) => {
  test.setTimeout(300_000);
  await ready(page);
  await run(page);
  await expect
    .poll(async () => page.locator('[data-state="done"]').count(), { timeout: 120_000 })
    .toBeGreaterThanOrEqual(3);
  const t0 = Date.now();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(status(page)).toHaveAttribute('data-status', 'cancelled', { timeout: 15_000 });
  expect(Date.now() - t0).toBeLessThan(15_000);
  const done = await page.locator('[data-state="done"]').count();
  expect(done).toBeLessThan(30);
  await run(page);
  await expect(status(page)).toHaveAttribute('data-status', 'done', { timeout: 240_000 });
  await expect(page.locator('[data-state="done"]')).toHaveCount(30);
});

test('removing the PDF mid-run returns to the landing page for good', async ({ page }) => {
  test.setTimeout(300_000);
  await ready(page);
  await run(page);
  await expect
    .poll(async () => page.locator('[data-state="done"]').count(), { timeout: 120_000 })
    .toBeGreaterThanOrEqual(1);
  await page.getByRole('button', { name: 'Remove this PDF' }).click();
  await expect(page.getByTestId('dropzone')).toBeVisible();
  // The cancelled run's workers stop within the cancel grace (3 s); their final
  // result must not bring the workspace back.
  await page.waitForTimeout(5_000);
  await expect(page.getByTestId('dropzone')).toBeVisible();
  await expect(page.getByTestId('convert')).toHaveCount(0);
});

test('opening another PDF mid-run and converting it at once reads only the new PDF', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await ready(page);
  await run(page);
  await expect
    .poll(async () => page.locator('[data-state="done"]').count(), { timeout: 120_000 })
    .toBeGreaterThanOrEqual(1);
  await openPdf(page, join(FIXTURES, 'hybrid-image-text.pdf'));
  await expectPages(page, 1);
  await run(page);
  await expect(status(page)).toHaveAttribute('data-status', 'done', { timeout: 120_000 });
  await expect(page.locator('[data-testid^="result-page-"]')).toHaveCount(1);
  await page.waitForTimeout(4_000);
  await expect(status(page)).toHaveAttribute('data-status', 'done');
  await expect(page.locator('[data-testid^="result-page-"]')).toHaveCount(1);
});

test('memory stays bounded over 3 consecutive documents', async ({ page }) => {
  test.setTimeout(600_000);
  await ready(page);
  // WASM linear memory of each page worker (PDFium + ONNX Runtime): what grows
  // if workers leak, since WASM memory never shrinks. ONNX Runtime's own thread
  // workers share the page worker's script and block in Atomics.wait: only
  // workers that answer count (they report 0 unless they are page workers).
  const perWorker = async () => {
    const out: number[] = [];
    for (const w of page.workers()) {
      const v = await Promise.race([
        w.evaluate(() => {
          const f = (self as unknown as { __wasmMemoryBytes?: () => number }).__wasmMemoryBytes;
          return f ? f() : 0;
        }),
        new Promise<number>((r) => setTimeout(() => r(0), 2000)),
      ]);
      if (v > 0) out.push(v);
    }
    return out;
  };
  const MB = 2 ** 20;
  const totals: number[] = [];
  let peak = 0;
  let workers = 0;
  for (let k = 0; k < 3; k++) {
    await run(page);
    await expect(status(page)).toHaveAttribute('data-status', 'done', { timeout: 240_000 });
    const w = await perWorker();
    expect(w.length).toBeGreaterThan(0);
    workers = Math.max(workers, w.length);
    totals.push(w.reduce((a, b) => a + b, 0));
    peak = Math.max(peak, ...w);
  }
  console.log(
    `page-worker WASM memory after each document (MB): ${totals.map((b) => (b / MB).toFixed(0)).join(', ')}; ` +
      `largest worker ${(peak / MB).toFixed(0)} MB`,
  );
  // A worker grows to what its largest page needed, then stays there until it is
  // recycled. Which worker meets the big scans varies (with one worker per core
  // a worker reads ~7 of the 30 pages per document, so it may first meet its
  // largest page in the third run): the bound is per worker, the memory guard's
  // WORKER_MB with some slack, and the total within workers × that.
  const ceiling = WORKER_MB * 1.15 * MB;
  expect(peak).toBeLessThan(ceiling);
  expect(Math.max(...totals)).toBeLessThan(workers * ceiling);
});
