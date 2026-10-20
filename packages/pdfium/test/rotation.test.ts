// setRotation against pypdfium2's set_rotation (test/data/rotation.json, from
// make_rotation.py): after each rotation the page's size, page-to-device map,
// grayscale render and text page (codes, boxes) are the reference's, and setting
// the original rotation back restores the page. indra-ocr 1.1 reads a page whose
// /Rotate alone turns its text without the /Rotate (document.py).

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { fixtureBytes, fixtures, sha256 } from '@ocr-lab/golden';
import { PdfiumError, type PdfPage } from '../src';
import { loadPdfium } from './load';

interface Facts {
  rotation: number;
  size: [number, number];
  device: [number, number][];
  render: { shape: number[]; sha256: string };
  chars: number;
  codes: string;
  boxes: string;
}
const data = JSON.parse(readFileSync(new URL('./data/rotation.json', import.meta.url), 'utf8')) as {
  fixtures: Record<
    string,
    { sha256: string; pages: { index: number; rotation: number; set: Facts[] }[] }
  >;
};

function facts(page: PdfPage): Facts {
  const [W, H] = page.size();
  const dev = (x: number, y: number) =>
    page.pageToDevice(0, 0, Math.round(W * 1000), Math.round(H * 1000), 0, x, y);
  const img = page.renderGray(1.0);
  const tp = page.textPage();
  const n = tp.count();
  const codes = new Uint32Array(n);
  const boxes = new Float64Array(4 * n);
  for (let k = 0; k < n; k++) {
    codes[k] = tp.unicode(k);
    boxes.set(tp.charBox(k) ?? [0, 0, 0, 0], 4 * k);
  }
  tp.close();
  return {
    rotation: page.rotation(),
    size: [W, H],
    device: [dev(0, 0), dev(1, 0), dev(0, 1)],
    render: { shape: [img.height, img.width], sha256: sha256(img.data) },
    chars: n,
    codes: sha256(codes),
    boxes: sha256(boxes),
  };
}

describe.each(Object.keys(data.fixtures))('%s', (name) => {
  const want = data.fixtures[name]!;
  it('is the fixture the vectors were made from', () => {
    const fx = fixtures().find((f) => f.name === name)!;
    expect(fx.sha256, 'fixture changed: rerun packages/pdfium/test/make_rotation.py').toBe(
      want.sha256,
    );
  });
  it('setRotation matches pypdfium2 set_rotation at every rotation, and restores', async () => {
    const pdfium = await loadPdfium();
    const doc = pdfium.open(fixtureBytes(name));
    try {
      for (const p of want.pages) {
        const page = doc.page(p.index);
        expect(page.rotation()).toBe(p.rotation);
        const rots = [0, 90, 180, 270, p.rotation];
        p.set.forEach((w, i) => {
          page.setRotation(rots[i]!);
          expect(facts(page), `page ${p.index} at ${rots[i]}`).toEqual(w);
        });
        page.close();
        // the change lives in the open document: a page loaded again sees it
        const again = doc.page(p.index);
        expect(again.rotation()).toBe(p.rotation);
        again.close();
      }
    } finally {
      doc.close();
    }
  }, 60_000);
});

describe('setRotation', () => {
  it('reaches pages loaded later from the same document, not the bytes', async () => {
    const pdfium = await loadPdfium();
    const bytes = fixtureBytes('digital-article');
    const doc = pdfium.open(bytes);
    const page = doc.page(0);
    const [w, h] = page.size();
    page.setRotation(90);
    expect(page.size()).toEqual([h, w]);
    page.close();
    const again = doc.page(0);
    expect(again.rotation()).toBe(90);
    again.setRotation(0);
    doc.close();
    const fresh = pdfium.open(bytes);
    expect(fresh.page(0).rotation()).toBe(0);
    fresh.close();
  });
  it('refuses rotations that are not quarter turns', async () => {
    const pdfium = await loadPdfium();
    const doc = pdfium.open(fixtureBytes('digital-article'));
    const page = doc.page(0);
    expect(() => page.setRotation(45)).toThrowError(PdfiumError);
    expect(page.rotation()).toBe(0);
    doc.close();
  });
});
