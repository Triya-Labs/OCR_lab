import { expect, test, type Page } from '@playwright/test';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const FIXTURES = join(
  fileURLToPath(new URL('.', import.meta.url)),
  '..',
  'tools',
  'fixtures',
  'pdf',
);

async function controlledBySW(page: Page) {
  await page.goto('/');
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.reload();
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
}

async function installPacks(page: Page, ids: string[]) {
  await page.getByRole('button', { name: 'Make available offline' }).click();
  for (const id of ids) {
    const item = page.getByTestId(`pack-${id}`);
    await item.getByRole('button', { name: 'Download' }).click();
    await expect(item.getByText('installed')).toBeVisible({ timeout: 90_000 });
  }
}

async function openPdf(page: Page, name: string) {
  await page.locator('input[type=file]').setInputFiles(join(FIXTURES, name));
}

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

test('runtime packs install, then PDFium renders PDFs offline', async ({ page, context }) => {
  await controlledBySW(page);
  await installPacks(page, ['runtime-ort@1.30.0', 'runtime-pdfium@2.15.1']);
  await expect(page.getByTestId('engine-status')).toContainText('PDFium ready');
  await page.getByRole('button', { name: 'Close' }).click();

  await openPdf(page, 'digital-two-column.pdf');
  await expect(page.getByTestId('doc')).toHaveText('2 pages');
  await expect.poll(() => inkShare(page), { timeout: 20_000 }).toBeGreaterThan(0.01);
  await expect(page.getByRole('button', { name: /Show page/ })).toHaveCount(2);
  await page.getByRole('button', { name: 'Show page 2' }).click();
  await expect(page.getByLabel('Page 2', { exact: true })).toBeVisible();

  await context.setOffline(true);
  await page.reload();
  await expect(page.getByTestId('engine')).toHaveText('engine: ready', { timeout: 20_000 });
  await openPdf(page, 'scan-article.pdf');
  await expect(page.getByTestId('doc')).toHaveText('1 pages');
  await expect.poll(() => inkShare(page), { timeout: 20_000 }).toBeGreaterThan(0.01);
});

test('password-protected PDFs ask for the password', async ({ page }) => {
  await controlledBySW(page);
  await installPacks(page, ['runtime-ort@1.30.0', 'runtime-pdfium@2.15.1']);
  await page.getByRole('button', { name: 'Close' }).click();
  const answers = ['wrong', 'lab-password'];
  page.on('dialog', (d) => void d.accept(answers.shift()));
  await openPdf(page, 'encrypted.pdf');
  await expect(page.getByTestId('doc')).toHaveText('1 pages');
  expect(answers).toEqual([]);
});

test.describe('models (network: Hugging Face -> local R2 -> browser cache)', () => {
  test.skip(!process.env.E2E_NETWORK, 'set E2E_NETWORK=1 to run');

  test('every required pack installs and every model loads and runs offline', async ({
    page,
    context,
  }) => {
    await controlledBySW(page);
    await page.getByRole('button', { name: 'Make available offline' }).click();
    await page.getByRole('button', { name: /Download everything required/ }).click();
    for (const id of ['runtime-ort@1.30.0', 'runtime-pdfium@2.15.1', 'indra-core@v1.1']) {
      await expect(page.getByTestId(`pack-${id}`).getByText('installed')).toBeVisible({
        timeout: 120_000,
      });
    }
    await page.getByRole('button', { name: 'Close' }).click();
    await expect(page.getByRole('button', { name: '● Offline-ready' })).toBeVisible();

    await context.setOffline(true);
    await page.reload();
    await page.getByRole('button', { name: '● Offline-ready' }).click();
    await expect(page.getByTestId('engine-status')).toContainText('PDFium ready', {
      timeout: 20_000,
    });
    await page.getByRole('button', { name: 'Load and run every installed model' }).click();
    const table = page.getByTestId('model-checks');
    await expect(table).toBeVisible({ timeout: 60_000 });
    for (const m of ['det.onnx', 'rec.onnx', 'order.onnx', 'orient.onnx', 'script.onnx']) {
      await expect(table.getByRole('row', { name: new RegExp(m) })).toContainText('ok');
    }
  });
});
