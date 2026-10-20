// det_post against the golden data: the detector input from our own page render,
// and the decoded boxes from the recorded detector output.

import { describe, expect, it } from 'vitest';
import { loadArray, sha256 } from '@ocr-lab/golden';
import { decode, pageToInput, rot90 } from '../src';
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
        expect(got).toEqual(at[k]!.boxes);
      });
    },
  );
});

let compared = 0;
describe('pageToInput', () => {
  // Pages whose detector input is the render itself (no turn, no deskew; one
  // detection): pipeline.test.ts checks the turned pages bit for bit.
  const cases = pages.filter((p) => {
    const t = steps<{ sha256: string }>(p.page, 'turn')[0];
    return (
      steps(p.page, 'detect').length === 1 &&
      steps(p.page, 'detect_at').length > 0 &&
      (!t || t.sha256 === ocrRender(p.page).sha256)
    );
  });
  it.each(cases.map((c) => [`${c.fixture}/${c.config}/p${c.index}`, c] as const))(
    '%s: detector input sha256 matches run:det',
    async (_, c) => {
      const r = ocrRender(c.page);
      const render = await renderPage(c.fixture, c.index, r.scale);
      // (a page document.py rendered without its /Rotate: document.ts's tests)
      if (sha256(render.data) !== r.sha256) return;
      const runs = steps<RunStep>(c.page, 'run:det');
      const at = steps<DetectAt>(c.page, 'detect_at');
      // a text-layer page is detected in its frame (the render turned by quarter turns)
      const gray = [0, -1, 1, 2]
        .map((q) => (q ? rot90(render, q) : render))
        .find((g) => sha256(pageToInput(g, at[0]!.long_side).x.data) === runs[0]!.inputs.x!.sha256);
      expect(gray).toBeDefined();
      if (!gray) return;
      compared++;
      at.forEach((d, k) => {
        const { x, scale } = pageToInput(gray, d.long_side);
        expect(scale).toBe(d.scale);
        expect([1, 1, x.height, x.width]).toEqual(runs[k]!.inputs.x!.shape);
        expect(sha256(x.data)).toBe(runs[k]!.inputs.x!.sha256);
      });
    },
    60_000, // huge-page is 100 megapixels
  );
  it('compared most pages', () => expect(compared).toBeGreaterThan(60));
});
