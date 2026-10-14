// Ported from indra_ocr/document.py (indra-ocr 0.3.1, https://github.com/datalab-to/indra).
// Modified from the original (Apache-2.0): PDFs are opened through an injected
// opener (packages/pdfium in the browser and in Node) instead of a file path;
// image files are decoded by the caller (convertImages takes grayscale pages).

import type { DetBox } from './det_post';
import type { GrayU8 } from './imgops';
import { MATH_MIN_CONF, type AnyRecLine, type AnyToken, type OrtOCR, type Page } from './pipeline';
import { bidiClass, cps, isAlphaChar, isSpaceChar, pyStrip } from './pystr';
import { cropLines } from './rec_preproc';
import {
  BROKEN_FONT_MAP,
  pdfOrderCoherent,
  readTextLayer,
  type PageLike,
  type TextLayer,
  type TextLine,
} from './textlayer';

const f32 = Math.fround; // module-local (see imgops.ts)

export const CHECK_DPI = 72.0; // resolution of the render for the text-layer ink checks
export const MAX_PAGE_PIXELS = 100e6; // larger pages render at a lower dpi
export const READABLE_MIN = 0.9; // share of the layer's letters the recognizer must know

export type Mode = 'auto' | 'ocr' | 'text';

/** A file that cannot be read: not a PDF, corrupt, or locked. */
export class InputError extends Error {
  override name = 'InputError';
}

/** Whether the recognizer can read the script of these text-layer runs. */
export function readable(ocr: Pick<OrtOCR, 'vocab' | 'vocabCjk'>, runs: TextLine[]): boolean {
  const letters = runs.flatMap((r) => cps(r.text).filter(isAlphaChar));
  if (!letters.length) return true;
  const cjk = ocr.vocabCjk?.index;
  const known = letters.filter((c) => ocr.vocab.index.has(c) || !!cjk?.has(c)).length;
  return known >= READABLE_MIN * letters.length;
}

/** Unicode bidi base direction: most strong characters are right-to-left. */
export function rightToLeft(tokens: AnyToken[]): boolean {
  let rtl = 0;
  let ltr = 0;
  for (const t of tokens) {
    const s = t[0] as string;
    const b = cps(s).length === 1 ? bidiClass(s) : '';
    if (b === 'R') rtl++;
    else if (b === 'L') ltr++;
  }
  return rtl > ltr;
}

/** A text-layer token: (char, page x in pixels, run index). */
export type RunToken = [string, number, number];

/**
 * Tokens (char, x, content index) per detected line. Each character goes to the
 * smallest detected box that contains its center (a space follows the character
 * before it); inside a line, runs keep the PDF order and are ordered by x.
 * `boxes` are pixels (float32 values), `k` pixels per point.
 */
export function assignRuns(
  runs: TextLine[],
  boxes: ArrayLike<number>[],
  k: number,
): { tokens: RunToken[][]; lost: number } {
  if (!boxes.length) {
    let lost = 0;
    for (const r of runs) for (const [c] of r.chars) if (!isSpaceChar(c)) lost++;
    return { tokens: [], lost };
  }
  // line -> run index -> tokens (insertion-ordered, like the Python dicts)
  const parts = boxes.map(() => new Map<number, RunToken[]>());
  const area = boxes.map((b) => f32(f32(b[2]! - b[0]!) * f32(b[3]! - b[1]!)));
  let lost = 0;
  runs.forEach((run, idx) => {
    let j: number | null = null;
    for (const [c, b] of run.chars) {
      if (!isSpaceChar(c)) {
        const cx = ((b[0] + b[2]) / 2) * k;
        const cy = ((b[1] + b[3]) / 2) * k;
        // float32 boxes against Python floats: numpy compares in float32
        const fx = f32(cx);
        const fy = f32(cy);
        j = null;
        let best = Infinity;
        boxes.forEach((bx, i) => {
          if (bx[0]! <= fx && fx <= bx[2]! && bx[1]! <= fy && fy <= bx[3]! && area[i]! < best) {
            best = area[i]!;
            j = i;
          }
        });
        if (j === null) {
          lost++;
          continue;
        }
        const m = parts[j]!;
        if (!m.has(idx)) m.set(idx, []);
        m.get(idx)!.push([c, cx, idx]);
      } else if (j !== null) {
        const toks = parts[j]!.get(idx)!;
        toks.push([c, toks[toks.length - 1]![1], idx]);
      }
    }
  });
  const tokens = parts.map((line) => {
    const tk: RunToken[] = [];
    const rtl = rightToLeft([...line.values()].flat());
    const key = (i: number) =>
      rtl
        ? -Math.max(...line.get(i)!.map((t) => t[1]))
        : Math.min(...line.get(i)!.map((t) => t[1]));
    const order = [...line.keys()].sort((a, b) => key(a) - key(b)); // stable, like sorted()
    for (const idx of order) {
      if (tk.length) tk.push([' ', tk[tk.length - 1]![1], idx]); // parts of different runs
      tk.push(...line.get(idx)!);
    }
    return tk;
  });
  return { tokens, lost };
}

