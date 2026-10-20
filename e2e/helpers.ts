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

/** Install packs from the offline panel (it stays open). */
export async function installPacks(page: Page, ids: string[]) {
  await page.getByRole('button', { name: 'Make available offline' }).click();
  for (const id of ids) {
    const item = page.getByTestId(`pack-${id}`);
    await item.getByRole('button', { name: 'Download' }).click();
    await expect(item.getByText('installed')).toBeVisible({ timeout: 90_000 });
  }
}

export const RUNTIME = ['runtime-ort@1.30.0', 'runtime-pdfium@2.15.1'];
export const CORE = [...RUNTIME, 'indra-core@v1.1'];
export const CJK = 'indra-cjk@v1.1';
export const RTL = 'indra-rtl@v1.1';
export const WORLD = 'indra-world@v1.1';
export const MATH = 'indra-math@v1.1';

export async function openPdf(page: Page, path: string) {
  await page.locator('input[type=file]').setInputFiles(path);
}

/** The golden page as indra-ocr wrote it. */
export function goldenFinal(fixture: string, config: string, index: number) {
  const p = join(GOLDEN, fixture, config, `page-${index}.json`);
  return JSON.parse(readFileSync(p, 'utf8')).final as { markdown: string | null; source: string };
}
