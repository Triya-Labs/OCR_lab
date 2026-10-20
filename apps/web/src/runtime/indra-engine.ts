// Indra OCR behind the engine contract (architecture §4): one page at a time
// through packages/indra-ts's Converter, mapped to an engine-neutral PageResult.
// Environment-agnostic: PDFium, the model sessions and the cancel flag are
// injected, so the page worker and the Node tests run the same code.

import {
  errorPage,
  SCRIPT_GROUPS,
  type EngineOptions,
  type PageProgress,
  type PageResult,
  type ScriptGroup,
  type Source,
  type Stage,
} from '@ocr-lab/engine-api';
import {
  Converter,
  MATH_FILES,
  MathReader,
  NgramLM,
  OrtOCR,
  Vocab,
  type DocLike,
  type MathMeta,
  type OcrMeta,
  type OcrSession,
  type Page,
  type PdfOpener,
} from '@ocr-lab/indra-ts';

export const INDRA_ENGINE_ID = 'indra-ocr@1.1.2+models-v1.1.0';
/** What runs saved before S11 (the history) were made with. */
export const INDRA_LEGACY_ENGINE_ID = 'indra-ocr@0.3.1+models-v3.1';

export interface IndraDeps {
  pdfium: PdfOpener;
  /** A session for a model file of the installed packs (det.onnx, rec.onnx, ...). */
  session(name: string): Promise<OcrSession>;
  meta: OcrMeta;
  /** math_meta.json of the math pack (read when the math option is on). */
  mathMeta?(): Promise<MathMeta>;
  /** The bytes of a pack file (the language models: lm.npz, lm_<group>.npz). */
  file(name: string): Promise<Uint8Array>;
  /**
   * A parsed language model, when the caller keeps them across engines (the
   * page worker does: options change, the tables stay). Default: parse file(name).
   */
  lm?(name: string): Promise<NgramLM>;
}

/** The language model file of the base recognizer or of a group's. */
export const lmFile = (group: 'base' | ScriptGroup) =>
  group === 'base' ? 'lm.npz' : `lm_${group}.npz`;

/** Groups with a language model in their pack (models v1.1.0: rtl has none, so it reads greedily). */
export const GROUP_LM: Record<ScriptGroup, boolean> = { cjk: true, rtl: false, world: true };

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

  /**
   * Load the models the options need, as indra-ocr's OrtOCR loads a model
   * directory: the core pack (with its language model); per script group in
   * `options.scripts`, rec_<g>.onnx with meta's vocab_<g> and lm_<g>.npz when
   * the group has one; script.onnx (routing, or only counting lines in
   * scripts without a loaded recognizer); the math pack with math.
   */
  static async create(deps: IndraDeps, options: EngineOptions): Promise<IndraEngine> {
    const meta = deps.meta;
    const groups = scriptGroups(options, meta);
    const lm = deps.lm ?? (async (name: string) => NgramLM.fromNpz(await deps.file(name)));
    const [math, det, rec, order, orient, script, recs, lms] = await Promise.all([
      options.math ? loadMath(deps) : null,
      deps.session('det.onnx'),
      deps.session('rec.onnx'),
      deps.session('order.onnx'),
      deps.session('orient.onnx'),
      // Always loaded (core pack): with no group loaded, Python never runs it; the
      // port then only counts lines per script for Page.unroutedGroups (no effect
      // on the output), which lets the app offer the missing pack.
      deps.session('script.onnx'),
      Promise.all(groups.map((g) => deps.session(`rec_${g}.onnx`))),
      Promise.all(
        (['base', ...groups.filter((g) => GROUP_LM[g])] as const).map(
          async (g) => [g, await lm(lmFile(g))] as const,
        ),
      ),
    ]);
    const ocr = new OrtOCR(
      {
        det,
        rec,
        order,
        orient,
        script,
        groups: Object.fromEntries(groups.map((g, k) => [g, recs[k]!])),
      },
      meta,
      {
        vocab: Vocab.fromJson(meta.vocab),
        groups: Object.fromEntries(groups.map((g) => [g, Vocab.fromJson(meta[`vocab_${g}`]!)])),
      },
      { furniture: options.furniture, math, lms: Object.fromEntries(lms) },
    );
    const conv = new Converter(ocr, {
      mode: options.mode,
      dpi: options.dpi,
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

/** The groups to load: the options' scripts that meta.json has a vocabulary for, in a fixed order. */
export function scriptGroups(options: EngineOptions, meta: OcrMeta): ScriptGroup[] {
  const want = new Set(options.scripts ?? []);
  return SCRIPT_GROUPS.filter((g) => want.has(g) && typeof meta[`vocab_${g}`] === 'string');
}

export function toPageResult(index: number, page: Page, size: PageResult['size']): PageResult {
  const unrouted = Object.entries(page.unroutedGroups ?? {}).filter(([, n]) => n > 0);
  return {
    index,
    size,
    source: page.source as Source,
    note: page.note,
    rotation: page.rotation,
    skew: page.skew,
    vertical: page.vertical ?? false,
    ...(unrouted.length ? { unroutedGroups: Object.fromEntries(unrouted) } : {}),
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