/** The document calls the Converter needs (packages/pdfium PdfDocument). */
export interface DocLike {
  readonly pageCount: number;
  page(index: number): PageLike;
  close(): void;
}

/** Opens a PDF; throws an error with `code: 'password'` for a locked file (packages/pdfium Pdfium). */
export interface PdfOpener {
  open(bytes: Uint8Array, password?: string | null): DocLike;
}

export interface ConverterOptions {
  dpi?: number;
  /** auto: text layer where sound, OCR elsewhere; ocr: always OCR; text: text layer even when the checks fail. */
  mode?: Mode;
  /** Keep the PDF content order when it is coherent. */
  pdfOrder?: boolean;
  /** OCR detected lines that hold no text-layer characters. */
  imageOcr?: boolean;
  /** Largest render in pixels (default MAX_PAGE_PIXELS); the browser lowers it on small devices. */
  maxPagePixels?: number;
}

const now = () => performance.now();

/** Whole documents: the PDF text layer where it can be trusted, OCR elsewhere. */
export class Converter {
  readonly dpi: number;
  readonly mode: Mode;
  readonly pdfOrder: boolean;
  readonly imageOcr: boolean;
  readonly maxPagePixels: number;

  constructor(
    readonly ocr: OrtOCR,
    opts: ConverterOptions = {},
  ) {
    this.dpi = opts.dpi ?? 200.0;
    this.mode = opts.mode ?? 'auto';
    if (!['auto', 'ocr', 'text'].includes(this.mode)) {
      throw new Error(`mode must be auto, ocr or text, not '${this.mode}'`);
    }
    this.pdfOrder = opts.pdfOrder ?? true;
    this.imageOcr = opts.imageOcr ?? true;
    this.maxPagePixels = opts.maxPagePixels ?? MAX_PAGE_PIXELS;
  }

  /** Pixels per point: the set dpi, lowered for pages past maxPagePixels. */
  pageScale(page: PageLike): number {
    const [w, h] = page.size();
    return Math.min(this.dpi / 72.0, (this.maxPagePixels / Math.max(w * h, 1.0)) ** 0.5);
  }

  async pdfPage(doc: DocLike, index: number): Promise<Page> {
    const page = doc.page(index);
    try {
      const t: Record<string, number> = {};
      let note = 'mode=ocr';
      let turn = true;
      if (this.mode !== 'ocr') {
        this.stage('text');
        const t0 = now();
        const s = CHECK_DPI / 72.0;
        const tl = readTextLayer(page, page.renderGray(s), s);
        t.text_ms = now() - t0;
        // A layer the recognizer cannot read beats OCR, unless its codes are junk.
        const unreadable = tl.reason !== BROKEN_FONT_MAP && !readable(this.ocr, tl.lines);
        if (tl.lines.length && (tl.trusted || this.mode === 'text' || unreadable)) {
          return await this.textPage(page, tl, t);
        }
        note = tl.reason;
        // A layer with a broken font map still places its glyphs: when most run
        // upright, the page is upright (orient.onnx is not asked).
        const st = tl.stats;
        turn = !(tl.reason === BROKEN_FONT_MAP && st.rotated! < 0.5 * st.chars!);
      }
      this.stage('render');
      const t0 = now();
      const gray = page.renderGray(this.pageScale(page));
      t.render_ms = now() - t0;
      const out = await this.ocr.ocr(gray, turn);
      out.timings = { ...t, ...out.timings };
      delete out.timings.total_ms;
      out.timings.total_ms = Object.values(out.timings).reduce((a, b) => a + b, 0);
      out.note = `${note}; ${out.note}`;
      return out;
    } finally {
      page.close();
    }
  }

