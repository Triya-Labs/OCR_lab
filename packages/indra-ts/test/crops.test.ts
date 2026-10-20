// rec_preproc 1.1.2 against indra-ocr run directly (make-vectors.py):
// is_dark_line (histogram percentiles with numpy's lerp), the line crops read
// inverted when light on dark, and rec.onnx's tall window (window = 3).

import { describe, expect, it } from 'vitest';
import { sha256 } from '@ocr-lab/golden';
import { cropLine, cropLines, isDarkLine, lineDarkness, percentilesU8 } from '../src';
import { renderPage } from './helpers';
import { vectors } from './vectors';

const v = vectors<{
  pages: {
    fixture: string;
    boxes: number[][];
    dark: boolean[];
    pct: number[][];
    crop1: [number, string][];
    crop3: [number, number, string][];
  }[];
  gray: number[][];
  synthetic: { box: number[]; dark: boolean; crop1: string; crop3: string; crop3w: number }[];
  percentiles: { a: number[]; p: number[]; np: number[] }[];
}>('v11-crops.json.gz');

const hist = (a: number[]) => {
  const h = new Float64Array(256);
  for (const x of a) h[x]!++;
  return h;
};

describe('percentiles', () => {
  it('match _percentiles and np.percentile (linear)', () => {
    for (const c of v.percentiles) {
      const got = percentilesU8(hist(c.a), c.a.length);
      expect(got).toEqual(c.p);
      expect(got).toEqual(c.np);
    }
  });
});

describe('line crops', () => {
  it('has dark lines to test', () => expect(v.pages.some((p) => p.dark.some(Boolean))).toBe(true));
  it.each(v.pages.map((p) => [p.fixture, p] as const))(
    '%s: darkness, window-1 and tall crops',
    async (_, p) => {
      const gray = await renderPage(p.fixture, 0, 200 / 72);
      const dark = lineDarkness(gray, p.boxes);
      expect(dark).toEqual(p.dark);
      const c1 = cropLines(gray, p.boxes, 32);
      expect(c1.map((c) => [c.width, sha256(c.data)])).toEqual(p.crop1);
      const c3 = cropLines(gray, p.boxes, 32, { window: 3, dark });
      expect(c3.map((c) => [c.width, c.height, sha256(c.data)])).toEqual(p.crop3);
    },
    60_000,
  );
  it('odd boxes on a synthetic page', () => {
    const H = v.gray.length;
    const W = v.gray[0]!.length;
    const gray = { width: W, height: H, data: Uint8Array.from(v.gray.flat()) };
    for (const c of v.synthetic) {
      const box = c.box.map(Math.fround);
      expect(isDarkLine(gray, box)).toBe(c.dark);
      expect(sha256(cropLine(gray, box, 32).data)).toBe(c.crop1);
      const t = cropLine(gray, box, 32, { window: 3 });
      expect([t.width, sha256(t.data)]).toEqual([c.crop3w, c.crop3]);
    }
  });
});
