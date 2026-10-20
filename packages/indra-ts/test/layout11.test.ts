// order_post / layout_post / tidy_lines of indra-ocr 1.1.2 against the package
// run directly (make-vectors.py): xycut_blocks, line_features with East Asian
// widths and CJK sentence ends, tidy_lines, page_markdown with pictures.

import { describe, expect, it } from 'vitest';
import { sha256 } from '@ocr-lab/golden';
import { lineFeatures, pageMarkdown, tidyLines, xycutBlocks, type AnyRecLine } from '../src';
import { vectors } from './vectors';

const v = vectors<{
  xycut: { boxes: number[][]; blocks: number[][]; min_gap: number }[];
  features: { boxes: number[][]; texts: string[]; sha: string; feats: number[] }[];
  tidy: {
    input: { boxes: number[][]; rec: AnyRecLine[] };
    rtl: boolean;
    space: number | null;
    boxes: number[][];
    rec: AnyRecLine[];
  }[];
  markdown: {
    boxes: number[][];
    texts: string[];
    order: number[];
    cls: number[];
    same: number[];
    pictures: number[][];
    furniture: boolean;
    markdown: string;
  }[];
}>('v11-layout.json.gz');

describe('order_post 1.1', () => {
  it('xycutBlocks', () => {
    // np.argsort is unstable: boxes with the same corner (exact duplicates) may
    // come in either order; the rest is exact.
    const dup = (bs: number[][]) => new Set(bs.map((b) => `${b[0]},${b[1]}`)).size < bs.length;
    let n = 0;
    for (const c of v.xycut) {
      const got = xycutBlocks(c.boxes, c.min_gap);
      if (dup(c.boxes)) {
        expect(got.map((b) => b.slice().sort((x, y) => x - y))).toEqual(
          c.blocks.map((b) => b.slice().sort((x, y) => x - y)),
        );
      } else {
        expect(got).toEqual(c.blocks);
        n++;
      }
    }
    expect(n).toBeGreaterThan(200);
  });
  it('lineFeatures: display length and CJK sentence ends', () => {
    for (const c of v.features) {
      const f = lineFeatures(c.boxes, [1000, 1400], c.texts);
      expect(Array.from(f)).toEqual(c.feats);
      expect(sha256(f)).toBe(c.sha);
    }
  });
});

describe('tidy_lines', () => {
  it('drops leader lines and joins lone list markers like Python', () => {
    let joined = 0;
    for (const c of v.tidy) {
      const boxes = c.input.boxes.map((b) => b.slice());
      const [ob, orec] = tidyLines(boxes, c.input.rec, c.rtl, c.space);
      expect(ob).toEqual(c.boxes);
      expect(orec).toEqual(c.rec);
      if (orec.length < c.input.rec.length) joined++;
    }
    expect(joined).toBeGreaterThan(50);
  });
});

describe('page_markdown with pictures', () => {
  it('slots picture references like Python', () => {
    let withPics = 0;
    for (const c of v.markdown) {
      const md = pageMarkdown(
        c.boxes,
        c.texts,
        c.order,
        Float32Array.from(c.cls),
        Float32Array.from(c.same),
        c.furniture,
        null,
        null,
        undefined,
        c.pictures.length ? c.pictures : null,
      );
      expect(md).toBe(c.markdown);
      if (c.markdown.includes('picture-')) withPics++;
    }
    expect(withPics).toBeGreaterThan(20);
  });
});
