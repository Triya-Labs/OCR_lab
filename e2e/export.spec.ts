// S8 acceptance: with the network off, a read PDF exports in every format
// (the Download menu, local downloads), the office chunk loads from the service
// worker's cache, and each file holds what the run read: markdown equal to the
// Python reference, Datalab JSON/chunks/HTML, DOCX/XLSX/CSV packages, a
// searchable PDF whose OCR page PDFium reads back, and the ZIP of everything.
import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import { Pdfium } from '../packages/pdfium/src/index';
import {
  controlledBySW,
  convertButton,
  expectPages,
  FIXTURES,
  GOLDEN,
  goldenFinal,
  install,
  openPdf,
  ROOT,
} from './helpers';

const squash = (s: string) => s.replace(/-$/, '').replace(/\s+/g, '');

async function download(page: Page, kind: string): Promise<{ name: string; bytes: Buffer }> {
  await page.getByTestId('download-menu').click();
  const item = page.locator(`[data-export="${kind}"]`);
  await expect(item).toBeEnabled();
  const [dl] = await Promise.all([page.waitForEvent('download'), item.click()]);
  const path = await dl.path();
  return { name: dl.suggestedFilename(), bytes: readFileSync(path) };
}

test('exports every format offline', async ({ page, context }) => {
  test.setTimeout(300_000);
  await controlledBySW(page);
  await install(page);
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByTestId('engine')).toHaveText('engine: ready', { timeout: 30_000 });

  await openPdf(page, join(FIXTURES, 'multipage-mixed.pdf'));
  await expectPages(page, 3);
  await convertButton(page).click();
  await expect(page.getByTestId('ocr-status')).toHaveAttribute('data-status', 'done', {
    timeout: 180_000,
  });
  const golden = [0, 1, 2].map((i) => goldenFinal('multipage-mixed', 'auto', i));

  // Text formats.
  const md = await download(page, 'md');
  expect(md.name).toBe('multipage-mixed.md');
  expect(md.bytes.toString('utf8')).toBe(
    golden
      .map((g) => g.markdown)
      .filter(Boolean)
      .join('\n\n'),
  );
  const paged = (await download(page, 'md-paged')).bytes.toString('utf8');
  expect(paged.match(/\n\n\{\d\}-{48}\n\n/g)).toHaveLength(3);
  const html = (await download(page, 'html')).bytes.toString('utf8');
  expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
  expect(html.match(/<div class="page" data-page-id="\d"/g)).toHaveLength(3);
  const json = JSON.parse((await download(page, 'json')).bytes.toString('utf8'));
  expect(json.block_type).toBe('Document');
  expect(json.children.map((p: { id: string }) => p.id)).toEqual([
    '/page/0/Page/0',
    '/page/1/Page/1',
    '/page/2/Page/2',
  ]);
  const chunks = JSON.parse((await download(page, 'chunks')).bytes.toString('utf8'));
  expect(Object.keys(chunks)).toEqual(['blocks', 'page_info', 'metadata']);
  expect(chunks.blocks.length).toBe(
    json.children.reduce((n: number, p: { children: unknown[] }) => n + p.children.length, 0),
  );
  const jsonl = (await download(page, 'jsonl')).bytes.toString('utf8').trim().split('\n');
  expect(jsonl.map((l) => JSON.parse(l).markdown)).toEqual(golden.map((g) => g.markdown ?? ''));
  expect((await download(page, 'txt')).name).toBe('multipage-mixed.txt');

  // Office formats (the lazy chunk, from the service worker's cache).
  const docx = unzipSync(new Uint8Array((await download(page, 'docx')).bytes));
  expect(strFromU8(docx['word/document.xml']!)).toContain(
    'Sediment Transport in a Small Tidal Delta',
  );
  const xlsx = unzipSync(new Uint8Array((await download(page, 'xlsx')).bytes));
  expect(Object.keys(xlsx).filter((k) => k.startsWith('xl/worksheets/'))).toHaveLength(3);
  const csv = await download(page, 'csv');
  expect(csv.name).toBe('multipage-mixed.tables.zip');
  const csvs = unzipSync(new Uint8Array(csv.bytes));
  expect(strFromU8(csvs['table-1-page-3.csv']!)).toContain(
    'Station,Depth (m),Turbidity (NTU),Fine sand (%)',
  );

  // The searchable PDF: the OCR page (page 2) gets a text layer PDFium reads back.
  const pdf = await download(page, 'pdf');
  expect(pdf.name).toBe('multipage-mixed.searchable.pdf');
  const require = createRequire(join(ROOT, 'packages/pdfium/package.json'));
  const pdfium = await Pdfium.load(readFileSync(require.resolve('@embedpdf/pdfium/pdfium.wasm')));
  const doc = pdfium.open(new Uint8Array(pdf.bytes));
  const p1 = doc.page(1);
  const tp = p1.textPage();
  let text = '';
  for (let k = 0; k < tp.count(); k++) text += String.fromCodePoint(tp.unicode(k));
  doc.close();
  const lines = JSON.parse(readFileSync(join(GOLDEN, 'multipage-mixed/auto/page-1.json'), 'utf8'))
    .final.lines as { text: string }[];
  for (const l of lines) expect(squash(text)).toContain(squash(l.text));

  // Everything.
  const zip = await download(page, 'zip');
  expect(Object.keys(unzipSync(new Uint8Array(zip.bytes)))).toContain(
    'multipage-mixed.searchable.pdf',
  );

  // The Tables tab: each table rendered, with its own CSV and Excel.
  await page.getByRole('tab', { name: /Tables/ }).click();
  await expect(page.getByTestId('tables').locator('.table-card')).toHaveCount(3);
  const t0 = page.getByTestId('table-0');
  await expect(t0.locator('th').first()).toHaveText('Station');
  const [one] = await Promise.all([
    page.waitForEvent('download'),
    t0.getByRole('button', { name: 'Excel', exact: true }).click(),
  ]);
  expect(one.suggestedFilename()).toMatch(/^multipage-mixed\.table-1-page-\d\.xlsx$/);
  const sheets = Object.keys(unzipSync(new Uint8Array(readFileSync(await one.path()))));
  expect(sheets.filter((k) => k.startsWith('xl/worksheets/'))).toHaveLength(1);

  // A PDF read from its own text, without tables: the PDF is already searchable
  // (the searchable PDF is the file itself) and there is nothing to tabulate.
  await openPdf(page, join(FIXTURES, 'digital-cropbox.pdf'));
  await expectPages(page, 1);
  await convertButton(page).click();
  await expect(page.getByTestId('ocr-status')).toHaveAttribute('data-status', 'done', {
    timeout: 60_000,
  });
  const same = await download(page, 'pdf');
  expect(same.name).toBe('digital-cropbox.pdf');
  expect(same.bytes.equals(readFileSync(join(FIXTURES, 'digital-cropbox.pdf')))).toBe(true);
  await page.getByTestId('download-menu').click();
  await expect(page.locator('[data-export="xlsx"]')).toBeDisabled();
  await expect(page.locator('[data-export="docx"]')).toBeEnabled();
  await page.keyboard.press('Escape');
  await page.getByRole('tab', { name: /Tables/ }).click();
  await expect(page.getByTestId('no-tables')).toBeVisible();
  await context.setOffline(false);
});
