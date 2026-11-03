import { expect, test } from '@playwright/test';
import { closeSettings, controlledBySW, openSettings } from './helpers';

test('serves the shell cross-origin isolated (WASM threads possible)', async ({ page }) => {
  const res = await page.goto('/');
  expect(res?.headers()['cross-origin-opener-policy']).toBe('same-origin');
  expect(res?.headers()['cross-origin-embedder-policy']).toBe('require-corp');
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
  expect(await page.evaluate(() => typeof SharedArrayBuffer)).toBe('function');
  await expect(page.getByText('OCR Lab', { exact: true })).toBeVisible();
});

test('the shell: light theme by default, a home link, and a prefilled problem report', async ({
  page,
}) => {
  await page.goto('/');
  expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe('light');
  await expect(page.getByRole('link', { name: /Open Engineering Tools/ }).first()).toHaveAttribute(
    'href',
    'https://www.openengtools.com',
  );
  const [popup] = await Promise.all([
    page.waitForEvent('popup'),
    page.getByRole('link', { name: 'Report a problem' }).click(),
  ]);
  const url = new URL(popup.url());
  expect(url.origin + url.pathname).toBe('https://github.com/shubhs650/OCR_lab/issues/new');
  const body = url.searchParams.get('body')!;
  expect(body).toContain('Diagnostics (no document content)');
  expect(body).toContain('"report": "ocr-lab diagnostics"');
  await popup.close();
});

test('Settings is a modal dialog: focus moves in, Escape closes it and focus returns', async ({
  page,
}) => {
  await page.goto('/');
  const opener = page.getByRole('button', { name: 'Settings' });
  await opener.click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await expect(dialog).toBeVisible();
  expect(await dialog.evaluate((d) => d.contains(document.activeElement))).toBe(true);
  for (let i = 0; i < 60; i++) await page.keyboard.press('Tab');
  expect(await dialog.evaluate((d) => d.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
});

test('exposes the pack manifest and refuses unknown files', async ({ request }) => {
  const m = await request.get('/packs/manifest.json');
  expect(m.ok()).toBe(true);
  const body = (await m.json()) as { packs: { id: string }[] };
  expect(body.packs.map((p) => p.id)).toContain('indra-core@v1.1');
  expect(body.packs.map((p) => p.id)).toContain('tess-hin@4.0.0');
  expect((await request.get('/packs/indra/v3.1/not-a-model.onnx')).status()).toBe(404);
  // Runtimes and Tesseract data come from R2 too, with their types.
  const wasm = await request.head('/packs/pdfium@2.15.1/pdfium.wasm');
  expect(wasm.headers()['content-type']).toBe('application/wasm');
  const js = await request.head('/packs/tesseract@7.0.0/worker.min.js');
  expect(js.headers()['content-type']).toBe('text/javascript');
});

test('reloads offline once the service worker is installed', async ({ page, context }) => {
  await controlledBySW(page);
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByText('OCR Lab', { exact: true })).toBeVisible();
  await expect(page.getByTestId('shell')).toHaveText('app shell cached');
  await page.goto('/#/about');
  await expect(page.getByRole('heading', { name: 'About OCR Lab' })).toBeVisible();
  // The model license's use restrictions stay on the About page, folded away.
  await page.getByText('Licence details').click();
  await expect(
    page.getByRole('heading', { name: 'Use restrictions (Attachment A of the model license)' }),
  ).toBeVisible();
});

test('accepts a PDF by drag and drop without uploading it', async ({ page }) => {
  await page.goto('/');
  const uploads: string[] = [];
  page.on('request', (r) => {
    if (r.method() !== 'GET') uploads.push(r.url());
  });
  const dt = await page.evaluateHandle(() => {
    const d = new DataTransfer();
    d.items.add(new File(['%PDF-1.7 test'], 'paper.pdf', { type: 'application/pdf' }));
    return d;
  });
  await page.dispatchEvent('[data-testid="dropzone"]', 'drop', { dataTransfer: dt });
  await expect(page.getByText('paper.pdf', { exact: true }).first()).toBeVisible();
  expect(uploads).toEqual([]);
});

test('the drop overlay goes away after a PDF is dropped on the dropzone', async ({ page }) => {
  await page.goto('/');
  const dt = await page.evaluateHandle(() => {
    const d = new DataTransfer();
    d.items.add(new File(['%PDF-1.7 test'], 'paper.pdf', { type: 'application/pdf' }));
    return d;
  });
  await page.dispatchEvent('[data-testid="dropzone"]', 'dragover', { dataTransfer: dt });
  await expect(page.locator('.drop-overlay')).toBeVisible();
  // The dropzone handles the drop and stops its propagation.
  await page.dispatchEvent('[data-testid="dropzone"]', 'drop', { dataTransfer: dt });
  await expect(page.getByText('paper.pdf', { exact: true }).first()).toBeVisible();
  await expect(page.locator('.drop-overlay')).toHaveCount(0);
});

test('the drop overlay goes away when a drag stops without a dragleave', async ({ page }) => {
  await page.goto('/');
  const dt = await page.evaluateHandle(() => {
    const d = new DataTransfer();
    d.items.add(new File(['%PDF-1.7 test'], 'paper.pdf', { type: 'application/pdf' }));
    return d;
  });
  await page.dispatchEvent('main', 'dragover', { dataTransfer: dt });
  await expect(page.locator('.drop-overlay')).toBeVisible();
  await expect(page.locator('.drop-overlay')).toHaveCount(0, { timeout: 2000 });
});

test('installs the core pack from R2, verifies it, and serves it offline', async ({
  page,
  context,
}) => {
  test.setTimeout(180_000);
  await controlledBySW(page);
  await openSettings(page);
  const core = page.getByTestId('starter-indra');
  await core.getByRole('button', { name: 'Download' }).click();
  await expect(core.getByText('installed')).toBeVisible({ timeout: 120_000 });
  await closeSettings(page);
  await expect(page.getByTestId('offline-ready')).toBeVisible();

  await context.setOffline(true);
  await page.reload();
  const sizes = await page.evaluate(async () => {
    const out: Record<string, number> = {};
    for (const f of ['det.onnx', 'rec.onnx', 'script.onnx', 'lm.npz', 'meta.json']) {
      const r = await fetch(`/packs/indra/v1.1/${f}`);
      out[f] = (await r.arrayBuffer()).byteLength;
    }
    return out;
  });
  expect(sizes).toEqual({
    'det.onnx': 389948,
    'rec.onnx': 5042161,
    'script.onnx': 191630,
    'lm.npz': 15695957,
    'meta.json': 211869,
  });
});

test('without a service worker, /share only redirects back to the app', async ({ request }) => {
  const res = await request.post('/share', {
    multipart: {
      file: { name: 'a.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-') },
    },
    maxRedirects: 0,
  });
  expect(res.status()).toBe(303);
  expect(res.headers()['location']).toBe('/?share=unavailable');
  expect(res.headers()['cross-origin-embedder-policy']).toBe('require-corp');
});
