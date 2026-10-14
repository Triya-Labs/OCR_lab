// The OCR pipeline in the browser (page workers, onnxruntime-web, PDFium WASM)
// against the Python reference: markdown equal to the golden pages.
import { expect, test, type Page } from '@playwright/test';
import { join } from 'node:path';
import { controlledBySW, CORE, FIXTURES, goldenFinal, installPacks, openPdf } from './helpers';

async function runAndCompare(page: Page, fixture: string, config: string, pages: number) {
  await openPdf(page, join(FIXTURES, `${fixture}.pdf`));
  await expect(page.getByTestId('doc')).toHaveText(`${pages} pages`);
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(page.getByTestId('ocr-status')).toHaveAttribute('data-status', 'done', {
    timeout: 180_000,
  });
  await page.getByRole('tab', { name: 'Markdown' }).click();
  for (let i = 0; i < pages; i++) {
    const want = goldenFinal(fixture, config, i).markdown ?? '';
    const md = page.getByTestId(`result-md-${i}`);
    if (want)
      await expect(md, `${fixture}/${config} p${i}`).toHaveText(want, { useInnerText: false });
    else await expect(md).toHaveCount(0);
  }
}

test('auto mode: text-layer, hybrid and scanned pages equal the reference', async ({ page }) => {
  test.setTimeout(300_000);
  await controlledBySW(page);
  await installPacks(page, CORE);
  await page.getByRole('button', { name: 'Close' }).click();
  await runAndCompare(page, 'multipage-mixed', 'auto', 3);
  await runAndCompare(page, 'hybrid-image-text', 'auto', 1);
});

test('ocr mode: deskew, quarter turns and tables equal the reference', async ({ page }) => {
  test.setTimeout(300_000);
  await controlledBySW(page);
  await installPacks(page, CORE);
  await page.getByRole('button', { name: 'Close' }).click();
  await page.getByLabel('Mode').selectOption('ocr');
  await runAndCompare(page, 'scan-skew', 'ocr', 1);
  await runAndCompare(page, 'scan-rot90', 'ocr', 1);
  await runAndCompare(page, 'digital-tables', 'ocr', 1);
});

test('Chinese: the CJK pack routes lines to the CJK recognizer', async ({ page }) => {
  test.setTimeout(300_000);
  await controlledBySW(page);
  await installPacks(page, [...CORE, 'indra-cjk@v3.1']);
  await page.getByRole('button', { name: 'Close' }).click();
  await page.getByLabel('Mode').selectOption('ocr');
  await page.getByLabel('Chinese').check();
  await runAndCompare(page, 'scan-chinese', 'ocr-cjk', 1);
});
