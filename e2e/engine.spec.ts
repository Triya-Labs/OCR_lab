import { expect, test, type Page } from '@playwright/test';
import { join } from 'node:path';
import {
  closeSettings,
  controlledBySW,
  convert,
  expectPages,
  FIXTURES,
  install,
  openPdf,
  openSettings,
} from './helpers';

/** Share of non-white pixels in the main page canvas. */
async function inkShare(page: Page): Promise<number> {
  return page.evaluate(() => {
    const c = document.querySelector<HTMLCanvasElement>('.page-canvas');
    if (!c || !c.width) return 0;
    const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    let ink = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i]! < 200) ink++;
    return ink / (d.length / 4);
  });
}

test('opening a PDF downloads the engine from R2, then PDFium renders PDFs offline', async ({
  page,
  context,
}) => {
  test.setTimeout(180_000);
  await controlledBySW(page);
  await openPdf(page, join(FIXTURES, 'digital-two-column.pdf'));
  await expectPages(page, 2);
  await expect.poll(() => inkShare(page), { timeout: 20_000 }).toBeGreaterThan(0.01);
  await expect(page.getByRole('button', { name: /Show page/ })).toHaveCount(2);
  await page.getByRole('button', { name: 'Show page 2' }).click();
  await expect(page.getByLabel('Page 2', { exact: true })).toBeVisible();
  await expect(page.getByTestId('convert')).toBeEnabled({ timeout: 120_000 });

  await context.setOffline(true);
  await page.reload();
  await expect(page.getByTestId('engine')).toHaveText('engine: ready', { timeout: 20_000 });
  await openPdf(page, join(FIXTURES, 'scan-article.pdf'));
  await expectPages(page, 1);
  await expect.poll(() => inkShare(page), { timeout: 20_000 }).toBeGreaterThan(0.01);
});

test('password-protected PDFs ask for the password', async ({ page }) => {
  await controlledBySW(page);
  await install(page);
  const answers = ['wrong', 'lab-password'];
  page.on('dialog', (d) => void d.accept(answers.shift()));
  await openPdf(page, join(FIXTURES, 'encrypted.pdf'));
  await expectPages(page, 1);
  expect(answers).toEqual([]);
});

test('a cancelled password prompt can be answered again', async ({ page }) => {
  await controlledBySW(page);
  await install(page);
  const answers: (string | null)[] = [null, 'lab-password'];
  page.on('dialog', (d) => {
    const a = answers.shift();
    void (a === null ? d.dismiss() : d.accept(a));
  });
  await openPdf(page, join(FIXTURES, 'encrypted.pdf'));
  await page.getByRole('button', { name: 'Enter the password' }).click();
  await expectPages(page, 1);
  expect(answers).toEqual([]);
});

test('every Indra model of the basic set loads and runs offline', async ({ page, context }) => {
  test.setTimeout(180_000);
  await controlledBySW(page);
  await install(page);
  await expect(page.getByTestId('offline-ready')).toBeVisible();
  await context.setOffline(true);
  await page.reload();
  await openSettings(page);
  await page.getByText('Advanced', { exact: true }).click();
  await expect(page.getByTestId('engine-status')).toContainText('PDF engine ready', {
    timeout: 20_000,
  });
  await page.getByRole('button', { name: 'Load and run every downloaded Indra model' }).click();
  const table = page.getByTestId('model-checks');
  await expect(table).toBeVisible({ timeout: 60_000 });
  for (const m of ['det.onnx', 'rec.onnx', 'order.onnx', 'orient.onnx', 'script.onnx']) {
    await expect(table.getByRole('row', { name: new RegExp(m) })).toContainText('ok');
  }
  await closeSettings(page);
});
