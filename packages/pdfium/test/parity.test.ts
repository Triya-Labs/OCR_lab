// The wrapper against pypdfium2 (golden/_pdfium, tools/reference/pdfium_dump.py):
// same page sizes, rotations, page-to-device affine, text-page chars (codes,
// angles, boxes), object walk, and bit-identical grayscale renders; for a page
// with a /Rotate, the same again after setRotation(0) (the `rotation0` block:
// indra-ocr 1.1 reads a page whose /Rotate alone turns its text without it).

import { describe, expect, it } from 'vitest';
import {
  fixtureBytes,
  fixtures,
  loadArray,
  pdfiumGolden,
  sha256,
  type PdfiumGoldenPage,
} from '@ocr-lab/golden';
import type { PdfPage } from '../src';
import { loadPdfium } from './load';

type Facts = Omit<PdfiumGoldenPage, 'index'>;
type GoldenPage = PdfiumGoldenPage & { rotation0?: Facts };

/** indra_ocr.textlayer._device_affine, via the wrapper (W*S is integral for every fixture). */
function deviceAffine(page: PdfPage): number[][] {
  const [W, H] = page.size();
  const S = 1000;
  const dev = (x: number, y: number) =>
    page.pageToDevice(0, 0, Math.round(W * S), Math.round(H * S), 0, x, y).map((v) => v / S);
  const o = dev(0, 0),
    ex = dev(1, 0),
    ey = dev(0, 1);
  return [
    [ex[0]! - o[0]!, ey[0]! - o[0]!, o[0]!],
    [ex[1]! - o[1]!, ey[1]! - o[1]!, o[1]!],
  ];
}

/** Page facts, text page and object walk as pypdfium2 reported them. */
function checkFacts(page: PdfPage, g: Facts, dir: string, at: string): void {
  expect(page.size(), `${at} size`).toEqual(g.size);
  expect(page.rotation(), `${at} rotation`).toBe(g.rotation);
  expect(deviceAffine(page), `${at} affine`).toEqual(g.affine);

  const tp = page.textPage();
  expect(tp.count(), `${at} chars`).toBe(g.chars);
  const codes = loadArray(dir, g.codes).data as Uint32Array;
  const angles = loadArray(dir, g.angles).data as Float32Array;
  const boxes = loadArray(dir, g.boxes).data as Float64Array;
  const ok = loadArray(dir, g.box_ok).data as Uint8Array;
  for (let k = 0; k < g.chars; k++) {
    expect(tp.unicode(k), `${at} char ${k}`).toBe(codes[k]);
    expect(Math.fround(tp.angle(k)), `${at} char ${k}`).toBe(angles[k]);
    const b = tp.charBox(k);
    expect(b !== null, `${at} char ${k}`).toBe(ok[k] === 1);
    if (b)
      expect(b, `${at} char ${k}`).toEqual([
        boxes[4 * k],
        boxes[4 * k + 1],
        boxes[4 * k + 2],
        boxes[4 * k + 3],
      ]);
  }
  tp.close();

  const objects = [...page.objects(4)].map((o) => [o.type, o.level, o.textRenderMode]);
  expect(objects, `${at} objects`).toEqual(g.objects);
}

function checkRenders(page: PdfPage, g: Facts, at: string): void {
  for (const r of g.renders) {
    const img = page.renderGray(r.scale);
    expect([img.height, img.width], `${at} @${r.scale}`).toEqual(r.shape);
    expect(sha256(img.data), `${at} @${r.scale}`).toBe(r.sha256);
  }
}

describe.each(fixtures().map((f) => f.name))('%s', (name) => {
  const golden = pdfiumGolden(name);
  const pages = golden.pages as GoldenPage[];

  it('matches pypdfium2 page facts, text page and object walk', async () => {
    const pdfium = await loadPdfium();
    const doc = pdfium.open(fixtureBytes(name), golden.password);
    try {
      expect(doc.pageCount).toBe(pages.length);
      for (const g of pages) {
        const page = doc.page(g.index);
        checkFacts(page, g, golden.dir, `page ${g.index}`);
        if (g.rotation0) {
          page.setRotation(0);
          checkFacts(page, g.rotation0, golden.dir, `page ${g.index} at rotation 0`);
          page.setRotation(g.rotation);
        }
        page.close();
      }
    } finally {
      doc.close();
    }
  });

  it('renders bit-identical grayscale pages at every golden scale', async () => {
    const pdfium = await loadPdfium();
    const doc = pdfium.open(fixtureBytes(name), golden.password);
    try {
      for (const g of pages) {
        const page = doc.page(g.index);
        checkRenders(page, g, `page ${g.index}`);
        if (g.rotation0) {
          page.setRotation(0);
          checkRenders(page, g.rotation0, `page ${g.index} at rotation 0`);
          page.setRotation(g.rotation);
        }
        page.close();
      }
    } finally {
      doc.close();
    }
  }, 120_000);

  it.runIf(pages.some((g) => g.rotation !== 0))(
    'records the page at rotation 0 for every page with a /Rotate',
    () => {
      for (const g of pages) if (g.rotation) expect(g.rotation0, `page ${g.index}`).toBeDefined();
    },
  );
});
