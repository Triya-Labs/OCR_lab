// The OCR pipeline in the browser (page workers, onnxruntime-web, PDFium WASM)
// against the Python reference: markdown equal to the golden pages.
import { expect, test, type Page } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  CJK,
  controlledBySW,
  convertButton,
  expectPages,
  FIXTURES,
  GOLDEN,
  goldenFinal,
  install,
  markdownSource,
  openPdf,
  ROOT,
  RTL,
  setMode,
  WORLD,
} from './helpers';

async function runAndCompare(page: Page, fixture: string, config: string, pages: number) {
  await openPdf(page, join(FIXTURES, `${fixture}.pdf`));
  await expectPages(page, pages);
  // The options live in the toolbar of an open PDF (and stay for the next one).
  if (config.startsWith('ocr')) await setMode(page, 'ocr');
  await convertButton(page).click();
  await expect(page.getByTestId('ocr-status')).toHaveAttribute('data-status', 'done', {
    timeout: 180_000,
  });
  await markdownSource(page);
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
  await install(page);
  await runAndCompare(page, 'multipage-mixed', 'auto', 3);
  await runAndCompare(page, 'hybrid-image-text', 'auto', 1);
});

test('ocr mode: deskew, quarter turns and tables equal the reference', async ({ page }) => {
  test.setTimeout(300_000);
  await controlledBySW(page);
  await install(page);
  await runAndCompare(page, 'scan-skew', 'ocr', 1);
  await runAndCompare(page, 'scan-rot90', 'ocr', 1);
  await runAndCompare(page, 'digital-tables', 'ocr', 1);
});

test('script packs: Chinese lines go to the CJK recognizer, as indra-ocr reads them', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await controlledBySW(page);
  // ocr-scripts is indra-ocr's default download: every script pack.
  await install(page, { packs: [CJK, RTL, WORLD] });
  await runAndCompare(page, 'scan-chinese', 'ocr-scripts', 1);
  await expect(page.getByTestId('scripts-summary')).toHaveText('+3');
  await expect(page.getByTestId('unrouted-banner')).toHaveCount(0);
});

test('a script without its pack: the results offer the pack, and it reads the page once installed', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await controlledBySW(page);
  await install(page);
  await openPdf(page, join(FIXTURES, 'scan-chinese.pdf'));
  await expectPages(page, 1);
  await setMode(page, 'ocr');
  await expect(page.getByTestId('scripts-summary')).toHaveText('');
  await convertButton(page).click();
  await expect(page.getByTestId('ocr-status')).toHaveAttribute('data-status', 'done', {
    timeout: 180_000,
  });
  const banner = page.getByTestId('unrouted-banner');
  await expect(banner).toContainText('look like Chinese, Japanese, Korean script');
  await expect(page.getByTestId('unrouted-0')).toBeVisible();
  // Nothing downloads until asked.
  expect(
    await page.evaluate(async () => {
      const c = await caches.open('ocr-lab-packs-v1');
      return (await c.keys()).some((r) => r.url.includes('rec_cjk'));
    }),
  ).toBe(false);
  await banner.getByRole('button', { name: /Download the Chinese, Japanese, Korean pack/ }).click();
  await expect(banner).toContainText('run again', { timeout: 90_000 });
  await expect(page.getByTestId('scripts-summary')).toHaveText('+1');
  await convertButton(page).click();
  await expect(page.getByTestId('ocr-status')).toHaveAttribute('data-status', 'done', {
    timeout: 180_000,
  });
  await expect(banner).toHaveCount(0);
});

// A non-Latin page read offline with a script pack (indra-ocr 1.1 fixtures: the
// first one present of these; tools/fixtures has them once the oracle is regenerated).
const NON_LATIN: [fixture: string, pack: string][] = [
  ['scan-arabic', RTL],
  ['scan-world', WORLD],
];
const nonLatin = NON_LATIN.find(([f]) => existsSync(join(GOLDEN, f, 'ocr-scripts', 'page-0.json')));

test('offline: a script pack reads a non-Latin page as indra-ocr does', async ({
  page,
  context,
}) => {
  test.skip(!nonLatin, 'no right-to-left or world-script fixture with golden pages yet');
  test.setTimeout(300_000);
  const [fixture] = nonLatin!;
  await controlledBySW(page);
  await install(page, { packs: [CJK, RTL, WORLD] });
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByTestId('offline-ready')).toBeVisible();
  const n = (
    JSON.parse(readFileSync(join(ROOT, 'tools', 'fixtures', 'fixtures.json'), 'utf8')) as {
      fixtures: { name: string; pages: number }[];
    }
  ).fixtures.find((f) => f.name === fixture)!.pages;
  await runAndCompare(page, fixture, 'ocr-scripts', n);
  // The text layer and preview take each line's direction from its text.
  await page.getByRole('tab', { name: 'Document' }).click();
  await expect(page.getByTestId('result-preview-0')).toBeVisible();
});
