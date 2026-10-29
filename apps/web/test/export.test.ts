// The Export menu's module: which formats are available, and the files it makes
// (names, types; the office chunk loads on demand). The searchable PDF needs the
// viewer worker and is covered by e2e/export.spec.ts.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import type { EngineOptions, PageResult } from '@ocr-lab/engine-api';
import type { ExportDoc } from '@ocr-lab/formats';
import { REPO } from '@ocr-lab/golden';
import {
  alreadySearchable,
  EXPORTS,
  exportFile,
  tableFile,
  tableTsv,
  unavailable,
} from '../src/export';
import { documentTables } from '@ocr-lab/formats';

function recorded(fixture: string): ExportDoc {
  const d = JSON.parse(
    readFileSync(join(REPO, `packages/formats/test/data/${fixture}.auto.json`), 'utf8'),
  ) as { options: EngineOptions; pages: PageResult[] };
  return { file: `${fixture}.pdf`, engine: 'indra', options: d.options, pages: d.pages };
}

const pdf = { file: new File([new Uint8Array([37])], 'x.pdf'), password: null };

describe('export menu', () => {
  it('says why a format is unavailable', () => {
    const mixed = recorded('multipage-mixed');
    for (const x of EXPORTS) expect(unavailable(x.kind, mixed, pdf), x.kind).toBeNull();
    expect(unavailable('pdf', mixed, null)).toMatch(/Open the PDF/);
    const text = recorded('digital-cropbox');
    // Every page had its own text: the searchable PDF is the PDF itself.
    expect(unavailable('pdf', text, pdf)).toBeNull();
    expect(alreadySearchable(text)).toBe(true);
    expect(alreadySearchable(mixed)).toBe(false);
    expect(unavailable('xlsx', text, pdf)).toMatch(/No tables/);
    expect(unavailable('csv', text, pdf)).toMatch(/No tables/);
    expect(unavailable('md', { ...text, pages: [] }, pdf)).toMatch(/No page/);
  });

  it('names files after the PDF and loads the office formats on demand', async () => {
    const doc = recorded('multipage-mixed');
    const names: Record<string, string> = {};
    for (const kind of [
      'md',
      'md-paged',
      'html',
      'json',
      'chunks',
      'jsonl',
      'txt',
      'docx',
      'xlsx',
      'csv',
    ] as const) {
      const f = await exportFile(kind, doc, null);
      names[kind] = `${f.name} ${f.blob.type}`;
    }
    expect(names).toEqual({
      md: 'multipage-mixed.md text/markdown;charset=utf-8',
      'md-paged': 'multipage-mixed.paginated.md text/markdown;charset=utf-8',
      html: 'multipage-mixed.html text/html;charset=utf-8',
      json: 'multipage-mixed.json application/json;charset=utf-8',
      chunks: 'multipage-mixed.chunks.json application/json;charset=utf-8',
      jsonl: 'multipage-mixed.jsonl application/jsonl;charset=utf-8',
      txt: 'multipage-mixed.txt text/plain;charset=utf-8',
      docx: 'multipage-mixed.docx application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      xlsx: 'multipage-mixed.tables.xlsx application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      csv: 'multipage-mixed.tables.zip application/zip',
    });
    // Without the PDF, the ZIP holds everything but the searchable PDF.
    const zip = await exportFile('zip', doc, null);
    const files = Object.keys(unzipSync(new Uint8Array(await zip.blob.arrayBuffer())));
    expect(files).toContain('multipage-mixed.docx');
    expect(files.some((f) => f.endsWith('.pdf'))).toBe(false);
  });

  it('gives the PDF itself as the searchable PDF when every page had its own text', async () => {
    const text = recorded('digital-cropbox');
    const f = await exportFile('pdf', text, pdf);
    expect(f.name).toBe('digital-cropbox.pdf');
    expect(new Uint8Array(await f.blob.arrayBuffer())).toEqual(new Uint8Array([37]));
  });

  it('exports one table as CSV, Excel or tab-separated text', async () => {
    const doc = recorded('multipage-mixed');
    const [t] = documentTables(doc.pages);
    expect(t).toBeDefined();
    const csvFile = await tableFile(t!, 0, doc, 'csv');
    expect(csvFile.name).toBe(`multipage-mixed.table-1-page-${t!.page + 1}.csv`);
    expect(await csvFile.blob.text()).toContain('\r\n');
    const x = await tableFile(t!, 0, doc, 'xlsx');
    const files = Object.keys(unzipSync(new Uint8Array(await x.blob.arrayBuffer())));
    expect(files).toContain('xl/worksheets/sheet1.xml');
    expect(files).not.toContain('xl/worksheets/sheet2.xml');
    const tsv = tableTsv(t!);
    expect(tsv.split('\n').length).toBe(t!.rows.length);
  });
});
