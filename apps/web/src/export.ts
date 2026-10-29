// The Download menu's formats (docs/indra-pwa/03-output-formats.md). Text formats
// come from @ocr-lab/formats directly; DOCX, XLSX, CSV and ZIP load their chunk
// on first use ('@ocr-lab/formats/office', precached by the service worker, so
// it works offline); the searchable PDF is made by the viewer worker, which has
// PDFium. Every file is a local blob: nothing is uploaded.

import { pageJson, pageText } from '@ocr-lab/engine-api';
import {
  baseName,
  csv,
  datalabMarkdown,
  documentChunks,
  documentHtml,
  documentJson,
  documentTables,
  tableGrid,
  type DocTable,
  type ExportDoc,
} from '@ocr-lab/formats';
import { needsLayer } from '@ocr-lab/formats/searchable';
import { getViewer } from './runtime/viewer';

export type ExportKind =
  | 'md'
  | 'md-paged'
  | 'html'
  | 'json'
  | 'chunks'
  | 'jsonl'
  | 'txt'
  | 'docx'
  | 'csv'
  | 'xlsx'
  | 'pdf'
  | 'zip';

export type ExportGroup = 'Documents' | 'Tables' | 'Data' | 'All';

export interface ExportItem {
  kind: ExportKind;
  group: ExportGroup;
  label: string;
  /** Short name for the Download button ("Download Word"). */
  short: string;
  hint: string;
}

export const EXPORTS: ExportItem[] = [
  {
    kind: 'docx',
    group: 'Documents',
    label: 'Word document',
    short: 'Word',
    hint: '.docx with headings, paragraphs, lists and tables',
  },
  {
    kind: 'pdf',
    group: 'Documents',
    label: 'Searchable PDF',
    short: 'PDF',
    hint: '.pdf: the same pages, with text you can select, copy and search',
  },
  { kind: 'md', group: 'Documents', label: 'Markdown', short: 'Markdown', hint: '.md' },
  {
    kind: 'md-paged',
    group: 'Documents',
    label: 'Markdown with page breaks',
    short: 'Markdown',
    hint: '.md, a separator between pages',
  },
  { kind: 'html', group: 'Documents', label: 'Web page', short: 'HTML', hint: '.html' },
  {
    kind: 'txt',
    group: 'Documents',
    label: 'Plain text',
    short: 'text',
    hint: '.txt, line by line',
  },
  {
    kind: 'xlsx',
    group: 'Tables',
    label: 'Excel',
    short: 'Excel',
    hint: '.xlsx, one sheet per table',
  },
  {
    kind: 'csv',
    group: 'Tables',
    label: 'CSV',
    short: 'CSV',
    hint: '.csv, zipped when there are several tables',
  },
  {
    kind: 'json',
    group: 'Data',
    label: 'JSON blocks',
    short: 'JSON',
    hint: '.json: blocks with types, positions and sections',
  },
  {
    kind: 'chunks',
    group: 'Data',
    label: 'JSON chunks',
    short: 'chunks',
    hint: '.json: flat blocks, for search and AI tools',
  },
  {
    kind: 'jsonl',
    group: 'Data',
    label: 'JSON lines, per page',
    short: 'JSONL',
    hint: '.jsonl: every line with its box and confidence',
  },
  { kind: 'zip', group: 'All', label: 'Everything', short: 'all', hint: '.zip of every format' },
];

/** Every page was read from the PDF's own text: the PDF is already searchable. */
export const alreadySearchable = (doc: ExportDoc) =>
  doc.pages.length > 0 && !doc.pages.some(needsLayer);

/** The open PDF a run was made from (the searchable PDF needs it). */
export interface PdfSource {
  file: File;
  password: string | null;
}

/** Why a format cannot be exported now, or null when it can. */
export function unavailable(
  kind: ExportKind,
  doc: ExportDoc,
  pdf: PdfSource | null,
): string | null {
  if (!doc.pages.length) return 'No page is read yet';
  if ((kind === 'csv' || kind === 'xlsx') && !documentTables(doc.pages).length)
    return 'No tables in the pages read';
  if (kind === 'pdf' && !pdf) return 'Open the PDF this was made from';
  return null;
}

export interface ExportFile {
  name: string;
  blob: Blob;
}

