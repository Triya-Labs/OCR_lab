// Stage S6 acceptance: the page-worker pool in the browser.
import { expect, test, type Page } from '@playwright/test';
import { buildLongDoc, LONG_PAGES } from './long-doc';
import { controlledBySW, CORE, goldenFinal, installPacks, openPdf } from './helpers';

let longDoc = '';
test.beforeAll(async () => {
  longDoc = await buildLongDoc();
});

async function ready(page: Page) {
  await controlledBySW(page);
  await installPacks(page, CORE);
  await page.getByRole('button', { name: 'Close' }).click();
  await openPdf(page, longDoc);
  await expect(page.getByTestId('doc')).toHaveText('30 pages');
}

const status = (page: Page) => page.getByTestId('ocr-status');
const run = (page: Page) => page.getByRole('button', { name: 'Run', exact: true }).click();

test('30 pages: results arrive out of order, are shown in order, and equal the reference', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await ready(page);
  await run(page);
  // While page 0 (a slow scan) runs, later pages are already done and shown in their slots.
  await expect
    .poll(async () => page.locator('[data-state="done"]').count(), { timeout: 120_000 })
    .toBeGreaterThan(2);
  expect(await page.getByTestId('result-page-0').getAttribute('data-state')).not.toBe('done');
  await expect(status(page)).toHaveAttribute('data-status', 'done', { timeout: 240_000 });

  const sections = page.locator('[data-testid^="result-page-"]');
  const ids = await sections.evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')));
  expect(ids).toEqual(LONG_PAGES.map((_, i) => `result-page-${i}`)); // document order
  const arrival = await sections.evaluateAll((els) =>
    els.map((e) => Number(e.getAttribute('data-arrival'))),
  );
  expect(arrival[0]).toBeGreaterThan(0); // page 0 did not finish first
  expect([...arrival].sort((a, b) => a - b)).toEqual(LONG_PAGES.map((_, i) => i));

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

test('memory stays bounded over 3 consecutive documents', async ({ page }) => {
  test.setTimeout(600_000);
  await ready(page);
  // WASM linear memory of every page worker (PDFium + ONNX Runtime): what grows
  // if workers leak, since WASM memory never shrinks.
  // ONNX Runtime's own thread workers share the page worker's script and block in
  // Atomics.wait: only workers that answer count (they hold no memory of their own).
  const wasmBytes = async () => {
    let n = 0;
    for (const w of page.workers()) {
      const v = await Promise.race([
        w.evaluate(() => {
          const f = (self as unknown as { __wasmMemoryBytes?: () => number }).__wasmMemoryBytes;
          return f ? f() : 0;
        }),
        new Promise<number>((r) => setTimeout(() => r(0), 2000)),
      ]);
      n += v;
    }
    return n;
  };
  const after: number[] = [];
  for (let k = 0; k < 3; k++) {
    await run(page);
    await expect(status(page)).toHaveAttribute('data-status', 'done', { timeout: 240_000 });
    after.push(await wasmBytes());
  }
  console.log(
    'page-worker WASM memory after each document (MB):',
    after.map((b) => (b / 2 ** 20).toFixed(0)).join(', '),
  );
  expect(after[0]).toBeGreaterThan(0);
  // The same workers reuse their memory: the second and third runs add (almost) nothing.
  expect(after[1]!).toBeLessThanOrEqual(after[0]! * 1.1);
  expect(after[2]!).toBeLessThanOrEqual(after[0]! * 1.1);
});
