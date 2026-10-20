// The native output formats (docs/indra-pwa/03-output-formats.md §2) of a
// document so far: its pages in order, as far as they are done without a gap.

import type { DocumentResult, PageResult } from './contract';

/** Done pages in reading order, up to the first page not done yet. */
export function donePages(doc: DocumentResult): PageResult[] {
  const order = doc.order ?? Array.from({ length: doc.pageCount }, (_, i) => i);
  return order.slice(0, doc.inOrder).map((i) => doc.pages[i]!);
}

/** The document's markdown (indra-ocr --format md: pages joined by a blank line). */
export function documentMarkdown(doc: DocumentResult): string {
  return donePages(doc)
    .map((p) => p.markdown)
    .filter(Boolean)
    .join('\n\n');
}

/** A page's plain text: one detected line per line, in reading order (Page.text). */
export function pageText(p: PageResult): string {
  return p.lines.map((l) => l.text).join('\n');
}

/** The document as plain text (indra-ocr --format text: pages joined by a blank line). */
export function documentText(doc: DocumentResult): string {
  return donePages(doc).map(pageText).join('\n\n');
}

/** One page as indra-ocr --format json writes it (field for field). */
export function pageJson(file: string, p: PageResult): Record<string, unknown> {
  return {
    file,
    page: p.index,
    source: p.source,
    rotation: p.rotation,
    skew: p.skew,
    vertical: p.vertical ?? false,
    note: p.note,
    lines: p.lines.map((l) => ({ box: l.box, text: l.text, conf: l.conf })),
    markdown: p.markdown,
    blocks: p.blocks.map((b) => ({ label: b.label, bbox: b.bbox, text: b.text })),
    timings: p.timings,
  };
}

/** Indra JSONL: one JSON object per page, one page per line. */
export function documentJsonl(doc: DocumentResult, file: string): string {
  return donePages(doc)
    .map((p) => JSON.stringify(pageJson(file, p)))
    .join('\n');
}
