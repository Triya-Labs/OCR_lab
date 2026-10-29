// S7 viewer and results: overlays on the page as Indra read it (turned pages
// included), block ⇄ output cross-highlighting, the page range, and the
// native outputs (Indra JSONL, text, lines).
import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import {
  controlledBySW,
  convertButton,
  expectPages,
  FIXTURES,
  goldenFinal,
  install,
  jsonText,
  openPdf,
  setMode,
  showTechnical,
} from './helpers';

test.beforeEach(async ({ page }) => {
  await controlledBySW(page);
  await install(page);
});

// Settings → Advanced → Show technical details: every overlay toggle and the Lines tab.

const done = (page: import('@playwright/test').Page) =>
  expect(page.getByTestId('ocr-status')).toHaveAttribute('data-status', 'done', {
    timeout: 120_000,
  });

test('overlays follow the turned page; blocks and output highlight each other', async ({
  page,
}, info) => {
  test.setTimeout(240_000);
  await openPdf(page, join(FIXTURES, 'scan-rot90.pdf'));
  await expectPages(page, 1);
  await setMode(page, 'ocr');
  await convertButton(page).click();
  await done(page);

  const golden = goldenFinal('scan-rot90', 'ocr', 0) as unknown as {
    rotation: number;
    blocks: unknown[];
  };
  const canvas = page.getByLabel('Page 1', { exact: true });
  await expect(canvas).toHaveAttribute('data-rotation', String(golden.rotation));
  await expect(page.getByTestId('page-badge')).toContainText(`turned ${golden.rotation}°`);
  // The page is drawn turned: landscape source, portrait as read (or the reverse).
  const box = (await canvas.boundingBox())!;
  const overlay = page.getByTestId('page-overlay');
  const obox = (await overlay.boundingBox())!;
  expect(Math.abs(obox.width - box.width)).toBeLessThan(2);
  expect(Math.abs(obox.height - box.height)).toBeLessThan(2);
  const blocks = overlay.locator('[data-block]');
  await expect(blocks).toHaveCount(golden.blocks.length);
  await expect(page.getByTestId('thumb-state-0')).toHaveAttribute('data-page-state', 'done');

  // Page → output (a block with output: page headers have none).
  const pv = page.locator('.pv-block');
  const id = (await pv.nth(1).getAttribute('data-block'))!;
  const k1 = Number(id.split('-')[1]);
  await blocks.nth(k1).locator('rect').click();
  await expect(blocks.nth(k1)).toHaveClass(/on/);
  await expect(page.locator(`[data-block="${id}"]`)).toHaveClass(/on/);
  // Output → page.
  await pv.first().click();
  const k = Number((await pv.first().getAttribute('data-block'))!.split('-')[1]);
  await expect(blocks.nth(k)).toHaveClass(/on/);
  await expect(blocks.nth(k1)).not.toHaveClass(/on/);
  await expect(page.locator('.pv-block.on')).toHaveCount(1);

  // Overlay toggles (technical details).
  await showTechnical(page);
  await page.getByLabel('Reading order').check();
  await expect(overlay.locator('.ov-order circle')).toHaveCount(60);
  await page.getByLabel('Lines', { exact: true }).check();
  await expect(overlay.locator('.ov-line')).toHaveCount(60);
  await page.getByLabel('Blocks', { exact: true }).uncheck();
  await expect(blocks).toHaveCount(0);
  await page.getByLabel('Blocks', { exact: true }).check();
  await info.attach('viewer', { body: await page.screenshot(), contentType: 'image/png' });

  // Lines tab: the page's lines with confidences; a click selects the line's block.
  await page.getByRole('tab', { name: 'Lines' }).click();
  const rows = page.getByTestId('lines').locator('tbody tr');
  await expect(rows).toHaveCount(60);
  await rows.nth(0).click();
  await expect(rows.nth(0)).toHaveClass('on');
});

test('a page range runs only those pages; JSONL and text cover them', async ({ page }) => {
  test.setTimeout(240_000);
  await openPdf(page, join(FIXTURES, 'multipage-mixed.pdf'));
  await expectPages(page, 3);
  await page.getByTestId('options').click();
  const pages = page.getByRole('textbox', { name: 'Pages' });
  await pages.fill('4');
  await expect(convertButton(page)).toBeDisabled();
  await pages.fill('2-3');
  await page.keyboard.press('Escape');
  await convertButton(page).click();
  await done(page);
  await expect(page.getByTestId('run-status')).toContainText('2 of 2 pages');
  await expect(page.getByTestId('result-page-0')).toHaveCount(0);
  await expect(page.getByTestId('thumb-state-0')).toHaveCount(0);
  await expect(page.getByTestId('thumb-state-2')).toHaveAttribute('data-page-state', 'done');

  const rows = (await jsonText(page)) as Record<string, unknown>[];
  expect(rows.map((r) => r.page)).toEqual([1, 2]);
  for (const r of rows) {
    const g = goldenFinal('multipage-mixed', 'auto', r.page as number) as unknown as Record<
      string,
      unknown
    >;
    expect(r.file).toBe('multipage-mixed.pdf');
    expect(r.source).toBe(g.source);
    expect(r.markdown).toBe(g.markdown);
    // box and text as in Python (conf may differ in the last digit: WASM vs native ORT)
    const bt = (ls: unknown) =>
      (ls as { box: number[]; text: string }[]).map((l) => [l.box, l.text]);
    expect(bt(r.lines)).toEqual(bt(g.lines));
    expect(r.blocks).toEqual(g.blocks);
  }

  await page.getByRole('tab', { name: 'Text' }).click();
  const text = (await page.getByTestId('result-text').textContent())!;
  const want = [1, 2]
    .map((i) =>
      (goldenFinal('multipage-mixed', 'auto', i) as unknown as { lines: { text: string }[] }).lines
        .map((l) => l.text)
        .join('\n'),
    )
    .join('\n\n');
  expect(text).toBe(want);
});
