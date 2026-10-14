import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { EngineOptions, PageResult } from '@ocr-lab/engine-api';
import { REPO } from '@ocr-lab/golden';
import type { ExportDoc } from '../src';

export const ENGINE = 'indra-ocr@0.3.1+models-v3.1';

/** A recorded run (make-results.ts) as an ExportDoc. */
export function recorded(fixture: string, config = 'auto'): ExportDoc {
  const d = JSON.parse(
    readFileSync(join(REPO, `packages/formats/test/data/${fixture}.${config}.json`), 'utf8'),
  ) as { options: EngineOptions; pages: PageResult[] };
  return { file: `${fixture}.pdf`, engine: ENGINE, options: d.options, pages: d.pages };
}

type Block = PageResult['blocks'][number];

/** A synthetic page: blocks laid out top to bottom, one line per text line. */
export function page(
  index: number,
  blocks: Partial<Block>[],
  extra: Partial<PageResult> = {},
): PageResult {
  const lines: PageResult['lines'] = [];
  const out: Block[] = blocks.map((b, k) => {
    const texts = (b.text ?? '').split('\n');
    const lineIdx = texts.map((t, i) => {
      lines.push({
        box: [100, 100 + 60 * k + 20 * i, 900, 118 + 60 * k + 20 * i],
        text: t,
        conf: 0.95,
      });
      return lines.length - 1;
    });
    return {
      label: 'Text',
      bbox: [100, 100 + 60 * k, 900, 100 + 60 * k + 20 * texts.length],
      text: '',
      lineIdx,
      markdown: '',
      ...b,
    };
  });
  return {
    index,
    size: { widthPt: 612, heightPt: 792, renderScale: 2 },
    source: 'ocr',
    note: '',
    rotation: 0,
    skew: 0,
    lines,
    blocks: out,
    markdown: out
      .map((b) => b.markdown)
      .filter(Boolean)
      .join('\n\n'),
    timings: { total_ms: 0 },
    ...extra,
  };
}

export const synthetic = (pages: PageResult[]): ExportDoc => ({
  file: 'synthetic.pdf',
  engine: ENGINE,
  options: {
    mode: 'auto',
    dpi: 200,
    pdfOrder: true,
    imageOcr: true,
    furniture: false,
    cjk: false,
    math: false,
    maxPagePixels: 100e6,
  },
  pages,
});
