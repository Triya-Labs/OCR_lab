// Indra's tables: the markdown of a Table block is HTML that layout_post.ts
// writes (`<table>`, one `<tr>` per row, `<th>` for the first row of a table
// with several rows, `colspan`, cell text escaped with htmlEscape), optionally
// after a title line. This parses that exact markup back into rows; it is not a
// general HTML parser.

import type { PageResult } from '@ocr-lab/engine-api';

/** Text for an HTML text node or a double-quoted attribute. */
export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** The inverse of Indra's htmlEscape (&, <, >). */
export function unescapeHtml(s: string): string {
  return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

export interface Cell {
  text: string;
  colspan: number;
  header: boolean;
}

export interface Table {
  /** A title line Indra put before the table ('' when none). */
  title: string;
  rows: Cell[][];
}

const ROW = /<tr>([\s\S]*?)<\/tr>/g;
const CELL = /<(th|td)(?: colspan="(\d+)")?>([\s\S]*?)<\/\1>/g;

/** The table in a Table block's markdown, or null when it holds none (a one-line table). */
export function parseTable(markdown: string): Table | null {
  const at = markdown.indexOf('<table>');
  if (at < 0) return null;
  const title = markdown.slice(0, at).trim();
  const rows: Cell[][] = [];
  for (const [, row] of markdown.slice(at).matchAll(ROW))
    rows.push(
      [...row!.matchAll(CELL)].map(([, tag, span, text]) => ({
        text: unescapeHtml(text!),
        colspan: span ? Number(span) : 1,
        header: tag === 'th',
      })),
    );
  return { title, rows };
}

/** Columns of the table: the widest row, counting spans. */
export function tableWidth(t: Table): number {
  return Math.max(0, ...t.rows.map((r) => r.reduce((n, c) => n + c.colspan, 0)));
}

/**
 * The table as a rectangular grid: a spanning cell's text sits in its first
 * column and the columns it spans are empty (spans are listed for XLSX merges).
 */
export function tableGrid(t: Table): { grid: string[][]; spans: [number, number, number][] } {
  const width = tableWidth(t);
  const spans: [number, number, number][] = [];
  const grid = t.rows.map((r, ri) => {
    const out: string[] = [];
    for (const c of r) {
      if (c.colspan > 1) spans.push([ri, out.length, c.colspan]);
      out.push(c.text, ...new Array<string>(c.colspan - 1).fill(''));
    }
    while (out.length < width) out.push('');
    return out;
  });
  return { grid, spans };
}

/** The table as HTML, in the marker/Datalab shape (`<table><tbody>…`). */
export function tableHtml(t: Table): string {
  const rows = t.rows.map(
    (r) =>
      '<tr>' +
      r
        .map((c) => {
          const tag = c.header ? 'th' : 'td';
          const span = c.colspan > 1 ? ` colspan="${c.colspan}"` : '';
          return `<${tag}${span}>${escapeHtml(c.text)}</${tag}>`;
        })
        .join('') +
      '</tr>',
  );
  return `<table><tbody>${rows.join('')}</tbody></table>`;
}

/** RFC 4180 CSV (CRLF line ends; fields quoted when they need it). */
export function csv(grid: string[][]): string {
  const field = (s: string) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  return grid.map((r) => r.map(field).join(',') + '\r\n').join('');
}

export interface DocTable extends Table {
  /** PDF page index and block index on that page. */
  page: number;
  block: number;
}

/** Every table of the pages, in reading order. */
export function documentTables(pages: PageResult[]): DocTable[] {
  const out: DocTable[] = [];
  for (const p of pages)
    p.blocks.forEach((b, k) => {
      if (b.label !== 'Table') return;
      const t = parseTable(b.markdown);
      if (t && t.rows.length) out.push({ ...t, page: p.index, block: k });
    });
  return out;
}