const text = (s: string, type: string) => new Blob([s], { type: `${type};charset=utf-8` });
const binary = (b: Uint8Array, type: string) => new Blob([b as Uint8Array<ArrayBuffer>], { type });

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

async function searchable(doc: ExportDoc, pdf: PdfSource | null): Promise<Uint8Array | null> {
  if (!pdf || !doc.pages.some(needsLayer)) return null;
  const bytes = new Uint8Array(await pdf.file.arrayBuffer());
  return (await getViewer().searchablePdf(bytes, pdf.password, doc.pages)).pdf;
}

/** Make one export file (local, in memory). */
export async function exportFile(
  kind: ExportKind,
  doc: ExportDoc,
  pdf: PdfSource | null,
): Promise<ExportFile> {
  const name = baseName(doc.file);
  switch (kind) {
    case 'md':
      return { name: `${name}.md`, blob: text(datalabMarkdown(doc), 'text/markdown') };
    case 'md-paged':
      return {
        name: `${name}.paginated.md`,
        blob: text(datalabMarkdown(doc, { paginate: true }), 'text/markdown'),
      };
    case 'html':
      return { name: `${name}.html`, blob: text(documentHtml(doc), 'text/html') };
    case 'json':
      return {
        name: `${name}.json`,
        blob: text(JSON.stringify(documentJson(doc), null, 2) + '\n', 'application/json'),
      };
    case 'chunks':
      return {
        name: `${name}.chunks.json`,
        blob: text(JSON.stringify(documentChunks(doc), null, 2) + '\n', 'application/json'),
      };
    case 'jsonl':
      return {
        name: `${name}.jsonl`,
        blob: text(
          doc.pages.map((p) => JSON.stringify(pageJson(doc.file, p))).join('\n') + '\n',
          'application/jsonl',
        ),
      };
    case 'txt':
      return {
        name: `${name}.txt`,
        blob: text(doc.pages.map(pageText).join('\n\n') + '\n', 'text/plain'),
      };
    case 'pdf': {
      if (!pdf) throw new Error(unavailable('pdf', doc, pdf)!);
      // Every page had its own text: the PDF is searchable as it is.
      if (alreadySearchable(doc))
        return {
          name: `${name}.pdf`,
          blob: new Blob([pdf.file], { type: 'application/pdf' }),
        };
      const out = (await searchable(doc, pdf))!;
      return { name: `${name}.searchable.pdf`, blob: binary(out, 'application/pdf') };
    }
  }
  const office = await import('@ocr-lab/formats/office');
  switch (kind) {
    case 'docx':
      return { name: `${name}.docx`, blob: binary(office.documentDocx(doc), DOCX) };
    case 'xlsx': {
      const x = office.tablesXlsx(doc);
      if (!x) throw new Error('no tables');
      return { name: `${name}.tables.xlsx`, blob: binary(x, XLSX) };
    }
    case 'csv': {
      const files = office.tablesCsv(doc);
      if (files.length === 1)
        return { name: `${name}.${files[0]!.name}`, blob: text(files[0]!.csv, 'text/csv') };
      return { name: `${name}.tables.zip`, blob: binary(office.csvZip(files), 'application/zip') };
    }
    default:
      return {
        name: `${name}.zip`,
        blob: binary(office.documentZip(doc, await searchable(doc, pdf)), 'application/zip'),
      };
  }
}

/** One table as its own file (Tables tab). */
export async function tableFile(
  t: DocTable,
  i: number,
  doc: ExportDoc,
  kind: 'csv' | 'xlsx',
): Promise<ExportFile> {
  const name = `${baseName(doc.file)}.table-${i + 1}-page-${t.page + 1}`;
  if (kind === 'csv')
    return { name: `${name}.csv`, blob: text(csv(tableGrid(t).grid), 'text/csv') };
  const office = await import('@ocr-lab/formats/office');
  return { name: `${name}.xlsx`, blob: binary(office.tablesXlsxOf([t])!, XLSX) };
}

/** A table as tab-separated text: pastes into a spreadsheet as cells. */
export const tableTsv = (t: DocTable) =>
  tableGrid(t)
    .grid.map((r) => r.map((c) => c.replace(/[\t\r\n]+/g, ' ')).join('\t'))
    .join('\n');
