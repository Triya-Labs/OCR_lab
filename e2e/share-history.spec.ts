// The share target (handled by the service worker, the PDF stays in the browser)
// and the opt-in history (IndexedDB: results only, never the PDF).
import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  closeSettings,
  controlledBySW,
  convertButton,
  expectPages,
  FIXTURES,
  install,
  markdownSource,
  openPdf,
  openSettings,
} from './helpers';

test('a PDF shared to the app opens without reaching the server', async ({ page }) => {
  await controlledBySW(page);
  await install(page); // the PDF engine opens PDFs
  // Answered by the service worker, or by the server (which would only redirect).
  const answered: string[] = [];
  page.on('response', (r) => {
    if (r.request().method() === 'POST' && r.url().endsWith('/share'))
      answered.push(r.fromServiceWorker() ? 'sw' : 'server');
  });
  // What the OS share sheet does: a multipart POST navigation to the share_target action.
  await page.evaluate(() => {
    const f = document.createElement('form');
    f.method = 'POST';
    f.action = '/share';
    f.enctype = 'multipart/form-data';
    const i = document.createElement('input');
    i.type = 'file';
    i.name = 'file';
    i.id = 'share-input';
    f.append(i);
    document.body.append(f);
  });
  await page.locator('#share-input').setInputFiles({
    name: 'shared paper.pdf',
    mimeType: 'application/pdf',
    buffer: readFileSync(join(FIXTURES, 'multipage-mixed.pdf')),
  });
  await Promise.all([
    page.waitForURL((u) => u.pathname === '/' && !u.search),
    page.evaluate(() =>
      (document.querySelector('form[action="/share"]') as HTMLFormElement).submit(),
    ),
  ]);
  await expectPages(page, 3);
  await expect(page.locator('.file-name')).toHaveText('shared paper.pdf');
  // The share cache is emptied once the page took the file.
  expect(
    await page.evaluate(async () => (await (await caches.open('ocr-lab-share')).keys()).length),
  ).toBe(0);
  expect(answered).toEqual(['sw']);
});

test('history is off by default; when on, a run can be shown again', async ({ page }) => {
  test.setTimeout(240_000);
  await controlledBySW(page);
  await install(page);
  await openSettings(page);
  const historyOn = page.getByLabel(/Remember my recent conversions/);
  await expect(historyOn).not.toBeChecked();
  await historyOn.check();
  await closeSettings(page);

  await openPdf(page, join(FIXTURES, 'hybrid-image-text.pdf'));
  await convertButton(page).click();
  await expect(page.getByTestId('ocr-status')).toHaveAttribute('data-status', 'done', {
    timeout: 120_000,
  });
  await markdownSource(page);
  const md = await page.getByTestId('result-md-0').textContent();

  await page.reload();
  await openSettings(page);
  const list = page.getByTestId('history');
  await expect(list.getByText('hybrid-image-text.pdf')).toBeVisible();
  // Results only: no PDF bytes in the stored record.
  const stored = await page.evaluate(
    () =>
      new Promise<string>((resolve) => {
        const r = indexedDB.open('ocr-lab-history');
        r.onsuccess = () => {
          const g = r.result.transaction('runs').objectStore('runs').getAll();
          g.onsuccess = () => resolve(JSON.stringify(g.result));
        };
      }),
  );
  expect(stored).not.toContain('%PDF');
  expect(stored).not.toContain('"bytes"');

  await list.getByRole('button', { name: 'Show' }).click();
  await expect(
    page.getByText('Showing a saved conversion of “hybrid-image-text.pdf”'),
  ).toBeVisible();
  await markdownSource(page);
  await expect(page.getByTestId('result-md-0')).toHaveText(md!, { useInnerText: false });
  // A saved conversion shown without its PDF can be closed.
  await page.getByRole('button', { name: 'Close this conversion' }).click();
  await expect(page.getByTestId('dropzone')).toBeVisible();
  await openSettings(page);
  await list.getByRole('button', { name: 'Show' }).click();
  // Opening that PDF draws the saved run on its page.
  await openPdf(page, join(FIXTURES, 'hybrid-image-text.pdf'));
  await expect(page.getByTestId('page-overlay')).toBeVisible({ timeout: 20_000 });

  await openSettings(page);
  await page.getByRole('button', { name: 'Clear history' }).click();
  await expect(list).toHaveCount(0);
});
