// The binary document formats (docs/indra-pwa/03-output-formats.md §3), loaded
// lazily by the app: CSV/XLSX per table, DOCX and the ZIP of everything. They
// are minimal Office Open XML packages written here and zipped with fflate:
// only the parts Word, Excel and LibreOffice need, so no Office library ships.

import { strToU8, zipSync, type Zippable } from 'fflate';
import { pageJson, pageText, type PageResult } from '@ocr-lab/engine-api';
import { rtlBase } from '@ocr-lab/indra-ts';
import { baseName, type ExportDoc } from './doc';
import { blockType, datalabMarkdown, documentChunks, documentHtml, documentJson } from './datalab';
import { csv, documentTables, parseTable, tableGrid, type DocTable, type Table } from './tables';

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

/** Text for XML: escaped, without the control characters XML 1.0 forbids. */
export function xmlText(s: string): string {
  return s
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** A fixed timestamp keeps a package byte-identical for the same input (tests). */
export interface ZipOptions {
  mtime?: Date;
}

function zip(files: Record<string, string | Uint8Array>, opts: ZipOptions = {}): Uint8Array {
  const mtime = opts.mtime ?? new Date();
  const z: Zippable = {};
  for (const [name, data] of Object.entries(files))
    z[name] = [typeof data === 'string' ? strToU8(data) : data, { mtime }];
  return zipSync(z, { level: 6 });
}

// --- tables: CSV and XLSX ----------------------------------------------------

/** A table's file name stem: page and table number in the document. */
export const tableName = (t: DocTable, i: number) => `table-${i + 1}-page-${t.page + 1}`;

/** One CSV per table (UTF-8 with a byte-order mark, which Excel needs to read UTF-8). */
export function tablesCsv(doc: ExportDoc): { name: string; csv: string }[] {
  return documentTables(doc.pages).map((t, i) => ({
    name: `${tableName(t, i)}.csv`,
    csv: '﻿' + csv(tableGrid(t).grid),
  }));
}

/** Several CSV files in one ZIP. */
export function csvZip(files: { name: string; csv: string }[], opts: ZipOptions = {}): Uint8Array {
  return zip(Object.fromEntries(files.map((f) => [f.name, f.csv])), opts);
}

/** A1-style column letters (0 → A, 26 → AA). */
export function colName(c: number): string {
  let s = '';
  for (let n = c + 1; n > 0; n = Math.floor((n - 1) / 26))
    s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

/** A cell that reads back as the same number is stored as one; anything else is text. */
const asNumber = (s: string) =>
  s !== '' && /^-?\d+(\.\d+)?$/.test(s) && String(Number(s)) === s ? s : null;

function sheetXml(t: Table): string {
  const { grid, spans } = tableGrid(t);
  const rows: string[] = [];
  let r = 1;
  if (t.title)
    rows.push(
      `<row r="${r++}"><c r="A1" t="inlineStr" s="2"><is><t>${xmlText(t.title)}</t></is></c></row>`,
    );
  const first = r;
  grid.forEach((row, ri) => {
    const header = t.rows[ri]!.some((c) => c.header);
    const cells = row.map((v, c) => {
      const ref = `${colName(c)}${r}`;
      const style = header ? ' s="1"' : '';
      if (v === '') return header ? `<c r="${ref}"${style}/>` : '';
      const num = asNumber(v);
      return num !== null
        ? `<c r="${ref}"${style}><v>${num}</v></c>`
        : `<c r="${ref}" t="inlineStr"${style}><is><t xml:space="preserve">${xmlText(v)}</t></is></c>`;
    });
    rows.push(`<row r="${r++}">${cells.join('')}</row>`);
  });
  const merges = spans.map(
    ([ri, c, n]) =>
      `<mergeCell ref="${colName(c)}${first + ri}:${colName(c + n - 1)}${first + ri}"/>`,
  );
  return (
    XML_HEAD +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    `<sheetData>${rows.join('')}</sheetData>` +
    (merges.length ? `<mergeCells count="${merges.length}">${merges.join('')}</mergeCells>` : '') +
    '</worksheet>'
  );
}

const XLSX_STYLES =
  XML_HEAD +
  '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
  '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
  '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
  '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
  '<cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
  '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>' +
  '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>' +
  '</styleSheet>';

/**
 * Every table as one XLSX workbook, a sheet per table (header row bold, spans
 * merged, numbers as numbers). Null when the document has no table.
 */
export function tablesXlsx(doc: ExportDoc, opts: ZipOptions = {}): Uint8Array | null {
  return tablesXlsxOf(documentTables(doc.pages), opts);
}

/** These tables as one XLSX workbook, a sheet per table; null when there is none. */
export function tablesXlsxOf(tables: DocTable[], opts: ZipOptions = {}): Uint8Array | null {
  if (!tables.length) return null;
  const sheets = tables.map((t, i) => ({
    name: `Table ${i + 1} (p${t.page + 1})`,
    xml: sheetXml(t),
  }));
  const files: Record<string, string> = {
    '[Content_Types].xml':
      XML_HEAD +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      sheets
        .map(
          (_, i) =>
            `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
        )
        .join('') +
      '</Types>',
    '_rels/.rels':
      XML_HEAD +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
      '</Relationships>',
    'xl/workbook.xml':
      XML_HEAD +
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' +
      sheets
        .map((s, i) => `<sheet name="${xmlText(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
        .join('') +
      '</sheets></workbook>',
    'xl/_rels/workbook.xml.rels':
      XML_HEAD +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      sheets
        .map(
          (_, i) =>
            `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`,
        )
        .join('') +
      `<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
      '</Relationships>',
    'xl/styles.xml': XLSX_STYLES,
  };
  sheets.forEach((s, i) => (files[`xl/worksheets/sheet${i + 1}.xml`] = s.xml));
  return zip(files, opts);
}

// --- DOCX ------------------------------------------------------------------------

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

const run = (text: string, props = '') =>
  `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ''}<w:t xml:space="preserve">${xmlText(text)}</w:t></w:r>`;

/**
 * A paragraph. One that reads right to left (more Arabic or Hebrew letters than
 * left-to-right ones: indra-ocr's rtl_base) is a bidi paragraph, laid out and
 * aligned from the right; its text stays in logical order, as Word stores it.
 */
const para = (text: string, style?: string, extra = '') => {
  const pPr =
    (style ? `<w:pStyle w:val="${style}"/>` : '') +
    extra +
    (text && rtlBase(text) ? '<w:bidi/>' : '');
  return `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ''}${text ? run(text) : ''}</w:p>`;
};

const BULLET = /^[•●○◦■▪▫–—\-*·→]\s+/u;

function docxTable(t: Table): string {
  const width = Math.max(1, ...t.rows.map((r) => r.reduce((n, c) => n + c.colspan, 0)));
  const colW = Math.floor(9000 / width);
  const rows = t.rows.map((r) => {
    const header = r.some((c) => c.header);
    const cells = r.map(
      (c) =>
        `<w:tc><w:tcPr><w:tcW w:w="${colW * c.colspan}" w:type="dxa"/>${c.colspan > 1 ? `<w:gridSpan w:val="${c.colspan}"/>` : ''}</w:tcPr>` +
        `<w:p>${c.text && rtlBase(c.text) ? '<w:pPr><w:bidi/></w:pPr>' : ''}${c.text ? run(c.text, header ? '<w:b/>' : '') : ''}</w:p></w:tc>`,
    );
    const missing = width - r.reduce((n, c) => n + c.colspan, 0);
    for (let i = 0; i < missing; i++)
      cells.push(`<w:tc><w:tcPr><w:tcW w:w="${colW}" w:type="dxa"/></w:tcPr><w:p/></w:tc>`);
    return `<w:tr>${header ? '<w:trPr><w:tblHeader/></w:trPr>' : ''}${cells.join('')}</w:tr>`;
  });
  return (
    '<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="0" w:type="auto"/></w:tblPr>' +
    `<w:tblGrid>${`<w:gridCol w:w="${colW}"/>`.repeat(width)}</w:tblGrid>` +
    rows.join('') +
    '</w:tbl>'
  );
}

/** One page's blocks as WordprocessingML body content. */
function docxPage(p: PageResult): string[] {
  const out: string[] = [];
  p.blocks.forEach((b, k) => {
    const md = b.markdown;
    if (!md) return; // dropped furniture
    switch (blockType(p, k)) {
      case 'Picture':
        break; // a figure region: no text, and the lab exports no image
      case 'SectionHeader':
        out.push(para(md.replace(/^#+ /, ''), 'Heading2'));
        break;
      case 'Equation':
        for (const l of md.split('\n')) out.push(para(l.slice(2, -2), 'Equation'));
        break;
      case 'Table': {
        const t = parseTable(md);
        if (!t) out.push(para(md));
        else {
          if (t.title) out.push(para(t.title, 'Caption'));
          out.push(docxTable(t), para(''));
        }
        break;
      }
      case 'ListGroup':
        for (const item of md.split('\n'))
          out.push(
            BULLET.test(item)
              ? para(
                  item.replace(BULLET, ''),
                  'ListParagraph',
                  '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>',
                )
              : para(item, 'ListParagraph'),
          );
        break;
      case 'TableOfContents':
      case 'Form':
        for (const l of b.text.split('\n')) out.push(para(l));
        break;
      case 'Caption':
        out.push(para(md, 'Caption'));
        break;
      case 'Footnote':
        out.push(para(md, 'Footnote'));
        break;
      case 'PageHeader':
      case 'PageFooter':
        out.push(para(md, 'Furniture'));
        break;
      default:
        out.push(para(md));
    }
  });
  return out;
}

const style = (id: string, name: string, pPr: string, rPr: string, extra = '') =>
  `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/>${extra}<w:qFormat/>` +
  `<w:pPr>${pPr}</w:pPr><w:rPr>${rPr}</w:rPr></w:style>`;

const DOCX_STYLES =
  XML_HEAD +
  `<w:styles xmlns:w="${W}">` +
  '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/><w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="en-US"/></w:rPr></w:rPrDefault>' +
  '<w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="264" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>' +
  '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>' +
  style(
    'Heading2',
    'heading 2',
    '<w:keepNext/><w:spacing w:before="240" w:after="80"/><w:outlineLvl w:val="1"/>',
    '<w:b/><w:sz w:val="28"/><w:szCs w:val="28"/>',
  ) +
  style('Caption', 'caption', '', '<w:i/><w:sz w:val="20"/><w:szCs w:val="20"/>') +
  style('Footnote', 'Footnote', '', '<w:sz w:val="18"/><w:szCs w:val="18"/>') +
  style(
    'Furniture',
    'Page header or footer',
    '',
    '<w:color w:val="6A7184"/><w:sz w:val="18"/><w:szCs w:val="18"/>',
  ) +
  style(
    'Equation',
    'Equation',
    '<w:jc w:val="center"/>',
    '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/>',
  ) +
  style('ListParagraph', 'List Paragraph', '<w:spacing w:after="40"/><w:ind w:left="720"/>', '') +
  '<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:tblPr><w:tblBorders>' +
  ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
    .map((s) => `<w:${s} w:val="single" w:sz="4" w:space="0" w:color="B9BFCC"/>`)
    .join('') +
  '</w:tblBorders><w:tblCellMar><w:left w:w="80" w:type="dxa"/><w:right w:w="80" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>' +
  '</w:styles>';

const DOCX_NUMBERING =
  XML_HEAD +
  `<w:numbering xmlns:w="${W}"><w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="singleLevel"/>` +
  '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/><w:lvlJc w:val="left"/>' +
  '<w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum>' +
  '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>';

/** The document as DOCX: headings, paragraphs, lists, tables; a page break between PDF pages. */
export function documentDocx(doc: ExportDoc, opts: ZipOptions = {}): Uint8Array {
  const body: string[] = [];
  doc.pages.forEach((p, i) => {
    if (i > 0) body.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
    body.push(...docxPage(p));
  });
  if (!body.length) body.push('<w:p/>');
  const docXml =
    XML_HEAD +
    `<w:document xmlns:w="${W}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>` +
    body.join('') +
    '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>' +
    '</w:body></w:document>';
  const title = xmlText(baseName(doc.file));
  return zip(
    {
      '[Content_Types].xml':
        XML_HEAD +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
        '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>' +
        '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
        '</Types>',
      '_rels/.rels':
        XML_HEAD +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
        '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>' +
        '</Relationships>',
      'docProps/core.xml':
        XML_HEAD +
        '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">' +
        `<dc:title>${title}</dc:title><dc:creator>${xmlText(doc.engine)}</dc:creator></cp:coreProperties>`,
      'word/document.xml': docXml,
      'word/_rels/document.xml.rels':
        XML_HEAD +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
        '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>' +
        '</Relationships>',
      'word/styles.xml': DOCX_STYLES,
      'word/numbering.xml': DOCX_NUMBERING,
    },
    opts,
  );
}

// --- ZIP of everything ---------------------------------------------------------------

/**
 * Every format of the document in one ZIP (named after the PDF): md, paginated
 * md, html, json, chunks, Indra JSONL, txt, docx, the tables (CSV + XLSX) and,
 * when given, the searchable PDF.
 */
export function documentZip(
  doc: ExportDoc,
  searchablePdf?: Uint8Array | null,
  opts: ZipOptions = {},
): Uint8Array {
  const name = baseName(doc.file);
  const files: Record<string, string | Uint8Array> = {
    [`${name}.md`]: datalabMarkdown(doc) + '\n',
    [`${name}.paginated.md`]: datalabMarkdown(doc, { paginate: true }),
    [`${name}.html`]: documentHtml(doc),
    [`${name}.json`]: JSON.stringify(documentJson(doc), null, 2) + '\n',
    [`${name}.chunks.json`]: JSON.stringify(documentChunks(doc), null, 2) + '\n',
    [`${name}.jsonl`]:
      doc.pages.map((p) => JSON.stringify(pageJson(doc.file, p))).join('\n') + '\n',
    [`${name}.txt`]: doc.pages.map(pageText).join('\n\n') + '\n',
    [`${name}.docx`]: documentDocx(doc, opts),
  };
  const xlsx = tablesXlsx(doc, opts);
  if (xlsx) files[`${name}.tables.xlsx`] = xlsx;
  for (const t of tablesCsv(doc)) files[`tables/${t.name}`] = t.csv;
  if (searchablePdf) files[`${name}.searchable.pdf`] = searchablePdf;
  return zip(files, opts);
}
