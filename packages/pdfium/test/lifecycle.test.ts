import { describe, expect, it } from 'vitest';
import { fixtureBytes, sha256 } from '@ocr-lab/golden';
import { PdfiumError } from '../src';
import { loadPdfium } from './load';

describe('errors', () => {
  it('reports a missing or wrong password as a password error', async () => {
    const pdfium = await loadPdfium();
    for (const pw of [undefined, 'wrong']) {
      try {
        pdfium.open(fixtureBytes('encrypted'), pw);
        expect.unreachable();
      } catch (e) {
        expect(e).toBeInstanceOf(PdfiumError);
        expect((e as PdfiumError).code).toBe('password');
      }
    }
    pdfium.open(fixtureBytes('encrypted'), 'lab-password').close();
  });

  it('reports bytes that are not a PDF as a format error', async () => {
    const pdfium = await loadPdfium();
    expect(() => pdfium.open(new TextEncoder().encode('not a pdf at all'))).toThrowError(
      expect.objectContaining({ code: 'format' }),
    );
    expect(() => pdfium.open(new Uint8Array(0))).toThrowError(PdfiumError);
  });

  it('refuses closed handles and out-of-range pages', async () => {
    const pdfium = await loadPdfium();
    const doc = pdfium.open(fixtureBytes('digital-article'));
    expect(() => doc.page(5)).toThrowError(expect.objectContaining({ code: 'page' }));
    const page = doc.page(0);
    doc.close();
    expect(() => page.size()).toThrowError(PdfiumError);
    expect(() => doc.pageCount).toThrowError(PdfiumError);
  });
});

describe('memory', () => {
  it('closing a document closes its pages and text pages', async () => {
    const pdfium = await loadPdfium();
    const doc = pdfium.open(fixtureBytes('digital-two-column'));
    doc.page(0).textPage();
    doc.page(1);
    expect(doc.openPages).toBe(2);
    doc.close();
    expect(doc.openPages).toBe(0);
  });

  it('does not grow the WASM heap over repeated open/render/close cycles', async () => {
    const pdfium = await loadPdfium();
    const cycle = () => {
      const doc = pdfium.open(fixtureBytes('scan-article'));
      const page = doc.page(0);
      page.renderGray(200 / 72);
      const tp = page.textPage();
      tp.charBox(0);
      doc.close();
    };
    for (let i = 0; i < 3; i++) cycle(); // let the heap reach its working size
    const before = pdfium.heap().HEAPU8.length;
    for (let i = 0; i < 25; i++) cycle();
    expect(pdfium.heap().HEAPU8.length).toBe(before);
  });
});

describe('merge', () => {
  it('builds a PDF from pages of other documents; the pages render identically', async () => {
    const pdfium = await loadPdfium();
    const a = pdfium.open(fixtureBytes('multipage-mixed'));
    const b = pdfium.open(fixtureBytes('digital-article'));
    const bytes = pdfium.merge([
      { doc: a, index: 2 },
      { doc: b, index: 0 },
      { doc: a, index: 0 },
    ]);
    const merged = pdfium.open(bytes);
    try {
      expect(merged.pageCount).toBe(3);
      const render = (d: typeof a, i: number) => {
        const p = d.page(i);
        const g = p.renderGray(1);
        p.close();
        return sha256(g.data);
      };
      expect(render(merged, 0)).toBe(render(a, 2));
      expect(render(merged, 1)).toBe(render(b, 0));
      expect(render(merged, 2)).toBe(render(a, 0));
    } finally {
      merged.close();
      a.close();
      b.close();
    }
  });
});
