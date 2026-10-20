// S7 acceptance: cold visit → install packs ("Make available offline") → go
// offline → reload → open a fixture PDF → process it → results and overlays.
// Packs come from local R2 (seeded by e2e/seed-r2.mjs), so no network is needed.
import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { FIXTURES, goldenFinal, openPdf } from './helpers';

test('offline flow: install once, then read a PDF with the network off', async ({
  page,
  context,
}, info) => {
  test.setTimeout(300_000);
  // Cold visit: nothing cached, the app asks to download the engine and models once.
  await page.goto('/');
  await expect(page.getByRole('button', { name: '○ Not offline-ready' })).toBeVisible();
  await page.getByRole('button', { name: 'Make available offline' }).click();
  await page.getByRole('button', { name: /Download everything required/ }).click();
  for (const id of ['runtime-ort@1.30.0', 'runtime-pdfium@2.15.1', 'indra-core@v1.1'])
    await expect(page.getByTestId(`pack-${id}`).getByText('installed')).toBeVisible({
      timeout: 120_000,
    });
  await page.getByRole('button', { name: 'Close' }).click();
  // The service worker is installed (it controls the page from the next load on).
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });

  // Offline from here on.
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByTestId('shell')).toHaveText('app shell cached');
  await expect(page.getByRole('button', { name: '● Offline-ready' })).toBeVisible();
  await expect(page.getByTestId('engine')).toHaveText('engine: ready', { timeout: 30_000 });

  await openPdf(page, join(FIXTURES, 'multipage-mixed.pdf'));
  await expect(page.getByTestId('doc')).toHaveText('3 pages');
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(page.getByTestId('ocr-status')).toHaveAttribute('data-status', 'done', {
    timeout: 180_000,
  });

  // Results: every page, the markdown equal to the Python reference.
  for (let i = 0; i < 3; i++)
    await expect(page.getByTestId(`thumb-state-${i}`)).toHaveAttribute('data-page-state', 'done');
  await expect(page.getByTestId('result-preview-1').locator('.pv-block').first()).toBeVisible();
  await page.getByRole('tab', { name: 'Markdown' }).click();
  for (let i = 0; i < 3; i++)
    await expect(page.getByTestId(`result-md-${i}`)).toHaveText(
      goldenFinal('multipage-mixed', 'auto', i).markdown!,
      { useInnerText: false },
    );

  // Overlays on the scanned page (page 2: OCR).
  await page.getByRole('button', { name: 'Next page' }).click();
  await expect(page.getByTestId('page-num')).toHaveText('2/3');
  await expect(page.getByTestId('page-badge')).toContainText('OCR');
  const overlay = page.getByTestId('page-overlay');
  const g = goldenFinal('multipage-mixed', 'auto', 1) as unknown as { blocks: unknown[] };
  await expect(overlay.locator('[data-block]')).toHaveCount(g.blocks.length);
  await page.getByLabel('Lines', { exact: true }).check();
  await expect(overlay.locator('.ov-line')).not.toHaveCount(0);
  await info.attach('offline-run', { body: await page.screenshot(), contentType: 'image/png' });
  await context.setOffline(false);
});
