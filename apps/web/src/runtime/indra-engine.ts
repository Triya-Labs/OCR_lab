// Indra OCR behind the engine contract (architecture §4): one page at a time
// through packages/indra-ts's Converter, mapped to an engine-neutral PageResult.
// Environment-agnostic: PDFium, the model sessions and the cancel flag are
// injected, so the page worker and the Node tests run the same code.

import {
  errorPage,
  type EngineOptions,
  type PageProgress,
  type PageResult,
  type Source,
  type Stage,
} from '@ocr-lab/engine-api';
import {
  Converter,
  MATH_FILES,
  MathReader,
  OrtOCR,
  Vocab,
  type DocLike,
  type MathMeta,
  type OcrMeta,
  type OcrSession,
  type Page,
  type PdfOpener,
} from '@ocr-lab/indra-ts';

export const INDRA_ENGINE_ID = 'indra-ocr@0.3.1+models-v3.1';

export interface IndraDeps {
  pdfium: PdfOpener;
  /** A session for a model file of the installed packs (det.onnx, rec.onnx, ...). */
  session(name: string): Promise<OcrSession>;
  meta: OcrMeta;
  /** math_meta.json of the math pack (read when the math option is on). */
  mathMeta?(): Promise<MathMeta>;
}

class AbortError extends Error {
  override name = 'AbortError';
}

/** True when the page should stop: read at every stage boundary. */
export type CancelCheck = () => boolean;

export class IndraEngine {
  private doc: DocLike | null = null;

  private constructor(
    readonly ocr: OrtOCR,
    readonly conv: Converter,
  ) {}

  /** Load the models the options need (core; plus script + rec_cjk with cjk; the math pack with math). */
  static async create(deps: IndraDeps, options: EngineOptions): Promise<IndraEngine> {
    const math = options.math ? await loadMath(deps) : null;
    const names = ['det.onnx', 'rec.onnx', 'order.onnx', 'orient.onnx'];
    if (options.cjk) names.push('script.onnx', 'rec_cjk.onnx');
    const s = await Promise.all(names.map((n) => deps.session(n)));
    const meta = deps.meta;
    const ocr = new OrtOCR(
      {
        det: s[0]!,
        rec: s[1]!,
        order: s[2]!,
        orient: s[3]!,
        script: options.cjk ? s[4]! : null,
        recCjk: options.cjk ? s[5]! : null,
      },
      meta,
      {
        vocab: Vocab.fromJson(meta.vocab),
        vocabCjk: options.cjk && meta.vocab_cjk ? Vocab.fromJson(meta.vocab_cjk) : null,
      },
      { furniture: options.furniture, math },
    );
    const conv = new Converter(ocr, {
      mode: options.mode,
      dpi: options.dpi,
      pdfOrder: options.pdfOrder,
      imageOcr: options.imageOcr,
      maxPagePixels: options.maxPagePixels,
    });
    return new IndraEngine(ocr, conv);
  }

  /** Open a document (closing the previous one). Throws PDFium's typed errors (code 'password', ...). */
  open(pdfium: PdfOpener, bytes: Uint8Array, password: string | null): number {
    this.close();
    this.doc = pdfium.open(bytes, password);
    return this.doc.pageCount;
  }

  /**
   * One page. A page that fails comes back as an error page; a cancelled one
   * rejects with an AbortError (checked as the page enters each stage).
   */
  async process(
    index: number,
    onProgress: (p: PageProgress) => void,
    cancelled: CancelCheck = () => false,
  ): Promise<PageResult> {
    const doc = this.doc;
    if (!doc) throw new Error('no document open');
    if (cancelled()) throw new AbortError('cancelled');
    this.ocr.onStage = (stage) => {
      if (cancelled()) throw new AbortError('cancelled');
      onProgress({ index, stage: stage as Stage });
    };
    let widthPt = 0;
    let heightPt = 0;
    let renderScale = 0;
    try {
      const p = doc.page(index);
      try {
        [widthPt, heightPt] = p.size();
        renderScale = this.conv.pageScale(p);
      } finally {
        p.close();
      }
      const page = await this.conv.pdfPage(doc, index);
      return toPageResult(index, page, { widthPt, heightPt, renderScale });
    } catch (e) {
      if (e instanceof AbortError) throw e;
      return { ...errorPage(index, e), size: { widthPt, heightPt, renderScale } };
    } finally {
      this.ocr.onStage = null;
    }
  }

  close(): void {
    this.doc?.close();
    this.doc = null;
  }
}

/** The math reader from the math pack's four models and math_meta.json. */
async function loadMath(deps: IndraDeps): Promise<MathReader> {
  if (!deps.mathMeta) throw new Error('the math option needs the math pack');
  const [cls, enc, init, step] = await Promise.all(MATH_FILES.map((n) => deps.session(n)));
  return new MathReader({ cls: cls!, enc: enc!, init: init!, step: step! }, await deps.mathMeta());
}

export function toPageResult(index: number, page: Page, size: PageResult['size']): PageResult {
  return {
    index,
    size,
    source: page.source as Source,
    note: page.note,
    rotation: page.rotation,
    skew: page.skew,
    lines: page.lines,
    blocks: page.blocks.map((b, k) => ({
      ...b,
      lineIdx: page.blockLines?.[k] ?? [],
      markdown: page.blockMarkdown?.[k] ?? '',
    })),
    markdown: page.markdown ?? '',
    timings: page.timings,
  };
}
