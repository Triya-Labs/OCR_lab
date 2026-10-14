// OrtOCR's geometry against the golden data, without the models: the orientation
// input, estimate_skew's angle and the upright page (bit-identical), the adaptive
// second detection pass and the detector boxes in page pixels.

import { describe, expect, it } from 'vitest';
import { sha256 } from '@ocr-lab/golden';
import {
  adaptiveLongSide,
  boxesToPage,
  estimateSkew,
  npArange,
  orientInput,
  rot90,
  rotatePage,
  DESKEW_MIN,
  type DetBox,
} from '../src';
import { ocrRender, renderPage, stepPages, steps, type PageCase, type RunStep } from './helpers';

const pages = stepPages();
const name = (c: PageCase) => `${c.fixture}/${c.config}/p${c.index}`;

describe('npArange', () => {
  it('fills like numpy: start + i * ((start + step) - start)', () => {
    // np.arange(-0.5, 0.5 + 1e-6, 0.1)[5] in numpy 2.5.3
    expect(npArange(-0.5, 0.5 + 1e-6, 0.1)[5]).toBe(-1.1102230246251565e-16);
    expect(npArange(-5, 5 + 1e-6, 0.5)).toHaveLength(21);
  });
});

describe('upright', () => {
  const cases = pages.filter((c) => steps(c.page, 'upright').length);
  it('has pages to test', () => expect(cases.length).toBeGreaterThan(20));
  it.each(cases.map((c) => [name(c), c] as const))(
    '%s: orientation input, skew angle and upright page',
    async (_, c) => {
      const r = ocrRender(c.page);
      let gray = await renderPage(c.fixture, c.index, r.scale);
      const orient = steps<RunStep>(c.page, 'run:orient')[0];
      if (orient) expect(sha256(orientInput(gray))).toBe(orient.inputs.x!.sha256);
      const up = steps<{ k: number; skew: number; shape: number[]; sha256: string }>(
        c.page,
        'upright',
      )[0]!;
      if (up.k) gray = rot90(gray, -up.k);
      const angle = estimateSkew(gray);
      expect(angle).toBe(steps<{ angle: number }>(c.page, 'estimate_skew')[0]!.angle);
      if (Math.abs(angle) >= DESKEW_MIN) gray = rotatePage(gray, angle);
      expect(up.skew).toBe(Math.abs(angle) >= DESKEW_MIN ? angle : 0);
      expect([gray.height, gray.width]).toEqual(up.shape);
      expect(sha256(gray.data)).toBe(up.sha256);
    },
    120_000, // huge-page is 100 megapixels
  );
});

describe('detect', () => {
  const cases = pages.filter((c) => steps(c.page, 'detect').length);
  it.each(cases.map((c) => [name(c), c] as const))('%s: adaptive pass and page boxes', (_, c) => {
    const at = steps<{ long_side: number; scale: number; boxes: DetBox[] }>(c.page, 'detect_at');
    const det = steps<{ shape: [number, number]; boxes: DetBox[] }>(c.page, 'detect')[0]!;
    const ls = adaptiveLongSide(at[0]!.boxes, at[0]!.long_side);
    expect(ls).toBe(at[1]?.long_side ?? null);
    const last = at[at.length - 1]!;
    expect(boxesToPage(last.boxes, last.scale, det.shape[1], det.shape[0])).toEqual(det.boxes);
  });
});
