// The 1.1.2 page geometry against indra-ocr 1.1.2 run directly (make-vectors.py):
// preview, the +-45 degree skew search (uint8 thumbnails, uint8 warpAffine with
// a constant border, int64 row sums), CPython's set order (which orders the
// search's starts), connectedComponentsWithStats(8) and picture_boxes.

import { describe, expect, it } from 'vitest';
import { sha256 } from '@ocr-lab/golden';
import {
  connectedComponents8,
  DESKEW_MIN,
  estimateSkew,
  inkThumb,
  pictureBoxes,
  preview,
  pySetOrder,
  rot90,
  rotatePage,
  rotationMatrix2D,
  rowSharpness,
  warpAffineU8Constant,
} from '../src';
import { renderPage } from './helpers';
import { vectors } from './vectors';

interface PageVec {
  fixture: string;
  index: number;
  dpi: number;
  shape: [number, number];
  preview: [[number, number], string];
  angle: number;
  angle_rot90: [number, number];
  coarse: [[number, number], string];
  row_sharpness: Record<string, number>;
  rotated: string;
}
const v = vectors<{
  pages: PageVec[];
  warps: { angle: number; sha: string; rows: number[] }[];
  noise: number[];
  noise_shape: [number, number];
  sets: [number[], number[]][];
  cc8: { mask: number[]; w: number; h: number; n: number; labels: string; stats: number[][] }[];
  pictures: {
    logit: number[];
    w: number;
    h: number;
    s: number;
    page_hw: [number, number];
    boxes: number[][];
  }[];
}>('v11-geometry.json.gz');

describe('warpAffine uint8, BORDER_CONSTANT', () => {
  const [h, w] = v.noise_shape;
  const src = { width: w, height: h, data: Uint8Array.from(v.noise) };
  it.each(v.warps.map((x) => [x.angle, x] as const))('%s degrees: bit-exact, row sums', (_, c) => {
    const M = rotationMatrix2D(w / 2, h / 2, c.angle, 1.0);
    expect(sha256(warpAffineU8Constant(src, M).data)).toBe(c.sha);
    const rows = new Float64Array(h);
    warpAffineU8Constant(src, M, undefined, rows);
    expect(Array.from(rows)).toEqual(c.rows);
  });
});

describe('set order', () => {
  it('pySetOrder iterates {0.0, a, b} like CPython 3.13', () => {
    for (const [vals, want] of v.sets) expect(pySetOrder(vals)).toEqual(want);
  });
});

describe('preview and estimate_skew', () => {
  it.each(v.pages.map((p) => [`${p.fixture} p${p.index}`, p] as const))(
    '%s',
    async (_, p) => {
      const gray = await renderPage(p.fixture, p.index, p.dpi / 72);
      expect([gray.height, gray.width]).toEqual(p.shape);
      const small = preview(gray);
      expect([small.height, small.width]).toEqual(p.preview[0]);
      expect(sha256(small.data)).toBe(p.preview[1]);
      const coarse = inkThumb(small, 400);
      expect(sha256(coarse.data)).toBe(p.coarse[1]);
      for (const [a, s] of Object.entries(p.row_sharpness))
        expect(rowSharpness(coarse, Number(a))).toBe(s);
      const a = estimateSkew(small);
      expect(a).toBe(p.angle);
      expect(sha256((Math.abs(a) < DESKEW_MIN ? small : rotatePage(small, a)).data)).toBe(
        p.rotated,
      );
      expect([estimateSkew(rot90(small, 1)), estimateSkew(rot90(small, -1))]).toEqual(
        p.angle_rot90,
      );
    },
    120_000,
  );
});

describe('connected components and pictures', () => {
  it('connectedComponents8 matches cv2 (labels and stats)', () => {
    for (const c of v.cc8) {
      const r = connectedComponents8(Uint8Array.from(c.mask), c.w, c.h);
      expect(r.n).toBe(c.n);
      expect(sha256(r.labels)).toBe(c.labels);
      const stats = Array.from({ length: r.n }, (_, l) =>
        Array.from(r.stats.subarray(5 * l, 5 * l + 5)),
      );
      // An empty background (a full mask) has OpenCV's placeholder stats; picture_boxes skips label 0.
      const from = c.stats[0]![4] === 0 ? 1 : 0;
      expect(stats.slice(from)).toEqual(c.stats.slice(from));
    }
  });
  it('pictureBoxes matches picture_boxes', () => {
    for (const c of v.pictures)
      expect(pictureBoxes(Float32Array.from(c.logit), c.w, c.h, c.s, c.page_hw)).toEqual(c.boxes);
  });
});
