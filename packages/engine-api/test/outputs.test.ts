import { describe, expect, it } from 'vitest';
import {
  documentJsonl,
  documentMarkdown,
  documentText,
  errorPage,
  type DocumentResult,
  type PageResult,
} from '../src';

const page = (index: number, lines: string[]): PageResult => ({
  ...errorPage(index, 'x'),
  source: 'ocr',
  note: '',
  lines: lines.map((text, k) => ({ box: [0, k, 10, k + 1], text, conf: 0.9 })),
  blocks: [
    {
      label: 'Text',
      bbox: [0, 0, 10, lines.length],
      text: lines.join('\n'),
      lineIdx: [0],
      markdown: '',
    },
  ],
  markdown: lines.join(' '),
});

describe('outputs', () => {
  // A page-range run over pages 3, 1, 2 of five: page 1 is not done yet.
  const doc: DocumentResult = {
    pageCount: 5,
    pages: [null, null, page(2, ['c']), page(3, ['d', 'e']), null],
    done: 2,
    inOrder: 1,
    cancelled: false,
    ms: 0,
    order: [3, 1, 2],
  };

  it('follows the run order up to the first page not done', () => {
    expect(documentMarkdown(doc)).toBe('d e');
    expect(
      documentText({ ...doc, pages: [null, page(1, ['b']), ...doc.pages.slice(2)], inOrder: 3 }),
    ).toBe('d\ne\n\nb\n\nc');
  });

  it('writes Indra JSONL field for field as indra-ocr 1.1.2 does (no lab-only fields)', () => {
    const rows = documentJsonl(doc, 'a.pdf').split('\n');
    expect(rows).toHaveLength(1);
    const o = JSON.parse(rows[0]!) as Record<string, unknown>;
    expect(Object.keys(o)).toEqual([
      'file',
      'page',
      'source',
      'rotation',
      'skew',
      'vertical',
      'note',
      'lines',
      'markdown',
      'blocks',
      'timings',
    ]);
    expect(o.page).toBe(3);
    expect(o.blocks).toEqual([{ label: 'Text', bbox: [0, 0, 10, 2], text: 'd\ne' }]);
    expect(o.vertical).toBe(false);
  });

  it('writes vertical pages, and leaves the lab-only unrouted counts out', () => {
    const p: PageResult = { ...page(0, ['縦書き']), vertical: true, unroutedGroups: { rtl: 3 } };
    const o = JSON.parse(
      documentJsonl({ ...doc, pages: [p], pageCount: 1, inOrder: 1, order: [0] }, 'v.pdf'),
    ) as Record<string, unknown>;
    expect(o.vertical).toBe(true);
    expect(o).not.toHaveProperty('unroutedGroups');
  });
});
