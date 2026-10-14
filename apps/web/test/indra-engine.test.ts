// The Indra engine adapter (what the page worker runs) in Node, on the same
// onnxruntime-web and PDFium WASM builds: page results equal the golden pages,
// lineIdx links blocks to lines, cancellation rejects, failures become error pages.

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { DEFAULT_OPTIONS, type PageProgress } from '@ocr-lab/engine-api';
import { fixtureBytes, fixtures, goldenPages, modelBytes } from '@ocr-lab/golden';
import type { MathMeta, OcrMeta, OcrSession } from '@ocr-lab/indra-ts';
import { configureOrt, ort, Session } from '@ocr-lab/ort';
import { Pdfium } from '@ocr-lab/pdfium';
import { IndraEngine } from '../src/runtime/indra-engine';

const require = createRequire(import.meta.url);
const fromOrt = createRequire(require.resolve('@ocr-lab/ort'));
const fromPdfium = createRequire(require.resolve('@ocr-lab/pdfium'));

let cached: ReturnType<typeof load> | undefined;
const deps = () => (cached ??= load());

async function load() {
  configureOrt({
    wasmBinary: readFileSync(fromOrt.resolve('onnxruntime-web/ort-wasm-simd-threaded.wasm')),
    numThreads: 1,
  });
  const pdfium = await Pdfium.load(
    readFileSync(fromPdfium.resolve('@embedpdf/pdfium/pdfium.wasm')),
  );
  const session = async (name: string): Promise<OcrSession> => {
    const s = await Session.create(name, modelBytes(name));
    return {
      outputNames: s.outputNames,
      run: (feeds) =>
        s.run(
          Object.fromEntries(
            Object.entries(feeds).map(([k, t]) => [k, new ort.Tensor(t.type, t.data, t.dims)]),
          ),
        ),
    };
  };
  const meta = JSON.parse(new TextDecoder().decode(modelBytes('meta.json'))) as OcrMeta;
  const mathMeta = async () =>
    JSON.parse(new TextDecoder().decode(modelBytes('math_meta.json'))) as MathMeta;
  return { pdfium, session, meta, mathMeta };
}

const CASES: [string, 'auto' | 'ocr'][] = [
  ['multipage-mixed', 'auto'],
  ['digital-tables', 'auto'],
  ['scan-article', 'ocr'],
];

describe('IndraEngine', () => {
  it.each(CASES)(
    '%s (%s): page results equal the golden pages',
    async (fixture, mode) => {
      const d = await deps();
      const engine = await IndraEngine.create(d, { ...DEFAULT_OPTIONS, mode });
      const fx = fixtures().find((f) => f.name === fixture)!;
      const n = engine.open(d.pdfium, fixtureBytes(fixture), fx.password ?? null);
      const golden = goldenPages(fixture, mode);
      expect(n).toBe(golden.length);
      for (let i = 0; i < n; i++) {
        const stages: string[] = [];
        const r = await engine.process(i, (p: PageProgress) => stages.push(p.stage));
        const g = golden[i]!.final as {
          source: string;
          note: string;
          markdown: string;
          lines: { box: number[]; text: string }[];
        };
        expect(r.index).toBe(i);
        expect(r.source).toBe(g.source);
        expect(r.note).toBe(g.note);
        expect(r.markdown).toBe(g.markdown ?? '');
        expect(r.lines.map((l) => [l.box, l.text])).toEqual(g.lines.map((l) => [l.box, l.text]));
        expect(r.size.renderScale).toBeCloseTo(200 / 72, 12);
        for (const b of r.blocks)
          expect(b.lineIdx.map((k) => r.lines[k]!.text).join('\n')).toBe(b.text);
        // The blocks' markdown parts make up the page markdown.
        if (r.blocks.length)
          expect(
            r.blocks
              .map((b) => b.markdown)
              .filter(Boolean)
              .join('\n\n'),
          ).toBe(r.markdown);
        expect(stages[0]).toBe(mode === 'ocr' ? 'render' : 'text');
        expect(stages).toContain('order');
      }
      engine.close();
    },
    120_000,
  );

  it.each([
    ['auto', 'auto-math'],
    ['ocr', 'ocr-math'],
  ] as const)(
    'math (%s): LaTeX lines as the Python reference reads them',
    async (mode, config) => {
      const d = await deps();
      const engine = await IndraEngine.create(d, { ...DEFAULT_OPTIONS, mode, math: true });
      engine.open(d.pdfium, fixtureBytes('math'), null);
      const r = await engine.process(0, () => {});
      const g = goldenPages('math', config)[0]!.final as {
        markdown: string;
        lines: { text: string }[];
      };
      expect(r.markdown).toBe(g.markdown);
      expect(r.lines.map((l) => l.text)).toEqual(g.lines.map((l) => l.text));
      expect(r.markdown).toContain('$\\boldsymbol { \\leq c \\leq 1 }$');
      engine.close();
    },
    120_000,
  );

  it('a cancelled page rejects with an AbortError; a failing page is an error page', async () => {
    const d = await deps();
    const engine = await IndraEngine.create(d, DEFAULT_OPTIONS);
    engine.open(d.pdfium, fixtureBytes('scan-article'), null);
    let stages = 0;
    await expect(
      engine.process(
        0,
        () => stages++,
        () => stages >= 2,
      ),
    ).rejects.toMatchObject({
      name: 'AbortError',
    });
    const bad = await engine.process(5, () => {});
    expect(bad.source).toBe('error');
    expect(bad.note).toMatch(/^PdfiumError: /);
    // the engine still works after both
    const ok = await engine.process(0, () => {});
    expect(ok.source).toBe('ocr');
    engine.close();
  }, 120_000);
});
