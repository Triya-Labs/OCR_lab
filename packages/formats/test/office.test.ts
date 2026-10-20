// CSV/XLSX per table, DOCX and the ZIP of everything: structural checks on the
// packages, plus a LibreOffice round trip where soffice is installed (the
// formats open in their target apps).

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { csv, documentTables, parseTable, tableGrid } from '../src';
import { colName, documentDocx, documentZip, tablesCsv, tablesXlsx, xmlText } from '../src/office';
import { page, recorded, synthetic } from './helpers';

const MTIME = { mtime: new Date('2026-01-01T00:00:00Z') };

/** Tags balance and nest (a well-formedness check for the XML these writers emit). */
function wellFormed(xml: string): boolean {
  const stack: string[] = [];
  for (const [, close, name, self] of xml
    .replace(/<\?xml[^>]*\?>/, '')
    .matchAll(/<(\/?)([A-Za-z_][\w:.-]*)(?:\s+[\w:.-]+="[^"<]*")*\s*(\/?)>/g)) {
    if (self) continue;
    if (!close) stack.push(name!);
    else if (stack.pop() !== name) return false;
  }
  return stack.length === 0 && !/<(?![/?A-Za-z])|&(?!(amp|lt|gt|quot|apos|#\d+);)/.test(xml);
}

const parts = (zip: Uint8Array) =>
  Object.fromEntries(Object.entries(unzipSync(zip)).map(([k, v]) => [k, strFromU8(v)]));

describe('tables', () => {
  const doc = recorded('multipage-mixed');
  const tables = documentTables(doc.pages);

  it("parses Indra's table HTML back into rows, spans kept", () => {
    expect(tables).toHaveLength(3);
    const t = parseTable(
      'Title\n\n<table>\n<tr><th colspan="2">a &amp; b</th></tr>\n<tr><td>1</td><td>&lt;2&gt;</td></tr>\n</table>',
    )!;
    expect(t.title).toBe('Title');
    expect(t.rows).toEqual([
      [{ text: 'a & b', colspan: 2, header: true }],
      [
        { text: '1', colspan: 1, header: false },
        { text: '<2>', colspan: 1, header: false },
      ],
    ]);
    expect(tableGrid(t)).toEqual({
      grid: [
        ['a & b', ''],
        ['1', '<2>'],
      ],
      spans: [[0, 0, 2]],
    });
    expect(parseTable('one line')).toBeNull();
  });

  it('writes RFC 4180 CSV, one file per table', () => {
    expect(
      csv([
        ['a', 'b,c', 'say "hi"'],
        ['x\ny', '', '1'],
      ]),
    ).toBe('a,"b,c","say ""hi"""\r\n"x\ny",,1\r\n');
    const files = tablesCsv(doc);
    expect(files.map((f) => f.name)).toEqual([
      'table-1-page-3.csv',
      'table-2-page-3.csv',
      'table-3-page-3.csv',
    ]);
    expect(files[0]!.csv).toBe(
      '﻿Station,Depth (m),Turbidity (NTU),Fine sand (%)\r\nA1,2.4,31.5,62\r\nA2,1.9,44.0,71\r\nB1,3.1,18.2,48\r\nB2,2.7,26.9,55\r\nC1,1.2,57.3,80\r\n',
    );
  });

  it('writes one XLSX sheet per table: inline strings, numbers that round-trip, merges', () => {
    expect([0, 25, 26, 701, 702].map(colName)).toEqual(['A', 'Z', 'AA', 'ZZ', 'AAA']);
    const p = parts(tablesXlsx(doc, MTIME)!);
    for (const [name, xml] of Object.entries(p)) expect(wellFormed(xml), name).toBe(true);
    expect(p['xl/workbook.xml']).toContain('<sheet name="Table 3 (p3)" sheetId="3" r:id="rId3"/>');
    const s1 = p['xl/worksheets/sheet1.xml']!;
    expect(s1).toContain(
      '<c r="A1" t="inlineStr" s="1"><is><t xml:space="preserve">Station</t></is></c>',
    );
    expect(s1).toContain('<c r="B2"><v>2.4</v></c>');
    // "44.0" would read back as 44: it stays text.
    expect(s1).toContain('<c r="C3" t="inlineStr"><is><t xml:space="preserve">44.0</t></is></c>');
    const span = synthetic([
      page(0, [
        {
          label: 'Table',
          text: 'x',
          markdown:
            '<table>\n<tr><th colspan="2">h</th></tr>\n<tr><td>1</td><td>2</td></tr>\n</table>',
        },
      ]),
    ]);
    expect(parts(tablesXlsx(span, MTIME)!)['xl/worksheets/sheet1.xml']).toContain(
      '<mergeCells count="1"><mergeCell ref="A1:B1"/></mergeCells>',
    );
    expect(tablesXlsx(recorded('scan-skew'))).toBeNull();
  });
});

describe('DOCX', () => {
  it('is a well-formed package: headings, lists, tables, a break between pages', () => {
    const doc = recorded('multipage-mixed');
    const p = parts(documentDocx(doc, MTIME));
    expect(Object.keys(p).sort()).toEqual([
      '[Content_Types].xml',
      '_rels/.rels',
      'docProps/core.xml',
      'word/_rels/document.xml.rels',
      'word/document.xml',
      'word/numbering.xml',
      'word/styles.xml',
    ]);
    for (const [name, xml] of Object.entries(p)) expect(wellFormed(xml), name).toBe(true);
    const body = p['word/document.xml']!;
    const headings = doc.pages.flatMap((pg) =>
      pg.blocks.filter((b) => b.label === 'Section-Header'),
    );
    expect(body.match(/<w:pStyle w:val="Heading2"\/>/g)).toHaveLength(headings.length);
    expect(body.match(/<w:br w:type="page"\/>/g)).toHaveLength(doc.pages.length - 1);
    expect(body.match(/<w:tbl>/g)).toHaveLength(3);
    expect(body.match(/<w:numId w:val="1"\/>/g)).toHaveLength(3); // the bulleted list; the numbered one keeps its numbers
    expect(body).toContain(
      '<w:t xml:space="preserve">1. Calibrate each sensor against formazin standards.</w:t>',
    );
    // Dropped furniture stays out.
    expect(body).not.toContain('Furniture');
  });

  it('escapes OCR text and drops characters XML cannot hold', () => {
    expect(xmlText('a<b>&"c"\u0001\u000b\t')).toBe('a&lt;b&gt;&amp;&quot;c&quot;\t');
    const doc = synthetic([page(0, [{ text: '<w:p>\u0002', markdown: '<w:p>\u0002 & co' }])]);
    const body = parts(documentDocx(doc, MTIME))['word/document.xml']!;
    expect(wellFormed(body)).toBe(true);
    expect(body).toContain('&lt;w:p&gt; &amp; co');
  });
});

describe('DOCX: right-to-left paragraphs and pictures', () => {
  it('marks paragraphs that read right to left as bidi; text stays in logical order', () => {
    const doc = synthetic([
      page(0, [
        { text: 'مرحبا بالعالم', markdown: 'مرحبا بالعالم' },
        { text: 'abc عربي def', markdown: 'abc عربي def' },
        { label: 'Picture', text: '', markdown: '![](picture-0)', lineIdx: [] },
      ]),
    ]);
    const body = parts(documentDocx(doc, MTIME))['word/document.xml']!;
    expect(wellFormed(body)).toBe(true);
    expect(body).toContain(
      '<w:p><w:pPr><w:bidi/></w:pPr><w:r><w:t xml:space="preserve">مرحبا بالعالم</w:t></w:r></w:p>',
    );
    // More Latin letters than Arabic: a left-to-right paragraph.
    expect(body).toContain('<w:p><w:r><w:t xml:space="preserve">abc عربي def</w:t></w:r></w:p>');
    // A picture has no text to write.
    expect(body).not.toContain('picture-0');
  });
});

describe('ZIP of everything', () => {
  it('holds every format, named after the PDF, and is reproducible', () => {
    const doc = recorded('multipage-mixed');
    const pdf = new Uint8Array([37, 80, 68, 70]);
    const zip = documentZip(doc, pdf, MTIME);
    const files = unzipSync(zip);
    expect(Object.keys(files)).toEqual([
      'multipage-mixed.md',
      'multipage-mixed.paginated.md',
      'multipage-mixed.html',
      'multipage-mixed.json',
      'multipage-mixed.chunks.json',
      'multipage-mixed.jsonl',
      'multipage-mixed.txt',
      'multipage-mixed.docx',
      'multipage-mixed.tables.xlsx',
      'tables/table-1-page-3.csv',
      'tables/table-2-page-3.csv',
      'tables/table-3-page-3.csv',
      'multipage-mixed.searchable.pdf',
    ]);
    expect(files['multipage-mixed.searchable.pdf']).toEqual(pdf);
    expect(strFromU8(files['multipage-mixed.jsonl']!).trim().split('\n')).toHaveLength(3);
    expect(documentZip(doc, pdf, MTIME)).toEqual(zip);
    // No tables, no PDF: those entries are left out.
    expect(Object.keys(unzipSync(documentZip(recorded('scan-skew'), null, MTIME)))).toHaveLength(8);
  });
});

let soffice = false;
try {
  execFileSync('soffice', ['--version'], { stdio: 'ignore', timeout: 60_000 });
  soffice = true;
} catch {
  // not installed (CI): the structural checks above still run
}

describe.skipIf(!soffice)('LibreOffice opens them', () => {
  it('reads the DOCX text and every XLSX sheet', { timeout: 180_000 }, () => {
    const doc = recorded('multipage-mixed');
    const dir = mkdtempSync(join(tmpdir(), 'formats-'));
    try {
      writeFileSync(join(dir, 'doc.docx'), documentDocx(doc));
      writeFileSync(join(dir, 'tables.xlsx'), tablesXlsx(doc)!);
      const run = (args: string[]) =>
        execFileSync(
          'soffice',
          ['--headless', `-env:UserInstallation=file://${dir}/profile`, ...args, '--outdir', dir],
          {
            stdio: 'ignore',
            timeout: 120_000,
          },
        );
      run(['--convert-to', 'txt:Text (encoded):UTF8', join(dir, 'doc.docx')]);
      const text = readFileSync(join(dir, 'doc.txt'), 'utf8');
      for (const p of doc.pages)
        for (const b of p.blocks.filter((b) => b.label === 'Section-Header' && b.markdown))
          expect(text).toContain(b.markdown.slice(3));
      expect(text).toContain('Turbidity peaked two hours after high water at every station.');
      // Every sheet as CSV (filter token 12: sheet number; -1 = one file per sheet).
      run([
        '--convert-to',
        'csv:Text - txt - csv (StarCalc):44,34,76,1,,0,false,true,false,false,false,-1',
        join(dir, 'tables.xlsx'),
      ]);
      const sheets = readdirSync(dir)
        .filter((f) => f.startsWith('tables-') && f.endsWith('.csv'))
        .sort();
      const want = tablesCsv(doc).map((t) => t.csv.replace('﻿', '').replace(/\r\n/g, '\n'));
      expect(sheets.map((f) => readFileSync(join(dir, f), 'utf8').replace(/\r\n/g, '\n'))).toEqual(
        want,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
