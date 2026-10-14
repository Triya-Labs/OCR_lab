// The editing and geometry calls the searchable PDF uses (packages/formats tests
// the text layer itself): device → page map, bounded text, save.
import { describe, expect, it } from 'vitest';
import { fixtureBytes } from '@ocr-lab/golden';
import { loadPdfium } from './load';

describe('editing support', () => {
  it('maps device pixels to page space as FPDF_PageToDevice maps them back (/Rotate pages too)', async () => {
    const pdfium = await loadPdfium();
    const doc = pdfium.open(fixtureBytes('digital-rotated'));
    for (let i = 0; i < doc.pageCount; i++) {
      const page = doc.page(i);
      const [W, H] = page.size();
      const w = Math.ceil(W * 2);
      const h = Math.ceil(H * 2);
      const [a, b, c, d, e, f] = page.deviceToPageMatrix(w, h);
      for (const [x, y] of [
        [0, 0],
        [w, 0],
        [17, 301],
        [w - 5, h - 9],
      ] as const) {
        const px = a * x + c * y + e;
        const py = b * x + d * y + f;
        expect(page.pageToDevice(0, 0, w, h, 0, px, py)).toEqual([x, y]);
      }
      page.close();
    }
    doc.close();
  });

  it('reads the text inside a rectangle and saves a copy that reopens', async () => {
    const pdfium = await loadPdfium();
    const doc = pdfium.open(fixtureBytes('digital-article'));
    const page = doc.page(0);
    const tp = page.textPage();
    const [W, H] = page.size();
    expect(tp.boundedText(0, H, W, 0).replace(/\s+/g, ' ')).toContain('Small tidal deltas');
    expect(tp.boundedText(0, 2, 2, 0)).toBe('');
    page.close();
    const copy = pdfium.open(doc.save());
    expect(copy.pageCount).toBe(doc.pageCount);
    copy.close();
    doc.close();
  });
});
