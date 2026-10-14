// textlayer against the golden `textlayer` steps: on each fixture page opened
// with packages/pdfium, the verdict, reason, stats, and every run with its
// characters and their boxes.

import { describe, expect, it } from 'vitest';
import { fixtureBytes, fixtures } from '@ocr-lab/golden';
import { badCharCount, pdfOrderCoherent, readTextLayer, type TextLine } from '../src';
import { loadPdfium, stepPages, steps, type PageCase } from './helpers';

interface TextLayerStep {
  trusted: boolean;
  reason: string;
  size: [number, number];
  stats: Record<string, number>;
  runs: { bbox: number[]; text: string; chars: [string, number, number, number, number][] }[];
}

// The same page recorded under several configs (auto, auto-cjk, auto-math): once each.
const seen = new Set<string>();
const cases = stepPages().filter((c) => {
  const key = `${c.fixture}/${c.index}`;
  if (!steps(c.page, 'textlayer').length || seen.has(key)) return false;
  seen.add(key);
  return true;
});
const name = (c: PageCase) => `${c.fixture}/p${c.index}`;

describe('readTextLayer', () => {
  it('has pages to test', () => expect(cases.length).toBeGreaterThan(20));
  it.each(cases.map((c) => [name(c), c] as const))('%s', async (_, c) => {
    const want = steps<TextLayerStep>(c.page, 'textlayer')[0]!;
    const pdfium = await loadPdfium();
    const fx = fixtures().find((f) => f.name === c.fixture)!;
    const doc = pdfium.open(fixtureBytes(c.fixture), fx.password ?? null);
    try {
      const page = doc.page(c.index);
      const tl = readTextLayer(page, page.renderGray(1.0), 1.0);
      page.close();
      expect(tl.trusted).toBe(want.trusted);
      expect(tl.reason).toBe(want.reason);
      expect(tl.size).toEqual(want.size);
      expect(tl.stats).toEqual(want.stats);
      const runs = (r: TextLine) => ({
        bbox: r.bbox,
        text: r.text,
        chars: r.chars.map(([ch, b]) => [ch, ...b]),
      });
      expect(tl.lines.map(runs)).toEqual(want.runs);
    } finally {
      doc.close();
    }
  });
});

describe('text-layer helpers', () => {
  it('badCharCount counts replacement, private-use, surrogate, unassigned and control chars', () => {
    const s = [0xfffd, 0xe000, 0xd800, 0x0378, 0x01, 0x09, 0x41, 0x0897].map((c) =>
      String.fromCodePoint(c),
    );
    // U+0897 is unassigned in Unicode 15.1 (Python 3.13), assigned in 16.0.
    expect(s.map(badCharCount)).toEqual([1, 1, 1, 1, 1, 0, 0, 1]);
  });
  it('pdfOrderCoherent: an upward move that is not a column change breaks the order', () => {
    const col = (x: number, y: number) => [x, y, x + 100, y + 10];
    const down = [col(0, 0), col(0, 20), col(0, 40), col(0, 60)];
    expect(pdfOrderCoherent(down)).toBe(true);
    expect(pdfOrderCoherent([col(0, 0), col(0, 40), col(0, 20), col(0, 60), col(0, 10)])).toBe(
      false,
    );
    // two columns, read column by column: the move up goes right
    expect(pdfOrderCoherent([col(0, 0), col(0, 20), col(200, 0), col(200, 20)])).toBe(true);
  });
});
