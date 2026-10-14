// det_post against the golden data: the detector input from our own page render,
// and the decoded boxes from the recorded detector output.

import { describe, expect, it } from 'vitest';
import { loadArray, sha256 } from '@ocr-lab/golden';
import { decode, pageToInput } from '../src';
import { ocrRender, renderPage, stepPages, steps, type RunStep } from './helpers';

interface DetectAt {
  long_side: number;
  scale: number;
  boxes: number[][];
}

const pages = stepPages();

describe('decode', () => {
  const cases = pages.filter((p) =>
    steps<RunStep>(p.page, 'run:det').some((r) => r.outputs.out!.file),
  );
  it('has recorded detector maps to test with', () => expect(cases.length).toBeGreaterThan(0));
  it.each(cases.map((c) => [`${c.fixture}/${c.config}/p${c.index}`, c] as const))(
    '%s: boxes identical to detect_at',
    (_, c) => {
      const runs = steps<RunStep>(c.page, 'run:det');
      const at = steps<DetectAt>(c.page, 'detect_at');
      expect(runs.length).toBe(at.length);
      runs.forEach((run, k) => {
        const out = loadArray(c.dir, run.outputs.out!);
        const [, , h, w] = out.shape as [number, number, number, number];
        const got = decode(out.data as Float32Array, h, w);
        const want = at[k]!.boxes;
        // Coordinates are exact. The score (unused downstream) goes through numpy's
        // SIMD float32 exp, which is not correctly rounded: last-bit differences.
        expect(got.map((b) => b.slice(0, 4))).toEqual(want.map((b) => b.slice(0, 4)));
        got.forEach((b, i) => expect(b[4]).toBeCloseTo(want[i]![4]!, 6));
      });
    },
  );
});

describe('pageToInput', () => {
  // Pages whose OCR input is the render itself (no turn, no deskew): later stages
  // cover the others once upright() is ported.
  const cases = pages.filter((p) => {
    const up = steps<{ sha256: string }>(p.page, 'upright')[0];
    return steps(p.page, 'detect_at').length > 0 && (!up || up.sha256 === ocrRender(p.page).sha256);
  });
  it.each(cases.map((c) => [`${c.fixture}/${c.config}/p${c.index}`, c] as const))(
    '%s: detector input sha256 matches run:det',
    async (_, c) => {
      const r = ocrRender(c.page);
      const gray = await renderPage(c.fixture, c.index, r.scale);
      expect(sha256(gray.data)).toBe(r.sha256);
      const runs = steps<RunStep>(c.page, 'run:det');
      const at = steps<DetectAt>(c.page, 'detect_at');
      at.forEach((d, k) => {
        const { x, scale } = pageToInput(gray, d.long_side);
        expect(scale).toBe(d.scale);
        expect([1, 1, x.height, x.width]).toEqual(runs[k]!.inputs.x!.shape);
        expect(sha256(x.data)).toBe(runs[k]!.inputs.x!.sha256);
      });
    },
  );
});