  private async textPage(page: PageLike, tl: TextLayer, t: Record<string, number>): Promise<Page> {
    const k = this.pageScale(page);
    this.stage('render');
    let t0 = now();
    const gray = page.renderGray(k);
    t.render_ms = now() - t0;
    this.stage('det');
    t0 = now();
    const boxes = await this.ocr.detect(gray);
    t.det_ms = now() - t0;
    const { tokens, lost } = assignRuns(tl.lines, boxes, k);
    const rec: (AnyRecLine | null)[] = boxes.map(() => null);
    const empty: number[] = [];
    tokens.forEach((tk, i) => {
      const text = tk.length ? this.ocr.asm.decodeTokens(tk) : '';
      if (text) rec[i] = [text, 1.0, tk];
      else empty.push(i);
    });
    let source = 'text';
    if (empty.length && this.imageOcr && readable(this.ocr, tl.lines)) {
      this.stage('rec');
      t0 = now();
      const r = await this.ocr.recognize(
        gray,
        empty.map((i) => boxes[i]!),
      );
      empty.forEach((i, n) => {
        if (pyStrip(r[n]![0])) {
          rec[i] = r[n]!;
          source = 'hybrid';
        }
      });
      t.rec_ms = now() - t0;
    }
    if (this.ocr.math) {
      t0 = now();
      await this.readMath(gray, boxes, rec);
      t.math_ms = now() - t0;
    }
    const keep = rec.flatMap((r, i) => (r ? [i] : []));
    this.stage('order');
    const out = await this.ocr.assemble(
      [gray.width, gray.height],
      keep.map((i) => boxes[i]!),
      keep.map((i) => rec[i]!),
      t,
      { contentOrder: this.pdfOrder, pdfOrderCoherent },
    );
    out.source = source;
    if (lost) out.note += `; ${lost} chars outside detected lines`;
    return out;
  }

  /** Report a stage to the OrtOCR's onStage hook (which may throw to cancel). */
  private stage(name: string): void {
    this.ocr.onStage?.(name);
  }

  /**
   * Text-layer lines that hold math (the classifier, on their crops) are read by
   * the math reader instead (S9: OrtOCR.math is a hook until then). The line keeps
   * its place in the content order (its first character's index).
   */
  private async readMath(gray: GrayU8, boxes: DetBox[], rec: (AnyRecLine | null)[]): Promise<void> {
    const math = this.ocr.math!;
    const idx = rec.flatMap((r, i) =>
      r && r[2].length && typeof r[2][0]![0] === 'string' && r[2][0]!.length > 2 ? [i] : [],
    );
    if (!idx.length) return;
    const crops = cropLines(
      gray,
      idx.map((i) => boxes[i]!),
      this.ocr.height,
    );
    const flags = await math.flags(crops);
    const sel = idx.filter((_, n) => flags[n]);
    if (!sel.length) return;
    const read = await math.read(
      gray,
      sel.map((i) => boxes[i]!),
    );
    sel.forEach((i, n) => {
      const [text, conf] = read[n]!;
      // A reading without math, or not confident, leaves the layer's text.
      if (text.includes('$') && conf >= MATH_MIN_CONF) {
        const first = Math.min(...rec[i]![2].map((tk) => (tk as RunToken)[2]));
        const xc = f32(boxes[i]![0] + boxes[i]![2]) / 2;
        rec[i] = [text, 1.0, [[text, xc, first]]];
      }
    });
  }

  /**
   * (page index, Page) for each page of a PDF. A page that fails yields an empty
   * Page whose source is "error" and whose note says why; a file that cannot be
   * opened throws InputError.
   */
  async *convert(
    pdfium: PdfOpener,
    bytes: Uint8Array,
    opts: { name?: string; password?: string | null; maxPages?: number } = {},
  ): AsyncGenerator<[number, Page]> {
    const name = opts.name ?? 'document';
    let doc: DocLike;
    try {
      doc = pdfium.open(bytes, opts.password ?? null);
    } catch (e) {
      const locked = (e as { code?: string }).code === 'password';
      throw new InputError(
        locked
          ? `${name}: password-protected PDF (pass password=, or --password)`
          : `${name}: cannot open the PDF (${(e as Error).message})`,
      );
    }
    try {
      const n = opts.maxPages ? Math.min(doc.pageCount, opts.maxPages) : doc.pageCount;
      for (let i = 0; i < n; i++) yield [i, await safe(() => this.pdfPage(doc, i))];
    } finally {
      doc.close();
    }
  }

  /** (page index, Page) for decoded image pages (every frame of a multi-page TIFF). */
  async *convertImages(pages: GrayU8[], maxPages = 0): AsyncGenerator<[number, Page]> {
    const n = maxPages ? Math.min(pages.length, maxPages) : pages.length;
    for (let i = 0; i < n; i++) yield [i, await safe(() => this.ocr.ocr(pages[i]!))];
  }
}

/** One bad page must not end the document: an empty error page instead. */
async function safe(read: () => Promise<Page>): Promise<Page> {
  try {
    return await read();
  } catch (e) {
    const err = e instanceof Error ? e : new Error(String(e));
    return {
      lines: [],
      timings: { total_ms: 0.0 },
      markdown: '',
      source: 'error',
      note: `${err.name}: ${err.message}`,
      blocks: [],
      rotation: 0,
      skew: 0,
    };
  }
}
