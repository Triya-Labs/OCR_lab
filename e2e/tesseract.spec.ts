// Tesseract, the second engine: its basic set (tesseract.js worker, SIMD LSTM
// core, English) and a language pack install from R2 without ONNX Runtime or any
// Indra model; with the network off, Tesseract reads a scanned page in English
// and Hindi, and the searchable PDF carries its text.
import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { Pdfium } from '../packages/pdfium/src/index';
import {
  controlledBySW,
  convert,
  expectPages,
  FIXTURES,
  HINDI,
  install,
  jsonText,
  markdownSource,
  openPdf,
  ROOT,
} from './helpers';

const cached = (page: import('@playwright/test').Page, path: string) =>
  page.evaluate(async (p) => !!(await (await caches.open('ocr-lab-packs-v1')).match(p)), path);

test('Tesseract reads a scanned page offline in the chosen languages', async ({
  page,
  context,
}) => {
  test.setTimeout(240_000);
  await controlledBySW(page);
  await page.locator('.engine-cards [data-engine="tesseract"]').click();
  await install(page, { engine: 'tesseract', packs: [HINDI] });
  // Nothing of Indra was downloaded.
  expect(await cached(page, '/packs/ort@1.30.0/ort-wasm-simd-threaded.wasm')).toBe(false);
  expect(await cached(page, '/packs/indra/v1.1/rec.onnx')).toBe(false);
  expect(await cached(page, '/packs/tessdata/4.0.0_best_int/hin.traineddata.gz')).toBe(true);

  await context.setOffline(true);
  await page.reload();
  await expect(page.getByTestId('offline-ready')).toBeVisible();
  await openPdf(page, join(FIXTURES, 'scan-article.pdf'));
  await expectPages(page, 1);
  await page.getByTestId('languages').click();
  await page.locator(`[data-pack="${HINDI}"] input`).check();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('languages-summary')).toHaveText('English + Hindi');
  await convert(page);

  await markdownSource(page);
  const md = (await page.getByTestId('result-md-0').textContent())!;
  expect(md).toContain('Sediment Transport');
  expect(md).toContain('turbidity');
  const pages = (await jsonText(page)) as { note: string; lines: unknown[] }[];
  expect(pages[0]!.note).toBe('tesseract.js@7.0.0 (eng+hin, LSTM)');
  expect(pages[0]!.lines.length).toBeGreaterThan(20);
  await page.getByRole('tab', { name: 'Tables' }).click();
  await expect(page.getByTestId('no-tables')).toContainText('Indra OCR');

  // The searchable PDF: the scan, with Tesseract's text under it.
  const [dl] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('searchable-pdf').click(),
  ]);
  expect(dl.suggestedFilename()).toBe('scan-article.searchable.pdf');
  const require = createRequire(join(ROOT, 'packages/pdfium/package.json'));
  const pdfium = await Pdfium.load(readFileSync(require.resolve('@embedpdf/pdfium/pdfium.wasm')));
  const doc = pdfium.open(new Uint8Array(readFileSync(await dl.path())));
  const tp = doc.page(0).textPage();
  let text = '';
  for (let k = 0; k < tp.count(); k++) text += String.fromCodePoint(tp.unicode(k));
  doc.close();
  expect(text).toContain('Sediment Transport');
  await context.setOffline(false);
});
