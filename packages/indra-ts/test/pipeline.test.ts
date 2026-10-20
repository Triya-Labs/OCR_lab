// OrtOCR's page geometry against the golden data (indra-ocr 1.1.2), without the
// models: the preview, the +-45 degree skew search on it, the orientation
// input (the preview straightened), the turned and straightened page (with
// the angle measured again on the turned preview after a quarter turn or a
// VERTICAL turn), the adaptive second detection pass and the detector boxes in
// page pixels. Everything bit-identical.

import { describe, expect, it } from 'vitest';
import { sha256 } from '@ocr-lab/golden';
import {
  adaptiveLongSide,
  boxesToPage,
  DESKEW_MIN,
  estimateSkew,
  npArange,
  orientInput,
  OrtOCR,
  preview,
  rot90,
  rotatePage,
  Vocab,
  VERTICAL,
  type DetBox,
  type GrayU8,
  type OcrMeta,
  type OcrSession,
} from '../src';
import { renderPage, stepPages, steps, type PageCase, type RunStep } from './helpers';

const pages = stepPages();
const name = (c: PageCase) => `${c.fixture}/${c.config}/p${c.index}`;

interface Img {
  shape: [number, number];
  sha256: string;
}

describe('npArange', () => {
  it('fills like numpy: start + i * ((start + step) - start)', () => {
    // np.arange(-0.5, 0.5 + 1e-6, 0.1)[5] in numpy 2.5.3
    expect(npArange(-0.5, 0.5 + 1e-6, 0.1)[5]).toBe(-1.1102230246251565e-16);
    expect(npArange(-45, 45 + 1e-6, 2.0)).toHaveLength(46);
  });
});

// A model-free OrtOCR: turn() needs none.
const ocr = new OrtOCR(
  { det: null as unknown as OcrSession, rec: { outputNames: [], run: async () => ({}) } },
  { det_long_side: 1024, rec_height: 32, vocab: '' } as unknown as OcrMeta,
  { vocab: new Vocab([]) },
);

describe('preview, estimate_skew, orientation input, turn', () => {
  const cases = pages.filter((c) => steps(c.page, 'turn').length);
  it('has pages to test', () => expect(cases.length).toBeGreaterThan(30));
  it.each(cases.map((c) => [name(c), c] as const))(
    '%s',
    async (_, c) => {
      const all = c.page.steps!;
      const at = all.findIndex((s) => s.step === 'preview');
      const render = all
        .slice(0, at)
        .reverse()
        .find((s) => s.step === 'render') as unknown as {
        scale: number;
        sha256: string;
        rotation: number;
      };
      const gray: GrayU8 = await renderPage(c.fixture, c.index, render.scale);
      if (sha256(gray.data) !== render.sha256) return; // rendered with another /Rotate (document.ts)
      const pv = all[at] as unknown as { side: number; shape: [number, number]; sha256: string };
      const small = preview(gray, pv.side);
      expect([small.height, small.width]).toEqual(pv.shape);
      expect(sha256(small.data)).toBe(pv.sha256);
      const skews = steps<{ side: number; input: Img; angle: number }>(c.page, 'estimate_skew');
      expect(skews[0]!.input.sha256).toBe(pv.sha256);
      const a = estimateSkew(small, skews[0]!.side);
      expect(a).toBe(skews[0]!.angle);
      const probs = steps<{ input: Img }>(c.page, 'orientation_probs')[0];
      const straight = Math.abs(a) >= DESKEW_MIN ? rotatePage(small, a) : small;
      if (probs) {
        expect(sha256(straight.data)).toBe(probs.input.sha256);
        const run = steps<RunStep>(c.page, 'run:orient')[0]!;
        expect(sha256(orientInput(straight))).toBe(run.inputs.x!.sha256);
      }
      const t = steps<{
        k: number;
        angle_in: number;
        preview: boolean;
        skew: number;
        shape: [number, number];
        sha256: string;
      }>(c.page, 'turn')[0]!;
      expect(t.angle_in).toBe(a);
      if (t.k === 1 || t.k === 3 || t.k === VERTICAL) {
        // measured again on the turned preview
        const q = t.k === VERTICAL ? 1 : -t.k;
        const turned = rot90(small, q);
        expect(sha256(turned.data)).toBe(skews[1]!.input.sha256);
      }
      const out = ocr.turn(gray, t.k, a, t.preview ? small : null);
      expect(out.skew).toBe(t.skew);
      expect([out.gray.height, out.gray.width]).toEqual(t.shape);
      expect(sha256(out.gray.data)).toBe(t.sha256);
    },
    120_000, // huge-page is 100 megapixels
  );
});

describe('detect', () => {
  const cases = pages.filter((c) => steps(c.page, 'detect').length);
  it.each(cases.map((c) => [name(c), c] as const))('%s: adaptive pass and page boxes', (_, c) => {
    const at = steps<{ long_side: number; scale: number; boxes: DetBox[] }>(c.page, 'detect_at');
    const dets = steps<{ shape: [number, number]; boxes: DetBox[] }>(c.page, 'detect');
    // one detect per detect_at pair (the adaptive pass adds the second)
    let k = 0;
    for (const det of dets) {
      const first = at[k]!;
      const ls = adaptiveLongSide(first.boxes, first.long_side);
      const second = ls !== null ? at[k + 1]! : null;
      if (second) expect(second.long_side).toBe(ls);
      const last = second ?? first;
      k += second ? 2 : 1;
      expect(boxesToPage(last.boxes, last.scale, det.shape[1], det.shape[0])).toEqual(det.boxes);
    }
    expect(k).toBe(at.length);
  });
});
