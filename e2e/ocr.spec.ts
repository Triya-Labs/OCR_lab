import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { controlledBySW, CORE, FIXTURES, goldenFinal, installPacks, openPdf } from './helpers';

test('OCR in the browser equals the Python reference (auto mode)', async ({ page }) => {
  test.setTimeout(240_000);
  page.on('console', (m) => console.log('[browser]', m.type(), m.text()));
  page.on('pageerror', (e) => console.log('[pageerror]', e.message));
  await controlledBySW(page);
  await installPacks(page, CORE);
  await page.getByRole('button', { name: 'Close' }).click();
  await openPdf(page, join(FIXTURES, 'multipage-mixed.pdf'));
  await expect(page.getByTestId('doc')).toHaveText('3 pages');
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(page.getByTestId('ocr-status')).toHaveAttribute('data-status', 'done', {
    timeout: 180_000,
  });
  for (let i = 0; i < 3; i++) {
    const g = goldenFinal('multipage-mixed', 'auto', i);
    await expect(page.getByTestId(`result-md-${i}`)).toHaveText(g.markdown ?? '', {
      useInnerText: false,
    });
  }
});
