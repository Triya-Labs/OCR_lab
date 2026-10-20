// textlayer against the golden `textlayer` steps: on each fixture page opened
// with packages/pdfium, every read_text_layer call document.py made (the check
// render; the page turned upright, read without its /Rotate, or read as a
// vertical page) is replayed with the same inputs, and the verdict, reason,
// stats, every run (characters, boxes, quarter turn, content position) and the
// sideways runs must be identical.

import { describe, expect, it } from 'vitest';
import { fixtureBytes, fixtures } from '@ocr-lab/golden';
import {
  badCharCount,
  codePoint,
  extractRuns,
  pageTurn,
  quarterOf,
  turnFrame,
  verticalLayout,
  visualRtlFrac,
  type PageLike,
  type TextLine,
} from '../src';
import { loadPdfium, stepPages, steps, type PageCase } from './helpers';
import { replay, type TextLayerStep } from './textlayer-replay';

// The same page recorded under several configs: once per distinct call sequence
// (the calls after the first depend on the models only through the text page's
// script check).
const seen = new Set<string>();
const cases = stepPages().filter((c) => {
  const tl = steps<TextLayerStep>(c.page, 'textlayer');
  const key = `${c.fixture}/${c.index}/${JSON.stringify(tl)}`;
  if (!tl.length || seen.has(key)) return false;
  seen.add(key);
  return true;
});
const name = (c: PageCase) => `${c.fixture}/${c.config}/p${c.index}`;

describe('readTextLayer', () => {
  it('has pages to test', () => expect(cases.length).toBeGreaterThan(20));
  it.each(cases.map((c) => [name(c), c] as const))('%s', async (where, c) => {
    const pdfium = await loadPdfium();
    const fx = fixtures().find((f) => f.name === c.fixture)!;
    const doc = pdfium.open(fixtureBytes(c.fixture), fx.password ?? null);
    try {
      const page = doc.page(c.index);
      replay(page, steps<TextLayerStep>(c.page, 'textlayer'), where);
      page.close();
    } finally {
      doc.close();
    }
  });
});

/** A fake page: one text page of (code unit, angle, box) and an identity device map (y down). */
function fakePage(units: [number, number, [number, number, number, number]][]): PageLike {
  return {
    size: () => [600, 800],
    rotation: () => 0,
    setRotation: () => {},
    // PDF y up -> device y down: (x, y) -> (x, 800 - y), in device units of 1/1000 pt
    pageToDevice: (_sx, _sy, _w, _h, _r, x, y) => [
      Math.round(x * 1000),
      Math.round((800 - y) * 1000),
    ],
    objects: () => [],
    textPage: () => ({
      count: () => units.length,
      unicode: (i) => units[i]![0],
      angle: (i) => units[i]![1],
      charBox: (i) => units[i]![2],
      close: () => {},
    }),
    renderGray: () => ({ width: 1, height: 1, data: new Uint8Array(1) }),
    close: () => {},
  };
}

