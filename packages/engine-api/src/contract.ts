// The engine contract (docs/indra-pwa/01-architecture.md §4): what a page worker
// computes for one page, engine-neutral. Indra is the first engine; the lab adds
// others behind the same types.

export type Box = [number, number, number, number];

export type Mode = 'auto' | 'ocr' | 'text';

/** The lab's engines (S10): Indra OCR, and Tesseract to compare with. */
export type EngineId = 'indra' | 'tesseract';

/** Options mirror indra-ocr's Python API one to one, plus lab-only extras. */
export interface EngineOptions {
  /** Which engine reads the pages (default Indra). Tesseract uses only dpi and maxPagePixels. */
  engine?: EngineId;
  mode: Mode;
  /** Render resolution for OCR and detection (Python default 200). */
  dpi: number;
  /** Keep the PDF content order when it is coherent. */
  pdfOrder: boolean;
  /** OCR detected lines that hold no text-layer characters. */
  imageOcr: boolean;
  /** Keep page headers and footers in the markdown. */
  furniture: boolean;
  /** Route lines with Chinese characters to the CJK recognizer (needs the CJK pack). */
  cjk: boolean;
  /** Math as LaTeX (S9; needs the math pack). */
  math: boolean;
  /**
   * Largest render, in pixels: larger pages render at a lower dpi (Python:
   * 100e6). The browser default is device-dependent (poolPlan.maxPagePixels).
   */
  maxPagePixels: number;
}

export const DEFAULT_OPTIONS: EngineOptions = {
  mode: 'auto',
  dpi: 200,
  pdfOrder: true,
  imageOcr: true,
  furniture: false,
  cjk: false,
  math: false,
  maxPagePixels: 100e6,
};

export type Source = 'text' | 'ocr' | 'hybrid' | 'error';

export interface PageResult {
  index: number;
  /** Page size in points (as rendered) and the render scale used (px per pt). */
  size: { widthPt: number; heightPt: number; renderScale: number };
  source: Source;
  note: string;
  rotation: number;
  skew: number;
  /** Reading order; boxes in page pixels (at renderScale). */
  lines: { box: number[]; text: string; conf: number }[];
  /**
   * Layout blocks in reading order; lineIdx indexes `lines`; markdown is the
   * block's part of the page markdown ('' when it is left out, e.g. furniture).
   */
  blocks: { label: string; bbox: number[]; text: string; lineIdx: number[]; markdown: string }[];
  markdown: string;
  /** text_ms, render_ms, orient_ms, det_ms, rec_ms, order_ms, total_ms (what ran). */
  timings: Record<string, number>;
}

/** Pipeline stages a page goes through, reported as it enters each one. */
export type Stage = 'text' | 'render' | 'orient' | 'det' | 'rec' | 'order';

export interface PageProgress {
  index: number;
  stage: Stage;
}

/** An empty result for a page that failed: the document continues. */
export function errorPage(index: number, error: unknown): PageResult {
  const e = error instanceof Error ? error : new Error(String(error));
  return {
    index,
    size: { widthPt: 0, heightPt: 0, renderScale: 0 },
    source: 'error',
    note: `${e.name}: ${e.message}`,
    rotation: 0,
    skew: 0,
    lines: [],
    blocks: [],
    markdown: '',
    timings: { total_ms: 0 },
  };
}

/** The whole document as results stream in. */
export interface DocumentResult {
  pageCount: number;
  /** By page index; null until the page is done. */
  pages: (PageResult | null)[];
  /** Pages done, in any order. */
  done: number;
  /** Pages done from the first one without a gap: what can be shown in order. */
  inOrder: number;
  cancelled: boolean;
  /** Wall time of the run (ms). */
  ms: number;
  /** Pages the run processes, in reading order (default: every page). */
  order?: number[];
}
