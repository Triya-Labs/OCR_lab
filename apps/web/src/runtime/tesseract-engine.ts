// Tesseract behind the engine contract (S10, architecture §4): the lab's second
// engine, for comparing with Indra. Each page is rendered with PDFium (the same
// render scale rule as Indra: dpi/72, lowered for huge pages) and read by
// Tesseract's LSTM recognizer; its lines and paragraphs become a PageResult
// (lines with boxes and confidences; one Text block per paragraph, so the
// markdown and every export format work). No layout classes, no reading-order
// model, no text layer: Tesseract always OCRs.
// Environment-agnostic: the Tesseract worker (tesseract.js in the browser or in
// Node) is injected, so the page worker and the Node tests run the same code.

import {
  errorPage,
  type EngineOptions,
  type PageProgress,
  type PageResult,
} from '@ocr-lab/engine-api';
import type { GrayImage, Pdfium, PdfDocument } from '@ocr-lab/pdfium';
import type { Worker as TessWorker } from 'tesseract.js';

/** The engine and the languages it read with, e.g. 'tesseract.js@7.0.0 (eng+hin, LSTM)'. */
export const tesseractEngineId = (languages: readonly string[] = []) =>
  `tesseract.js@7.0.0 (${languages.length ? languages.join('+') : 'eng'}, LSTM)`;

export const TESSERACT_ENGINE_ID = tesseractEngineId();

export interface TessBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** What tesseract.js's recognize(..., { blocks: true }) returns, as far as the adapter reads it. */
export interface TessResult {
  blocks:
    | {
        paragraphs: {
          bbox: TessBox;
          lines: { text: string; confidence: number; bbox: TessBox }[];
        }[];
      }[]
    | null;
}

/** A Tesseract worker: tesseract.js `createWorker(...)` fits it. */
export interface TesseractLike {
  recognize(
    image: Uint8Array,
    options: Record<string, unknown>,
    output: { blocks: boolean; text: boolean },
  ): Promise<{ data: TessResult }>;
}

/**
 * A tesseract.js worker as a TesseractLike. tesseract.js accepts encoded image
 * bytes (a Uint8Array) in the browser and in Node, though its typings list
 * Buffer only.
 */
export function fromTesseractJs(w: TessWorker): TesseractLike {
  return {
    recognize: (image, options, output) =>
      w.recognize(image as never, options, output) as unknown as Promise<{ data: TessResult }>,
  };
}

class AbortError extends Error {
  override name = 'AbortError';
}

/** The page as a binary PGM (P5), an image format Tesseract's Leptonica reads natively. */
export function pgm(img: GrayImage): Uint8Array {
  const head = new TextEncoder().encode(`P5\n${img.width} ${img.height}\n255\n`);
  const out = new Uint8Array(head.length + img.data.length);
  out.set(head);
  out.set(img.data, head.length);
  return out;
}

/** px per pt: dpi/72, lowered so the render stays under maxPagePixels (as Indra's page_scale). */
export function renderScale(widthPt: number, heightPt: number, o: EngineOptions): number {
  const k = o.dpi / 72;
  const px = widthPt * k * heightPt * k;
  return px > o.maxPagePixels ? Math.sqrt(o.maxPagePixels / (widthPt * heightPt)) : k;
}

const box = (b: TessBox): number[] => [b.x0, b.y0, b.x1, b.y1];

/** Tesseract's paragraphs and lines as a PageResult. */
export function tessPageResult(
  index: number,
  data: TessResult,
  size: PageResult['size'],
  timings: Record<string, number>,
  note = TESSERACT_ENGINE_ID,
): PageResult {
  const lines: PageResult['lines'] = [];
  const blocks: PageResult['blocks'] = [];
  for (const b of data.blocks ?? [])
    for (const p of b.paragraphs) {
      const idx: number[] = [];
      for (const l of p.lines) {
        const text = l.text.replace(/\s+$/u, '');
        if (!text.trim()) continue;
        idx.push(lines.length);
        lines.push({ box: box(l.bbox), text, conf: Math.round(l.confidence * 10) / 1000 });
      }
      if (!idx.length) continue;
      const texts = idx.map((i) => lines[i]!.text);
      blocks.push({
        label: 'Text',
        bbox: box(p.bbox),
        text: texts.join('\n'),
        lineIdx: idx,
        markdown: texts
          .map((t) => t.trim())
          .join(' ')
          .replace(/(\p{Ll})- (\p{Ll})/gu, '$1$2'),
      });
    }
  return {
    index,
    size,
    source: 'ocr',
    note,
    rotation: 0,
    skew: 0,
    vertical: false,
    lines,
    blocks,
    markdown: blocks.map((b) => b.markdown).join('\n\n'),
    timings,
  };
}

export class TesseractEngine {
  private doc: PdfDocument | null = null;

  constructor(
    readonly tess: TesseractLike,
    readonly options: EngineOptions,
  ) {}

  /** Open a document (closing the previous one). Throws PDFium's typed errors. */
  open(pdfium: Pdfium, bytes: Uint8Array, password: string | null): number {
    this.close();
    this.doc = pdfium.open(bytes, password);
    return this.doc.pageCount;
  }

  async process(
    index: number,
    onProgress: (p: PageProgress) => void,
    cancelled: () => boolean = () => false,
  ): Promise<PageResult> {
    const doc = this.doc;
    if (!doc) throw new Error('no document open');
    const stage = (s: PageProgress['stage']) => {
      if (cancelled()) throw new AbortError('cancelled');
      onProgress({ index, stage: s });
    };
    let size: PageResult['size'] = { widthPt: 0, heightPt: 0, renderScale: 0 };
    try {
      stage('render');
      let t0 = performance.now();
      const page = doc.page(index);
      let gray: GrayImage;
      try {
        const [widthPt, heightPt] = page.size();
        const scale = renderScale(widthPt, heightPt, this.options);
        size = { widthPt, heightPt, renderScale: scale };
        gray = page.renderGray(scale);
      } finally {
        page.close();
      }
      const render_ms = performance.now() - t0;
      stage('rec');
      t0 = performance.now();
      const { data } = await this.tess.recognize(pgm(gray), {}, { blocks: true, text: false });
      const rec_ms = performance.now() - t0;
      return tessPageResult(
        index,
        data,
        size,
        { render_ms, rec_ms, total_ms: render_ms + rec_ms },
        tesseractEngineId(this.options.languages),
      );
    } catch (e) {
      if (e instanceof AbortError) throw e;
      return { ...errorPage(index, e), size };
    }
  }

  close(): void {
    this.doc?.close();
    this.doc = null;
  }
}
