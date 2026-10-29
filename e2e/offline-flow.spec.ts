// S7 acceptance, as a first-time user: open a PDF → the engine downloads by
// itself (once, from local R2) → go offline → reload → open a fixture PDF →
// convert it → results and highlights. No network is needed after the first visit.
import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import {
  convert,
  expectPages,
  FIXTURES,
  goldenFinal,
  markdownSource,
  openPdf,
  showTechnical,
} from './helpers';

test('offline flow: the engine downloads on first use, then PDFs convert with the network off', async ({
  page,
  context,
}, info) => {
  test.setTimeout(300_000);
  // Cold visit: nothing cached; the landing page says what the first conversion downloads.
  await page.goto('/');
  await expect(page.getByTestId('setup-note')).toContainText('downloads the engine once');
  await openPdf(page, join(FIXTURES, 'digital-article.pdf'));
  await expect(page.getByTestId('starter-progress')).toBeVisible();
  await expect(page.getByTestId('convert')).toBeEnabled({ timeout: 120_000 });
  // The service worker is installed (it controls the page from the next load on).
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });

  // Offline from here on.
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByTestId('shell')).toHaveText('app shell cached');
  await expect(page.getByTestId('offline-ready')).toBeVisible();
  await expect(page.getByTestId('setup-note')).toContainText('ready on this device');

  await openPdf(page, join(FIXTURES, 'multipage-mixed.pdf'));
  await expectPages(page, 3);
  await expect(page.getByTestId('engine')).toHaveText('engine: ready');
  await convert(page);

  // Results: every page, the markdown equal to the Python reference.
  for (let i = 0; i < 3; i++)
    await expect(page.getByTestId(`thumb-state-${i}`)).toHaveAttribute('data-page-state', 'done');
  await expect(page.getByTestId('result-preview-1').locator('.pv-block').first()).toBeVisible();
  await markdownSource(page);
  for (let i = 0; i < 3; i++)
    await expect(page.getByTestId(`result-md-${i}`)).toHaveText(
      goldenFinal('multipage-mixed', 'auto', i).markdown!,
      { useInnerText: false },
    );

  // Highlights on the scanned page (page 2: OCR).
  await page.getByRole('button', { name: 'Next page' }).click();
  await expect(page.getByTestId('page-num')).toHaveText('2/3');
  await expect(page.getByTestId('page-badge')).toContainText('OCR');
  const overlay = page.getByTestId('page-overlay');
  const g = goldenFinal('multipage-mixed', 'auto', 1) as unknown as { blocks: unknown[] };
  await expect(overlay.locator('[data-block]')).toHaveCount(g.blocks.length);
  await showTechnical(page);
  await page.getByLabel('Lines', { exact: true }).check();
  await expect(overlay.locator('.ov-line')).not.toHaveCount(0);
  await info.attach('offline-run', { body: await page.screenshot(), contentType: 'image/png' });
  await context.setOffline(false);
});
