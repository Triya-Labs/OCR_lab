// The Tesseract adapter in Node, on tesseract.js 7.0.0 with the pinned English
// model from node_modules (no network): a scanned fixture page comes back as a
// PageResult whose text is the page's, with boxes on the page and paragraphs as
// blocks; cancellation rejects; a missing page is an error page.

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createWorker, OEM, type Worker } from 'tesseract.js';
import { DEFAULT_OPTIONS } from '@ocr-lab/engine-api';
import { fixtureBytes, goldenPages } from '@ocr-lab/golden';
import { Pdfium } from '@ocr-lab/pdfium';
import {
  fromTesseractJs,
  pgm,
  renderScale,
  TesseractEngine,
  tessPageResult,
} from '../src/runtime/tesseract-engine';

const require = createRequire(import.meta.url);
let tess: Worker;
let pdfium: Pdfium;

beforeAll(async () => {
  const lang = dirname(require.resolve('@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz'));
  tess = await createWorker('eng', OEM.LSTM_ONLY, {
    langPath: lang,
    cacheMethod: 'none',
    gzip: true,
  });
  const fromPdfium = createRequire(require.resolve('@ocr-lab/pdfium'));
  pdfium = await Pdfium.load(readFileSync(fromPdfium.resolve('@embedpdf/pdfium/pdfium.wasm')));
}, 60_000);
afterAll(() => tess?.terminate());

/** Words of a text, lower-cased, without punctuation. */
const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

describe('TesseractEngine', () => {
  it('reads a scanned page into lines, boxes and paragraph blocks', async () => {
    const engine = new TesseractEngine(fromTesseractJs(tess), DEFAULT_OPTIONS);
    expect(engine.open(pdfium, fixtureBytes('scan-article'), null)).toBe(1);
    const stages: string[] = [];
    const r = await engine.process(0, (p) => stages.push(p.stage));
    expect(stages).toEqual(['render', 'rec']);
    expect(r.source).toBe('ocr');
    expect(r.size.renderScale).toBeCloseTo(200 / 72, 12);
    // Against the words Indra reads on the same page (the Python reference).
    const g = goldenPages('scan-article', 'ocr')[0]!.final as { lines: { text: string }[] };
    const want = new Set(words(g.lines.map((l) => l.text).join(' ')));
    const got = words(r.lines.map((l) => l.text).join(' '));
    const hit = got.filter((w) => want.has(w)).length / got.length;
    expect(hit).toBeGreaterThan(0.9);
    expect(r.markdown).toContain('Sediment Transport');
    const W = Math.ceil(612 * r.size.renderScale);
    const H = Math.ceil(792 * r.size.renderScale);
    for (const l of r.lines) {
      expect(l.box[0]).toBeGreaterThanOrEqual(0);
      expect(l.box[2]).toBeLessThanOrEqual(W);
      expect(l.box[3]).toBeLessThanOrEqual(H);
      expect(l.conf).toBeGreaterThan(0);
      expect(l.conf).toBeLessThanOrEqual(1);
    }
    for (const b of r.blocks)
      expect(b.lineIdx.map((i) => r.lines[i]!.text).join('\n')).toBe(b.text);
    engine.close();
  }, 120_000);

  it('rejects a cancelled page and turns a failing one into an error page', async () => {
    const engine = new TesseractEngine(fromTesseractJs(tess), DEFAULT_OPTIONS);
    engine.open(pdfium, fixtureBytes('scan-article'), null);
    await expect(
      engine.process(
        0,
        () => {},
        () => true,
      ),
    ).rejects.toMatchObject({ name: 'AbortError' });
    const bad = await engine.process(3, () => {});
    expect(bad.source).toBe('error');
    engine.close();
  });
});

describe('helpers', () => {
  it('writes a binary PGM and lowers the scale for huge pages', () => {
    const p = pgm({ width: 2, height: 1, data: Uint8Array.from([0, 255]) });
    expect(new TextDecoder().decode(p.subarray(0, 11))).toBe('P5\n2 1\n255\n');
    expect([...p.subarray(11)]).toEqual([0, 255]);
    expect(renderScale(612, 792, DEFAULT_OPTIONS)).toBeCloseTo(200 / 72, 12);
    const s = renderScale(5000, 5000, { ...DEFAULT_OPTIONS, maxPagePixels: 1e6 });
    expect(5000 * s * 5000 * s).toBeCloseTo(1e6, 3);
  });

  it('joins a paragraph into one markdown block, mending hyphenated words', () => {
    const bb = { x0: 0, y0: 0, x1: 10, y1: 10 };
    const r = tessPageResult(
      0,
      {
        blocks: [
          {
            paragraphs: [
              {
                bbox: bb,
                lines: [
                  { text: 'natural labora-\n', confidence: 91.3, bbox: bb },
                  { text: 'tories for\n', confidence: 88, bbox: bb },
                  { text: ' \n', confidence: 10, bbox: bb },
                ],
              },
            ],
          },
        ],
      },
      { widthPt: 1, heightPt: 1, renderScale: 1 },
      {},
    );
    expect(r.lines.map((l) => [l.text, l.conf])).toEqual([
      ['natural labora-', 0.913],
      ['tories for', 0.88],
    ]);
    expect(r.markdown).toBe('natural laboratories for');
  });
});