describe('text-layer helpers', () => {
  it('badCharCount counts replacement, private-use, surrogate, unassigned and control chars', () => {
    const s = [0xfffd, 0xe000, 0xd800, 0x0378, 0x01, 0x09, 0x41, 0x0897].map((c) =>
      String.fromCodePoint(c),
    );
    // U+0897 is unassigned in Unicode 15.1 (Python 3.13), assigned in 16.0.
    expect(s.map(badCharCount)).toEqual([1, 1, 1, 1, 1, 0, 0, 1]);
  });

  it('codePoint joins surrogate pairs and replaces lone surrogates', () => {
    expect(codePoint(0x41)).toEqual(['A', false]);
    expect(codePoint(0xd835, 0xdc4e)).toEqual(['\u{1d44e}', true]);
    expect(codePoint(0xd83d, 0xde00)).toEqual(['\u{1f600}', true]);
    expect(codePoint(0xd835, 0x41)).toEqual(['�', false]); // high without low
    expect(codePoint(0xd835)).toEqual(['�', false]); // high at the end
    expect(codePoint(0xdc00, 0xdc00)).toEqual(['�', false]); // lone low
  });

  it('extractRuns reads a pair as one character with the first unit box, and drops lone surrogates', () => {
    const box = (x: number): [number, number, number, number] => [x, x + 8, 700, 712];
    const page = fakePage([
      [0x78, 0, box(10)],
      [0xd835, 0, box(20)],
      [0xdc4e, 0, box(99)], // the low half: skipped, its box unused
      [0xd835, 0, box(30)], // lone high surrogate: U+FFFD, a bad char
      [0x79, 0, box(40)],
    ]);
    const { runs, stats } = extractRuns(page);
    expect(runs.map((r) => r.text)).toEqual(['x\u{1d44e}�y']);
    expect(runs[0]!.chars.map(([c, b]) => [c, b[0]])).toEqual([
      ['x', 10],
      ['\u{1d44e}', 20],
      ['�', 30],
      ['y', 40],
    ]);
    expect(stats).toMatchObject({ chars: 4, bad: 1, quarters: [4, 0, 0, 0] });
  });

  it('quarterOf: quarter turns of a baseline direction (atan2 with y down), or null', () => {
    expect(quarterOf(1, 0)).toBe(0);
    expect(quarterOf(0, 1)).toBe(1);
    expect(quarterOf(-1, 0)).toBe(2);
    expect(quarterOf(0, -1)).toBe(3);
    expect(quarterOf(1, -0.005)).toBe(0); // within 0.01 of a quarter turn
    expect(quarterOf(1, 1)).toBeNull(); // 45 degrees
  });

  it('extractRuns cuts runs where the quarter turn changes and numbers them in content order', () => {
    // PDFium's char angle runs clockwise: 3*pi/2 is a baseline turned a quarter counter-clockwise
    const up = (x: number): [number, number, [number, number, number, number]] => [
      0x61,
      0,
      [x, x + 8, 700, 712],
    ];
    const side = (y: number): [number, number, [number, number, number, number]] => [
      0x62,
      (3 * Math.PI) / 2,
      [100, 112, y, y + 8],
    ];
    const page = fakePage([up(10), up(20), side(500), side(510), up(30)]);
    const { runs, stats } = extractRuns(page);
    expect(runs.map((r) => [r.text, r.quarter, r.seq])).toEqual([
      ['aa', 0, 0],
      ['bb', 1, 1],
      ['a', 0, 2],
    ]);
    expect(stats.quarters).toEqual([3, 2, 0, 0]);
    expect(stats.rotated).toBe(2);
    expect(pageTurn(stats)).toBe(0);
    // read turned a quarter: the sideways run is upright, the others are not
    const turned = extractRuns(page, 1);
    expect(turned.runs.map((r) => [r.text, r.quarter])).toEqual([
      ['aa', 3],
      ['bb', 0],
      ['a', 3],
    ]);
    expect(turned.stats.rotated).toBe(3);
  });

  it('turnFrame maps rendered-frame points into the frame turned upright (np.rot90(gray, -turn))', () => {
    // a 600 x 800 page; the point (10, 20)
    expect(turnFrame(10, 20, 600, 800, 0)).toEqual([10, 20]);
    expect(turnFrame(10, 20, 600, 800, 1)).toEqual([780, 10]);
    expect(turnFrame(10, 20, 600, 800, 2)).toEqual([590, 780]);
    expect(turnFrame(10, 20, 600, 800, 3)).toEqual([20, 590]);
  });

  it('pageTurn and verticalLayout decide on the character stats', () => {
    expect(pageTurn({ chars: 100, quarters: [10, 60, 0, 30] })).toBe(1);
    expect(pageTurn({ chars: 100, quarters: [50, 25, 0, 25] })).toBe(0);
    expect(pageTurn({ chars: 100, quarters: [0, 0, 0, 51] })).toBe(3);
    expect(pageTurn({ chars: 10, quarters: [0, 5, 0, 5] })).toBe(0); // not over half
    expect(pageTurn({})).toBe(0);
    expect(verticalLayout({ steps: [30, 14] })).toBe(true);
    expect(verticalLayout({ steps: [30, 15] })).toBe(false);
    expect(verticalLayout({ steps: [29, 0] })).toBe(false);
    expect(verticalLayout({})).toBe(false);
  });

  it('visualRtlFrac: the share of right-to-left letter pairs that step left to right', () => {
    const run = (text: string, step: number): TextLine => ({
      bbox: [0, 0, 1, 1],
      text,
      chars: Array.from(text).map((c, i) => [c, [100 + step * i, 0, 108 + step * i, 10]]),
    });
    expect(visualRtlFrac([run('שלום', -10)])).toEqual([3, 0]); // logical order
    expect(visualRtlFrac([run('שלום', 10)])).toEqual([3, 1]); // visual order
    expect(visualRtlFrac([run('ab', 10), run('ש ל', 10)])).toEqual([0, 0]);
  });
});
