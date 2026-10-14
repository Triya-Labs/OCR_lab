// The Export menu's formats (docs/indra-pwa/03-output-formats.md). Text formats
// come from @ocr-lab/formats directly; DOCX, XLSX, CSV and ZIP load their chunk
// on first use ('@ocr-lab/formats/office', precached by the service worker, so
// it works offline); the searchable PDF is made by the viewer worker, which has
// PDFium. Every file is a local blob: nothing is uploaded.

import { pageJson, pageText } from '@ocr-lab/engine-api';
import {
  baseName,
  datalabMarkdown,
  documentChunks,
  documentHtml,
  documentJson,
  documentTables,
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

export interface ExportItem {
  kind: ExportKind;
  label: string;
  hint: string;
}

export const EXPORTS: ExportItem[] = [
  { kind: 'md', label: 'Markdown', hint: '.md, as indra-ocr writes it' },
  { kind: 'md-paged', label: 'Markdown, paginated', hint: '.md with Datalab page delimiters' },
  { kind: 'html', label: 'HTML', hint: '.html, Datalab-style blocks' },
  { kind: 'json', label: 'JSON block tree', hint: '.json, Datalab/marker blocks in PDF points' },
  { kind: 'chunks', label: 'Chunks', hint: '.json, flat blocks for RAG' },
  { kind: 'jsonl', label: 'Indra JSONL', hint: '.jsonl, as indra-ocr --format json writes it' },
  { kind: 'txt', label: 'Plain text', hint: '.txt, one line per detected line' },
  { kind: 'docx', label: 'Word', hint: '.docx: headings, paragraphs, lists, tables' },
  { kind: 'xlsx', label: 'Tables as Excel', hint: '.xlsx, one sheet per table' },
  { kind: 'csv', label: 'Tables as CSV', hint: '.csv per table (zipped when several)' },
  { kind: 'pdf', label: 'Searchable PDF', hint: '.pdf with invisible text on OCR pages' },
  { kind: 'zip', label: 'Everything', hint: '.zip of every format' },
];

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
  if (kind === 'pdf') {
    if (!pdf) return 'Open the PDF this run was made from';
    if (!doc.pages.some(needsLayer))
      return 'Every page was read from its text layer: the PDF is already searchable';
  }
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
      const out = await searchable(doc, pdf);
      if (!out) throw new Error(unavailable('pdf', doc, pdf) ?? 'nothing to add');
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
