// The searchable PDF (docs/indra-pwa/03-output-formats.md §3): the original
// PDF with an invisible text layer on the pages Indra read by OCR. Each line
// becomes one text object in render mode 3, in a generated glyph-less font
// (glyphless.ts: any script), stretched over the line's box. Pages read from
// their text layer are left untouched; on hybrid pages only lines without
// text-layer characters get a layer (the ones Indra OCR'd).
//
// Lines of a vertical page (Chinese, Japanese columns) run top to bottom: the
// characters go down the column, glyph tops to the right, as PDF writers set
// vertical text in a horizontal font. Right-to-left lines are written in visual
// order (indra-ocr's rtl.flip: brackets as the shapes drawn), as PDF producers
// write them; readers turn them back into logical order (PDFium exactly,
// brackets included; pdftotext per word).

import type { PageResult } from '@ocr-lab/engine-api';
import { flip, hasRtl, rtlBase } from '@ocr-lab/indra-ts';
import type { PdfDocument, PdfPage } from '@ocr-lab/pdfium';
import { DESCENT, GLYPH_ADVANCE, UNITS_PER_EM, glyphlessFont } from './glyphless';

type Pt = [number, number];
type Matrix = [number, number, number, number, number, number];

export interface TextLayerStats {
  /** Pages that got a text layer. */
  pages: number;
  /** Lines written. */
  lines: number;
  /** Lines of hybrid pages left out (the text layer already has them). */
  covered: number;
}

/** Pages that get a layer: read by OCR (fully or in part), with lines. */
export const needsLayer = (p: PageResult) =>
  (p.source === 'ocr' || p.source === 'hybrid') && p.size.renderScale > 0 && p.lines.length > 0;

/**
 * Map a point of the page as Indra read it (render pixels, turned upright by
 * `rotation`) back to the render before the turn: np.rot90(gray, -k) undone.
 */
export function unturn(x: number, y: number, k: number, w: number, h: number): Pt {
  switch (((k % 4) + 4) % 4) {
    case 1:
      return [y, h - x];
    case 2:
      return [w - x, h - y];
    case 3:
      return [w - y, x];
    default:
      return [x, y];
  }
}

/** The text matrix that stretches `n` glyph-less characters over a box (corners in page space). */
export function lineMatrix(bl: Pt, br: Pt, tl: Pt, n: number): Matrix {
  const w0 = (n * GLYPH_ADVANCE) / UNITS_PER_EM; // text width at font size 1
  const u: Pt = [br[0] - bl[0], br[1] - bl[1]];
  const v: Pt = [tl[0] - bl[0], tl[1] - bl[1]];
  const d = -DESCENT / UNITS_PER_EM; // baseline above the box bottom by the descent
  return [u[0] / w0, u[1] / w0, v[0], v[1], bl[0] + d * v[0], bl[1] + d * v[1]];
}

/**
 * The characters a line's text object draws, left to right along its baseline:
 * right-to-left text in visual order, a mirrored bracket as its drawn shape.
 */
export function drawnText(text: string): string {
  return hasRtl(text) ? flip(text, true, rtlBase(text)) : text;
}

function pageLayer(
  page: PdfPage,
  p: PageResult,
  add: (text: string, m: Matrix) => void,
): [number, number] {
  const [W, H] = page.size();
  const s = p.size.renderScale;
  const w = Math.ceil(W * s);
  const h = Math.ceil(H * s);
  const [a, b, c, d, e, f] = page.deviceToPageMatrix(w, h);
  const k = Math.round(p.rotation / 90);
  const P = (x: number, y: number): Pt => {
    const [dx, dy] = unturn(x, y, k, w, h);
    return [a * dx + c * dy + e, b * dx + d * dy + f];
  };
  const tp = p.source === 'hybrid' ? page.textPage() : null;
  let lines = 0;
  let covered = 0;
  try {
    for (const l of p.lines) {
      const n = [...l.text].length;
      if (!l.text.trim()) continue;
      const [x0, y0, x1, y1] = l.box as [number, number, number, number];
      if (tp) {
        // The middle of the box: does the text layer already hold characters there?
        const q = [
          P(x0 + 0.1 * (x1 - x0), (3 * y0 + y1) / 4),
          P(x1 - 0.1 * (x1 - x0), (y0 + 3 * y1) / 4),
        ];
        const xs = q.map((v) => v[0]);
        const ys = q.map((v) => v[1]);
        if (
          tp.boundedText(Math.min(...xs), Math.max(...ys), Math.max(...xs), Math.min(...ys)).trim()
        ) {
          covered++;
          continue;
        }
      }
      // A column: the baseline runs down its left edge, glyph tops to the right.
      const m = p.vertical
        ? lineMatrix(P(x0, y0), P(x0, y1), P(x1, y0), n)
        : lineMatrix(P(x0, y1), P(x1, y1), P(x0, y0), n);
      add(drawnText(l.text), m);
      lines++;
    }
  } finally {
    tp?.close();
  }
  return [lines, covered];
}

/**
 * Add the invisible text layer to an open document (edited in place) for the
 * pages that need one. Returns what was written; doc.save() gives the PDF.
 */
export function addTextLayer(doc: PdfDocument, pages: PageResult[]): TextLayerStats {
  const todo = pages.filter(needsLayer);
  const stats: TextLayerStats = { pages: 0, lines: 0, covered: 0 };
  if (!todo.length) return stats;
  const font = doc.loadFont(glyphlessFont(todo.flatMap((p) => p.lines.map((l) => l.text))));
  try {
    for (const p of todo) {
      const page = doc.page(p.index);
      try {
        const [lines, covered] = pageLayer(page, p, (text, m) => page.addText(font, text, m));
        stats.covered += covered;
        if (!lines) continue;
        page.generateContent();
        stats.pages++;
        stats.lines += lines;
      } finally {
        page.close();
      }
    }
    return stats;
  } finally {
    font.close();
  }
}

/** The searchable PDF: the document with its text layer, saved (the document is edited in place). */
export function searchablePdf(
  doc: PdfDocument,
  pages: PageResult[],
): { pdf: Uint8Array; stats: TextLayerStats } {
  const stats = addTextLayer(doc, pages);
  return { pdf: doc.save(), stats };
}
