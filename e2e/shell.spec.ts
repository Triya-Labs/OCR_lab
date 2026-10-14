import { expect, test, type Page } from '@playwright/test';

async function controlledBySW(page: Page) {
  await page.goto('/');
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.reload();
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
}

test('serves the shell cross-origin isolated (WASM threads possible)', async ({ page }) => {
  const res = await page.goto('/');
  expect(res?.headers()['cross-origin-opener-policy']).toBe('same-origin');
  expect(res?.headers()['cross-origin-embedder-policy']).toBe('require-corp');
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
  expect(await page.evaluate(() => typeof SharedArrayBuffer)).toBe('function');
  await expect(page.getByText('OCR Lab', { exact: true })).toBeVisible();
  await expect(page.getByTestId('isolation')).toContainText('cross-origin isolated');
});

test('exposes the pack manifest and refuses unknown files', async ({ request }) => {
  const m = await request.get('/packs/manifest.json');
  expect(m.ok()).toBe(true);
  const body = (await m.json()) as { packs: { id: string }[] };
  expect(body.packs.map((p) => p.id)).toContain('indra-core@v3.1');
  expect((await request.get('/packs/indra/v3.1/not-a-model.onnx')).status()).toBe(404);
});

test('reloads offline once the service worker is installed', async ({ page, context }) => {
  await controlledBySW(page);
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByText('OCR Lab', { exact: true })).toBeVisible();
  await expect(page.getByTestId('shell')).toHaveText('app shell cached');
  await page.goto('/#/about');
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
  await page.dispatchEvent('.viewer', 'drop', { dataTransfer: dt });
  await expect(page.getByText('paper.pdf', { exact: true })).toBeVisible();
  expect(uploads).toEqual([]);
});

test.describe('model packs (network: pulls from Hugging Face into local R2)', () => {
  test.skip(!process.env.E2E_NETWORK, 'set E2E_NETWORK=1 to run');

  test('installs the core pack, verifies it, and serves it offline', async ({ page, context }) => {
    await controlledBySW(page);
    await page.getByRole('button', { name: 'Make available offline' }).click();
    const core = page.getByTestId('pack-indra-core@v3.1');
    await core.getByRole('button', { name: 'Download' }).click();
    await expect(core.getByText('installed')).toBeVisible({ timeout: 90_000 });
    await page.getByRole('button', { name: 'Close' }).click();
    // The runtime packs (ONNX Runtime, PDFium) are still missing: not offline-ready yet.
    await expect(page.getByRole('button', { name: '○ Not offline-ready' })).toBeVisible();

    await context.setOffline(true);
    await page.reload();
    const sizes = await page.evaluate(async () => {
      const out: Record<string, number> = {};
      for (const f of ['det.onnx', 'rec.onnx', 'order.onnx', 'orient.onnx', 'meta.json']) {
        const r = await fetch(`/packs/indra/v3.1/${f}`);
        out[f] = (await r.arrayBuffer()).byteLength;
      }
      return out;
    });
    expect(sizes).toEqual({
      'det.onnx': 389948,
      'rec.onnx': 4977797,
      'order.onnx': 2973138,
      'orient.onnx': 371414,
      'meta.json': 139429,
    });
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
