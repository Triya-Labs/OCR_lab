import { expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
export const FIXTURES = join(ROOT, 'tools', 'fixtures', 'pdf');
export const GOLDEN = join(ROOT, 'tools', 'reference', 'golden');

export async function controlledBySW(page: Page) {
  await page.goto('/');
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.reload();
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
}

export const openSettings = (page: Page) =>
  page.getByRole('button', { name: 'Settings', exact: true }).click();
export const closeSettings = (page: Page) =>
  page.getByRole('button', { name: 'Close', exact: true }).click();

/** Download rows in Settings: an engine's basic set (`starter-indra`) or a pack (`pack-<id>`). */
async function download(page: Page, testId: string) {
  const row = page.getByTestId(testId);
  const button = row.getByRole('button', { name: /^(Download|Resume)$/ });
  if (await button.isVisible()) await button.click();
  await expect(row.getByText('installed')).toBeVisible({ timeout: 120_000 });
}

/**
 * Install from Settings: the engine's basic set (runtime + English models) and
 * optional packs by id; Settings is closed afterwards.
 */
export async function install(
  page: Page,
  {
    engine = 'indra',
    packs = [],
  }: { engine?: 'indra' | 'tesseract' | null; packs?: string[] } = {},
) {
  await openSettings(page);
  if (engine) await download(page, `starter-${engine}`);
  for (const id of packs) await download(page, `pack-${id}`);
  await closeSettings(page);
}

export const CJK = 'indra-cjk@v1.1';
export const RTL = 'indra-rtl@v1.1';
export const WORLD = 'indra-world@v1.1';
export const MATH = 'indra-math@v1.1';
export const HINDI = 'tess-hin@4.0.0';

export async function openPdf(page: Page, path: string) {
  await page.locator('input[type=file]').setInputFiles(path);
}

/** The open PDF's page count, as the toolbar shows it. */
export async function expectPages(page: Page, n: number) {
  await expect(page.getByTestId('doc')).toHaveText(`${n} page${n > 1 ? 's' : ''}`, {
    timeout: 60_000,
  });
}

export const convertButton = (page: Page) => page.getByTestId('convert');

/** Convert and wait until every page is read. */
export async function convert(page: Page, timeout = 180_000) {
  await expect(convertButton(page)).toBeEnabled({ timeout: 120_000 });
  await convertButton(page).click();
  await expect(page.getByTestId('ocr-status')).toHaveAttribute('data-status', 'done', {
    timeout,
  });
}

/** Options → Reading: 'auto' (smart), 'ocr' (always OCR) or 'text'. */
export async function setMode(page: Page, mode: 'auto' | 'ocr' | 'text') {
  const label = { auto: /^Smart/, ocr: /^Always OCR/, text: /^Only the PDF/ }[mode];
  await page.getByTestId('options').click();
  await page.getByRole('radio', { name: label }).check();
  await page.keyboard.press('Escape');
}

/** The Markdown tab, as source: one `result-md-<page>` per page. */
export async function markdownSource(page: Page) {
  await page.getByRole('tab', { name: 'Markdown' }).click();
  await page.getByRole('radiogroup', { name: 'Markdown view' }).getByText('Source').click();
}

/** The JSON tab as text: Pages (Indra, one object per page), Blocks or Chunks. */
export async function jsonText(page: Page, kind: 'Pages' | 'Blocks' | 'Chunks' = 'Pages') {
  await page.getByRole('tab', { name: 'JSON' }).click();
  await page.getByRole('radiogroup', { name: 'JSON format' }).getByText(kind).click();
  await page.getByRole('radiogroup', { name: 'JSON view' }).getByText('Text').click();
  const id = { Pages: 'result-jsonl', Blocks: 'result-json', Chunks: 'result-chunks' }[kind];
  return JSON.parse((await page.getByTestId(id).textContent())!) as unknown;
}

/** Settings → Advanced → Show technical details (overlay toggles, Lines and Timings tabs). */
export async function showTechnical(page: Page) {
  await openSettings(page);
  await page.getByText('Advanced', { exact: true }).click();
  await page.getByLabel(/Show technical details/).check();
  await closeSettings(page);
}

/** The golden page as indra-ocr wrote it. */
export function goldenFinal(fixture: string, config: string, index: number) {
  const p = join(GOLDEN, fixture, config, `page-${index}.json`);
  return JSON.parse(readFileSync(p, 'utf8')).final as { markdown: string | null; source: string };
}
