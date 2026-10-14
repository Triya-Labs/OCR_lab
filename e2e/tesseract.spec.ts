// S10: Tesseract, the lab's second engine. Its pack (tesseract.js worker, SIMD
// LSTM core, English model) installs from the site like the others, no Indra
// models needed; with the network off, Tesseract reads a scanned fixture page.
import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { controlledBySW, CORE, FIXTURES, installPacks, openPdf, RUNTIME } from './helpers';

test('Tesseract reads a scanned page offline', async ({ page, context }) => {
  test.setTimeout(240_000);
  await controlledBySW(page);
  const engine = page.getByRole('combobox', { name: 'Engine', exact: true });
  await expect(engine.locator('option[value="tesseract"]')).toHaveAttribute('disabled', '');
  await installPacks(page, [...RUNTIME, 'runtime-tesseract@7.0.0']);
  await page.getByRole('button', { name: 'Close' }).click();
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByTestId('engine')).toHaveText('engine: ready', { timeout: 30_000 });
  await engine.selectOption('tesseract');
  await expect(page.getByLabel('Mode')).toBeDisabled();
  await openPdf(page, join(FIXTURES, 'scan-article.pdf'));
  await expect(page.getByTestId('doc')).toHaveText('1 pages');
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(page.getByTestId('ocr-status')).toHaveAttribute('data-status', 'done', {
    timeout: 180_000,
  });
  await page.getByRole('tab', { name: 'Markdown' }).click();
  const md = (await page.getByTestId('result-md-0').textContent())!;
  expect(md).toContain('Sediment Transport');
  expect(md).toContain('turbidity');
  await page.getByRole('tab', { name: 'JSON' }).click();
  const page0 = JSON.parse((await page.getByTestId('result-jsonl').textContent())!);
  expect(page0.note).toContain('tesseract.js@7.0.0');
  expect(page0.lines.length).toBeGreaterThan(20);
  await context.setOffline(false);
});

test('Compare: both engines on the same PDF, page by page', async ({ page }) => {
  test.setTimeout(300_000);
  await controlledBySW(page);
  await installPacks(page, [...CORE, 'runtime-tesseract@7.0.0']);
  await page.getByRole('button', { name: 'Close' }).click();
  await openPdf(page, join(FIXTURES, 'scan-article.pdf'));
  await expect(page.getByTestId('doc')).toHaveText('1 pages');
  const done = () =>
    expect(page.getByTestId('ocr-status')).toHaveAttribute('data-status', 'done', {
      timeout: 180_000,
    });
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await done();
  await page.getByRole('tab', { name: 'Compare' }).click();
  await expect(page.getByText('Run this PDF with both engines')).toBeVisible();
  await page.getByRole('combobox', { name: 'Engine', exact: true }).selectOption('tesseract');
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await done();
  const scores = page.getByTestId('compare-scores-0');
  await expect(scores).toBeVisible();
  const [, cerPct] = /CER ([\d.]+)%/.exec((await scores.textContent())!)!;
  // The same scanned article: the engines agree on most characters.
  expect(Number(cerPct)).toBeLessThan(15);
  await expect(
    page.getByTestId('compare-page-0').locator('ins.diff, del.diff').first(),
  ).toBeVisible();
});
