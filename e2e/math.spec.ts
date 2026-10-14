// S9: the math pack in the browser. Installed from local R2 like the others,
// the Math option turns on, and lines with math come out as LaTeX, exactly as
// the Python reference reads them (auto mode: text-layer lines read by MathRec).
// The diagnostics report (Settings) describes that run without its content.
import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { controlledBySW, CORE, FIXTURES, goldenFinal, installPacks, openPdf } from './helpers';

test('the Math option reads math lines as LaTeX', async ({ page }) => {
  test.setTimeout(240_000);
  await controlledBySW(page);
  const math = page.getByLabel('Math', { exact: true });
  await expect(math).toBeDisabled();
  await installPacks(page, [...CORE, 'indra-math@v3.1']);
  await page.getByRole('button', { name: 'Close' }).click();
  await expect(math).toBeEnabled();
  await math.check();
  await openPdf(page, join(FIXTURES, 'math.pdf'));
  await expect(page.getByTestId('doc')).toHaveText('1 pages');
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(page.getByTestId('ocr-status')).toHaveAttribute('data-status', 'done', {
    timeout: 180_000,
  });
  await page.getByRole('tab', { name: 'Markdown' }).click();
  const want = goldenFinal('math', 'auto-math', 0).markdown!;
  expect(want).toContain('$\\boldsymbol');
  await expect(page.getByTestId('result-md-0')).toHaveText(want, { useInnerText: false });

  // The diagnostics report describes the run without its content.
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByText('Show the report').click();
  const report = JSON.parse((await page.getByTestId('diagnostics').textContent())!);
  expect(report.lastRun.options.math).toBe(true);
  expect(report.lastRun.pages).toHaveLength(1);
  expect(JSON.stringify(report)).not.toContain('math.pdf');
  expect(JSON.stringify(report)).not.toContain('Transport model');
});
