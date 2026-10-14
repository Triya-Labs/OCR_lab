// Ported from indra_ocr/pipeline.py (indra-ocr 0.3.1, https://github.com/datalab-to/indra).
// Modified from the original (Apache-2.0): ONNX Runtime calls go through an
// injected session interface (onnxruntime-web in the browser and in Node);
// file and image loading are left to the caller.

import { decode, inkF32, pageToInput, type DetBox } from './det_post';
import {
  resize,
  rot90,
  rotationMatrix2D,
  warpAffineF32Constant,
  warpAffineU8Replicate,
  type GrayF32,
  type GrayU8,
} from './imgops';
import { pageBlocks, pageMarkdown, splitBlocks, TABLE, type Block } from './layout_post';
import {
  argmax,
  BLOCK_CLASSES,
  decodeBlocksOrder,
  decodeOrder,
  lineFeatures,
  N_FEATS,
  orderXycut,
  type Box,
} from './order_post';
import { meanF32, medianF32, pairwiseSumF32, pyRound } from './pymath';
import { pyRoundTo, pySplitJoin, pyStrip } from './pystr';
import { cropLines, PAD_X, padBatch, widthBatches } from './rec_preproc';
import type { Vocab } from './vocab';

const f32 = Math.fround; // module-local (see imgops.ts)

/** A recognized line below this confidence (mean CTC peak probability) gets no text. */
export const MIN_CONF = 0.5;

/** A token: (vocab id, page x) from the recognizer, (char, page x) from the CJK recognizer. */
export type Token = [number | string, number];

/** (text, confidence, tokens) per line, as OrtOCR.recognize returns. */
export type RecLine = [string, number, Token[]];

/**
 * One line of a recognizer batch: CTC greedy decoding of the best ids (`seq`,
 * `pm` = their probabilities, `n` valid timesteps), with each kept token's page
 * x from its timestep mapped back through the crop.
 */
export function ctcLine(
  seq: ArrayLike<number>,
  pm: ArrayLike<number>,
  n: number,
  box: ArrayLike<number>,
  cropWidth: number,
  stride: number,
  vocab: Vocab,
  asChars: boolean,
): RecLine {
  const t: number[] = [];
  for (let i = 0; i < n; i++) {
    if (seq[i] !== 0 && (i === 0 || seq[i] !== seq[i - 1])) t.push(i);
  }
  const x0 = box[0]!;
  const y0 = box[1]!;
  const x1 = box[2]!;
  const y1 = box[3]!;
  const h = Math.max(1, y1 - y0);
  const ix0 = Math.floor(x0 - PAD_X * h);
  const cw = Math.ceil(x1 + PAD_X * h) - ix0;
  const f = cw / cropWidth;
  const ids = t.map((i) => seq[i]!);
  const toks: Token[] = t.map((i, k) => [
    asChars ? vocab.chars[ids[k]! - 1]! : ids[k]!,
    ix0 + (i + 0.5) * stride * f,
  ]);
  const conf = t.length ? meanF32(t.map((i) => pm[i]!)) : 0;
  return conf >= MIN_CONF ? [vocab.decode(ids), conf, toks] : ['', conf, []];
}

// ---------------------------------------------------------------------------
// Assembly: gutter cuts, line splits, reading order, markdown (pure)
// ---------------------------------------------------------------------------

export const ADAPTIVE_MIN_H = 9.0;
export const ADAPTIVE_TARGET_H = 12.0;
export const SPLIT_GAP = 3.0;
export const CELL_GAP = 1.8;
export const GUTTER_GAP = 1.6;
export const GUTTER_EDGES = 3;
export const ADAPTIVE_MAX_SIDE = 2048;
export const ORIENT_SIDE = 768;
export const ORIENT_MIN = 0.95;
export const DESKEW_MAX = 5.0;
export const DESKEW_MIN = 0.3;

/** A token of a line: (vocab id | char, page x) or, from a PDF text layer, (char, x, content index). */
export type AnyToken = Token | [string, number, number];
export type AnyRecLine = [string, number, AnyToken[]];

/** One page line in reading order, as indra-ocr's Line. */
export interface Line {
  box: number[];
  text: string;
  conf: number;
}

/** The order model's outputs for a page, and how it ordered it. */
export interface OrderResult {
  order: number[];
  /** (cls logits [n, C], same-block logits [n, n], table logits or null) with layout heads. */
  layout: { cls: Float32Array; same: Float32Array; tab: Float32Array[] | null } | null;
  /** Pairwise order logits [n, n]. */
  logits: Float32Array | null;
}

export interface Page {
  lines: Line[];
  timings: Record<string, number>;
  markdown: string | null;
  source: string;
  note: string;
  blocks: Block[];
  rotation: number;
  skew: number;
  /** Per block, the indices of its lines in `lines` (reading order); not in indra-ocr's output. */
  blockLines?: number[][];
  /** Per block, its part of `markdown` ('' for dropped furniture); not in indra-ocr's output. */
  blockMarkdown?: string[];
}

export function pageText(page: Page): string {
  return page.lines.map((l) => l.text).join('\n');
}

/** The pure (model-free) parts of OrtOCR that assemble a page from recognized lines. */
export class Assembler {
  constructor(
    readonly vocab: Vocab,
    readonly furniture = false,
  ) {}

  isSpace(tok: number | string): boolean {
    return tok === ' ' || tok === this.vocab.index.get(' ');
  }

  /** Text of tokens: (vocab id, x) from the recognizer, (char, x, ...) otherwise. */
  decodeTokens(toks: AnyToken[]): string {
    if (toks.length && typeof toks[0]![0] === 'string') {
      return pySplitJoin(toks.map((tk) => tk[0]).join(''));
    }
    return this.vocab.decode(toks.map((tk) => tk[0] as number));
  }

  /** Per line, the x positions of gaps that sit on a column gutter. */
  gutterCuts(boxes: Box[], rec: AnyRecLine[]): number[][] {
    return boxes.map((b, i) => {
      const h = Math.max(1.0, f32(b[3]! - b[1]!));
      const xs = rec[i]![2].filter((tk) => !this.isSpace(tk[0])).map((tk) => tk[1]);
      const mine: number[] = [];
      const tol = f32(0.5 * h);
      for (let k = 0; k + 1 < xs.length; k++) {
        const a = xs[k]!;
        const c = xs[k + 1]!;
        if (c - a <= GUTTER_GAP * h) continue;
        const gl = f32(a + 0.35 * h);
        const gr = f32(c - 0.35 * h);
        let near = 0;
        boxes.forEach((o, j) => {
          if (j === i) return;
          if (Math.abs(f32(o[2]! - gl)) < tol || Math.abs(f32(o[0]! - gr)) < tol) near++;
        });
        if (near >= GUTTER_EDGES) mine.push((a + c) / 2);
      }
      return mine;
    });
  }

  /**
   * Cut a line where neighbouring characters are more than `gap` line heights
   * apart, or at the given x positions. Returns [(box, text, tokens)]. Box
   * values are float32 (every caller stores them in a float32 array).
   */
  splitLine(
    box: Box,
    toks: AnyToken[],
    gap: number,
    at?: number[] | null,
  ): [number[], string, AnyToken[]][] {
    const h = Math.max(1.0, f32(box[3]! - box[1]!));
    const segs: AnyToken[][] = [[]];
    let prev: number | null = null;
    const cuts = (at ?? []).slice().sort((a, b) => a - b);
    for (const tk of toks) {
      const x = tk[1];
      if (!this.isSpace(tk[0])) {
        const p = prev;
        if (p !== null && (x - p > gap * h || cuts.some((c) => p < c && c < x))) segs.push([]);
        prev = x;
      }
      segs[segs.length - 1]!.push(tk);
    }
    const b4 = [box[0]!, box[1]!, box[2]!, box[3]!];
    if (segs.length === 1) return [[b4, this.decodeTokens(toks), toks]];
    const out: [number[], string, AnyToken[]][] = [];
    for (const sg of segs) {
      const text = pyStrip(this.decodeTokens(sg));
      const xs = sg.filter((tk) => !this.isSpace(tk[0])).map((tk) => tk[1]);
      if (text && xs.length) {
        // max(np.float32, float) compares in float32; the float32 array rounds the winner.
        const bx = [
          Math.max(b4[0]!, f32(Math.min(...xs) - 0.35 * h)),
          b4[1]!,
          Math.min(b4[2]!, f32(Math.max(...xs) + 0.35 * h)),
          b4[3]!,
        ];
        out.push([bx, text, sg]);
      }
    }
    return out;
  }

  /**
   * Lines -> split at wide gaps -> reading order -> markdown. `order` runs the
   * reading order (the order model) on the split lines; `pdfOrderCoherent`
   * decides whether a text layer's content order is kept (contentOrder).
   */
  async assemble(
    wh: [number, number],
    boxes0: Box[],
    rec0: AnyRecLine[],
    t: Record<string, number>,
    order: (boxes: Box[], texts: string[], wh: [number, number]) => Promise<OrderResult>,
    opts: {
      contentOrder?: boolean;
      tableHeads?: boolean;
      pdfOrderCoherent?: (boxes: Box[], logits: Float32Array | null) => boolean;
    } = {},
  ): Promise<Page> {
    const t0 = now();
    let boxes: Box[] = [];
    let rec: AnyRecLine[] = [];
    const cuts = boxes0.length ? this.gutterCuts(boxes0, rec0) : [];
    boxes0.forEach((b, i) => {
      const [, conf, toks] = rec0[i]!;
      for (const [bx, tx, tk] of this.splitLine(b, toks, SPLIT_GAP, cuts[i])) {
        boxes.push(bx.map(f32));
        rec.push([tx, conf, tk]);
      }
    });
    let texts = rec.map((r) => r[0]);
    let res = await order(boxes, texts, wh);
    if (opts.tableHeads && res.layout?.tab) {
      // The table heads learned one line per cell, but the detector can join
      // cells: split table lines into cells, then run the order model again.
      const C = BLOCK_CLASSES.length;
      const isTable = boxes.map((_, i) => argmax(res.layout!.cls, i * C, C) === TABLE);
      if (isTable.some(Boolean)) {
        const nb: Box[] = [];
        const nrec: AnyRecLine[] = [];
        boxes.forEach((b, i) => {
          const r = rec[i]!;
          const parts: [Box, string, AnyToken[]][] = isTable[i]
            ? this.splitLine(b, r[2], CELL_GAP)
            : [[b, r[0], r[2]]];
          for (const [bx, tx, tk] of parts) {
            nb.push(Array.from(bx as ArrayLike<number>, f32));
            nrec.push([tx, r[1], tk]);
          }
        });
        if (nb.length !== boxes.length) {
          boxes = nb;
          rec = nrec;
          texts = rec.map((r) => r[0]);
          res = await order(boxes, texts, wh);
        }
      }
    }
    let ord = res.order;
    let note = 'order=model';
    if (opts.contentOrder && boxes.length > 1) {
      const keys = rec.map((r) => {
        const idx = r[2]
          .filter((tk) => tk.length > 2)
          .map((tk) => (tk as [string, number, number])[2]);
        return idx.length ? Math.min(...idx) : null;
      });
      if (keys.every((k) => k !== null)) {
        const pdf = keys.map((_, i) => i).sort((a, b) => keys[a]! - keys[b]!);
        const n = boxes.length;
        let sub: Float32Array | null = null;
        if (res.logits) {
          sub = new Float32Array(n * n);
          pdf.forEach((i, a) => pdf.forEach((j, b) => (sub![a * n + b] = res.logits![i * n + j]!)));
        }
        if (
          opts.pdfOrderCoherent?.(
            pdf.map((i) => boxes[i]!),
            sub,
          )
        ) {
          ord = pdf;
          note = 'order=pdf';
        }
      }
    }
    t.order_ms = now() - t0;
    t.total_ms = Object.entries(t)
      .filter(([k]) => k !== 'total_ms')
      .reduce((s, [, v]) => s + v, 0);
    const lines = ord.map((i) => ({
      box: Array.from({ length: 4 }, (_, k) => pyRoundTo(boxes[i]![k]!, 1)),
      text: rec[i]![0],
      conf: pyRoundTo(rec[i]![1], 4),
    }));
    let md: string | null = null;
    let blocks: Block[] = [];
    let blockLines: number[][] | undefined;
    let blockMarkdown: string[] | undefined;
    if (res.layout) {
      const { cls, same, tab } = res.layout;
      blocks = pageBlocks(boxes, texts, ord, cls, same);
      const pos = new Map(ord.map((i, k) => [i, k]));
      blockLines = splitBlocks(ord, same, boxes.length).map((blk) => blk.map((i) => pos.get(i)!));
      // Inside tables, labels split cells at smaller gaps (CELL_GAP).
      const cells = new Map<number, [Box, string][]>(
        boxes.map((b, i) => [
          i,
          this.splitLine(b, rec[i]![2], CELL_GAP).map(([bx, tx]) => [bx, tx] as [Box, string]),
        ]),
      );
      blockMarkdown = [];
      md = pageMarkdown(boxes, texts, ord, cls, same, this.furniture, cells, tab, blockMarkdown);
    } else if (boxes.length < 2) {
      md = texts.join('\n');
    }
    return {
      lines,
      timings: t,
      markdown: md,
      source: 'ocr',
      note,
      blocks,
      rotation: 0,
      skew: 0,
      ...(blockLines ? { blockLines, blockMarkdown } : {}),
    };
  }
}

const now = () => performance.now();

/**
 * A box of the page that rotatePage(.., degrees) made, mapped back to the page
 * before it: the bounding box of the four mapped corners, clipped to it.
 */
export function unrotateBox(
  box: ArrayLike<number>,
  degrees: number,
  wh: [number, number],
): number[] {
  const [w, h] = wh;
  const M = rotationMatrix2D(w / 2, h / 2, -degrees, 1.0);
  const x0 = box[0]!;
  const y0 = box[1]!;
  const x1 = box[2]!;
  const y1 = box[3]!;
  // c = M @ [[x0, x1, x0, x1], [y0, y0, y1, y1], [1, 1, 1, 1]] (float64 matmul)
  const xs = [x0, x1, x0, x1];
  const ys = [y0, y0, y1, y1];
  const cx = xs.map((x, k) => M[0]! * x + M[1]! * ys[k]! + M[2]!);
  const cy = xs.map((x, k) => M[3]! * x + M[4]! * ys[k]! + M[5]!);
  const clip = (v: number, hi: number) => Math.min(Math.max(v, 0), hi);
  return [
    pyRoundTo(clip(Math.min(...cx), w), 1),
    pyRoundTo(clip(Math.min(...cy), h), 1),
    pyRoundTo(clip(Math.max(...cx), w), 1),
    pyRoundTo(clip(Math.max(...cy), h), 1),
  ];
}

// ---------------------------------------------------------------------------
// Page geometry: orientation input, deskew
// ---------------------------------------------------------------------------

/**
 * np.arange(start, stop, step) for float64: length ceil((stop - start) / step),
 * values start, start + step, then start + i * delta with delta = (start + step) - start
 * (numpy's DOUBLE_fill), which is not always exactly step.
 */
export function npArange(start: number, stop: number, step: number): number[] {
  const n = Math.max(0, Math.ceil((stop - start) / step));
  if (n === 0) return [];
  const second = start + step;
  const delta = second - start;
  const out = [start];
  if (n > 1) out.push(second);
  for (let i = 2; i < n; i++) out.push(start + i * delta);
  return out;
}

/** Degrees (counter-clockwise) that straighten the text rows of a page. */
export function estimateSkew(gray: GrayU8, side = 800): number {
  const { width: w, height: h } = gray;
  const s = side / Math.max(h, w);
  const sw = Math.max(1, pyRound(w * s));
  const sh = Math.max(1, pyRound(h * s));
  const small = resize(gray, sw, sh, 'area');
  const ink = new Float32Array(sw * sh);
  for (let i = 0; i < ink.length; i++) ink[i] = f32(f32(255 - small.data[i]!) / 255);
  if (meanF32(ink) < f32(0.003)) return 0.0; // a blank page
  const img = { width: sw, height: sh, data: ink };
  const p = new Float32Array(sh);
  const d = new Float32Array(Math.max(0, sh - 1));
  const buf = new Float32Array(sw * sh);
  const memo = new Map<number, number>(); // the fine search starts on a coarse angle
  const sharpness = (a: number): number => {
    const hit = memo.get(a);
    if (hit !== undefined) return hit;
    const r = warpAffineF32Constant(img, rotationMatrix2D(sw / 2, sh / 2, a, 1.0), undefined, buf);
    for (let y = 0; y < sh; y++) p[y] = pairwiseSumF32(r.data, y * sw, sw);
    for (let y = 0; y + 1 < sh; y++) {
      const v = f32(p[y + 1]! - p[y]!);
      d[y] = f32(v * v);
    }
    const v = pairwiseSumF32(d);
    memo.set(a, v);
    return v;
  };
  // max(..., key=sharpness): the first of equal maxima.
  const best = (angles: number[]): number => {
    let arg = angles[0]!;
    let top = sharpness(arg);
    for (const a of angles.slice(1)) {
      const v = sharpness(a);
      if (v > top) {
        top = v;
        arg = a;
      }
    }
    return arg;
  };
  const coarse = best(npArange(-DESKEW_MAX, DESKEW_MAX + 1e-6, 0.5));
  return best(npArange(coarse - 0.5, coarse + 0.5 + 1e-6, 0.1));
}

/** The page rotated by `degrees` counter-clockwise about its centre (same size). */
export function rotatePage(gray: GrayU8, degrees: number): GrayU8 {
  const { width: w, height: h } = gray;
  return warpAffineU8Replicate(gray, rotationMatrix2D(w / 2, h / 2, degrees, 1.0));
}

/** [side, side] float32 ink map (1 = ink): long side scaled to `side`, padded. */
export function orientInput(gray: GrayU8, side = ORIENT_SIDE): Float32Array {
  const { width: w, height: h } = gray;
  const s = side / Math.max(h, w);
  const sw = Math.max(1, pyRound(w * s));
  const sh = Math.max(1, pyRound(h * s));
  const small = resize(gray, sw, sh, 'area');
  const out = new Float32Array(side * side);
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) out[y * side + x] = inkF32(small.data[y * sw + x]!);
  }
  return out;
}

/**
 * The long side of the adaptive second detection pass, or null: with 8+ lines
 * whose median height is under ADAPTIVE_MIN_H input pixels, detect again at a
 * larger size (up to ADAPTIVE_MAX_SIDE).
 */
export function adaptiveLongSide(boxes: DetBox[], longSide: number): number | null {
  if (boxes.length < 8) return null;
  const medH = medianF32(boxes.map((b) => f32(b[3] - b[1])));
  if (!(medH < ADAPTIVE_MIN_H)) return null;
  const target = Math.min(ADAPTIVE_MAX_SIDE, (longSide * ADAPTIVE_TARGET_H) / Math.max(medH, 1.0));
  const ls = Math.floor(Math.trunc(target) / 32) * 32;
  return ls > longSide ? ls : null;
}

/** Detector boxes back in page pixels (boxes[:, :4] /= s, a float32 division), clipped to the page. */
export function boxesToPage(boxes: DetBox[], scale: number, w: number, h: number): DetBox[] {
  const s = f32(scale);
  const clip = (v: number, hi: number) => Math.min(Math.max(v, 0), hi);
  return boxes.map((b) => [
    clip(f32(b[0] / s), w),
    clip(f32(b[1] / s), h),
    clip(f32(b[2] / s), w),
    clip(f32(b[3] / s), h),
    b[4],
  ]);
}

// ---------------------------------------------------------------------------
// OrtOCR: the models
// ---------------------------------------------------------------------------

/** An input tensor (converted to the runtime's own tensor type by the session). */
export interface InTensor {
  type: 'float32' | 'int64' | 'bool';
  data: Float32Array | BigInt64Array | Uint8Array;
  dims: number[];
}

/** An output tensor (onnxruntime-web's Tensor satisfies this). */
export interface OutTensor {
  data: unknown;
  dims: readonly number[];
  /** The element type (onnxruntime-web: 'float32', 'int64', 'bool', ...). */
  type?: string;
}

/** One ONNX model session; outputs in the graph's order are `outputNames`. */
export interface OcrSession {
  readonly outputNames: readonly string[];
  run(feeds: Record<string, InTensor>): Promise<Record<string, OutTensor>>;
}

export interface OcrModels {
  det: OcrSession;
  rec: OcrSession;
  order?: OcrSession | null;
  orient?: OcrSession | null;
  /** script.onnx + rec_cjk.onnx: lines with Chinese characters go to rec_cjk. */
  script?: OcrSession | null;
  recCjk?: OcrSession | null;
}

/** meta.json of a model folder. */
export interface OcrMeta {
  det_long_side: number;
  rec_height: number;
  vocab: string;
  vocab_cjk?: string;
}

/** The math reader (S9): line flags from crops, then LaTeX readings. */
export interface MathHook {
  flags(crops: GrayF32[]): Promise<boolean[]>;
  read(gray: GrayU8, boxes: Box[]): Promise<[string, number][]>;
}
export const MATH_MIN_CONF = 0.9;

export interface OcrOptions {
  adaptive?: boolean;
  /** Tables from the order model's table heads (indra-ocr's load() never enables it). */
  tableHeads?: boolean;
  /** Keep page headers and footers in the markdown. */
  furniture?: boolean;
  math?: MathHook | null;
}

const f32t = (data: Float32Array, dims: number[]): InTensor => ({ type: 'float32', data, dims });
const i64t = (v: number[]): InTensor => ({
  type: 'int64',
  data: BigInt64Array.from(v.map(BigInt)),
  dims: [v.length],
});

function outputs(sess: OcrSession, res: Record<string, OutTensor>): OutTensor[] {
  return sess.outputNames.map((n) => res[n]!);
}

/** The OCR pipeline: line detection, CTC line recognition, reading order and layout. */
export class OrtOCR {
  readonly vocab: Vocab;
  readonly vocabCjk: Vocab | null;
  readonly longSide: number;
  readonly height: number;
  readonly adaptive: boolean;
  readonly tableHeads: boolean;
  readonly asm: Assembler;
  readonly math: MathHook | null;
  /**
   * Per-stage wall time (ms) summed over pages, for benchmarks. `assemble`
   * includes the order_* stages (the reading order runs inside it).
   */
  readonly stageMs: Record<string, number> = {};
  /**
   * Called as a page enters each stage (orient, det, rec, order; the Converter
   * adds text and render). It may throw to abandon the page (cancellation).
   */
  onStage: ((stage: string) => void) | null = null;

  constructor(
    readonly models: OcrModels,
    meta: OcrMeta,
    vocabs: { vocab: Vocab; vocabCjk?: Vocab | null },
    opts: OcrOptions = {},
  ) {
    this.vocab = vocabs.vocab;
    this.vocabCjk = models.script && models.recCjk ? (vocabs.vocabCjk ?? null) : null;
    if (models.script && models.recCjk && !this.vocabCjk)
      throw new Error('rec_cjk needs vocab_cjk');
    this.longSide = meta.det_long_side;
    this.height = meta.rec_height;
    this.adaptive = opts.adaptive ?? true;
    this.tableHeads = opts.tableHeads ?? false;
    this.asm = new Assembler(this.vocab, opts.furniture ?? false);
    this.math = opts.math ?? null;
  }

  private tick(stage: string, t0: number): number {
    const ms = now() - t0;
    this.stageMs[stage] = (this.stageMs[stage] ?? 0) + ms;
    return ms;
  }

  async detectAt(gray: GrayU8, longSide: number): Promise<{ boxes: DetBox[]; scale: number }> {
    let t0 = now();
    const { x, scale } = pageToInput(gray, longSide);
    this.tick('det_pre', t0);
    t0 = now();
    const sess = this.models.det;
    const out = outputs(sess, await sess.run({ x: f32t(x.data, [1, 1, x.height, x.width]) }))[0]!;
    this.tick('det_run', t0);
    t0 = now();
    const [, , oh, ow] = out.dims as number[];
    const boxes = decode(out.data as Float32Array, oh!, ow!);
    this.tick('det_post', t0);
    return { boxes, scale };
  }

  /** Line boxes in page pixels (x0, y0, x1, y1, score; float32 values). */
  async detect(gray: GrayU8): Promise<DetBox[]> {
    let { boxes, scale } = await this.detectAt(gray, this.longSide);
    const ls = this.adaptive ? adaptiveLongSide(boxes, this.longSide) : null;
    if (ls !== null) ({ boxes, scale } = await this.detectAt(gray, ls));
    return boxesToPage(boxes, scale, gray.width, gray.height);
  }

  /** Per line crop: does it hold Chinese characters (script.onnx)? */
  async hanziLines(crops: GrayF32[], batch = 64): Promise<boolean[]> {
    const out = new Array<boolean>(crops.length).fill(false);
    const sess = this.models.script!;
    for (const idx of widthBatches(
      crops.map((c) => c.width),
      batch,
    )) {
      const b = padBatch(idx.map((j) => crops[j]!));
      const p = outputs(
        sess,
        await sess.run({ x: f32t(b.data, b.dims), widths: i64t(b.widths) }),
      )[0]!.data as Float32Array;
      idx.forEach((j, k) => (out[j] = p[k]! > f32(0.5)));
    }
    return out;
  }

  /** (text, confidence, tokens) per line; a line under MIN_CONF comes back empty. */
  async recognize(gray: GrayU8, boxes: Box[], batch = 64): Promise<RecLine[]> {
    let t0 = now();
    const crops = cropLines(gray, boxes, this.height);
    this.tick('rec_crop', t0);
    const out: RecLine[] = crops.map(() => ['', 0.0, []]);
    const all = crops.map((_, i) => i);
    let groups: [OcrSession, Vocab, number[], boolean][] = [
      [this.models.rec, this.vocab, all, false],
    ];
    if (this.vocabCjk && crops.length) {
      t0 = now();
      const hanzi = await this.hanziLines(crops, batch);
      this.tick('rec_script', t0);
      groups = [
        [this.models.rec, this.vocab, all.filter((j) => !hanzi[j]), false],
        [this.models.recCjk!, this.vocabCjk, all.filter((j) => hanzi[j]), true],
      ];
    }
    for (const [sess, vocab, sel, asChars] of groups) {
      for (const part of widthBatches(
        sel.map((j) => crops[j]!.width),
        batch,
      )) {
        const idx = part.map((i) => sel[i]!);
        const b = padBatch(idx.map((j) => crops[j]!));
        t0 = now();
        const res = await sess.run({ x: f32t(b.data, b.dims), widths: i64t(b.widths) });
        this.tick('rec_run', t0);
        t0 = now();
        const [best, pmax, lengths] = outputs(sess, res);
        const T = best!.dims[1]!;
        const ids = best!.data as BigInt64Array;
        const pm = pmax!.data as Float32Array;
        const len = lengths!.data as BigInt64Array;
        const stride = b.dims[3] / Math.max(T, 1);
        idx.forEach((j, k) => {
          const seq = Array.from(ids.subarray(k * T, (k + 1) * T), Number);
          out[j] = ctcLine(
            seq,
            pm.subarray(k * T, (k + 1) * T),
            Number(len[k]!),
            boxes[j]!,
            crops[j]!.width,
            stride,
            vocab,
            asChars,
          );
        });
        this.tick('rec_post', t0);
      }
    }
    if (this.math && crops.length) {
      const flags = await this.math.flags(crops);
      const math = all.filter((j) => flags[j]);
      if (math.length) {
        const read = await this.math.read(
          gray,
          math.map((j) => boxes[j]!),
        );
        math.forEach((j, k) => {
          const [text, conf] = read[k]!;
          // Only a confident reading with math replaces the line (one token holds it).
          if (text.includes('$') && conf >= MATH_MIN_CONF) {
            const xc = f32(boxes[j]![0]! + boxes[j]![2]!) / 2;
            out[j] = [text, 1.0, [[text, xc]]];
          }
        });
      }
    }
    return out;
  }

  /** Reading order and, with layout heads, (cls, same, tab) and the pairwise order logits. */
  async readingOrder(boxes: Box[], texts: string[], wh: [number, number]): Promise<OrderResult> {
    const n = boxes.length;
    const sess = this.models.order;
    if (n < 2 || !sess) return { order: n ? orderXycut(boxes) : [], layout: null, logits: null };
    let t0 = now();
    const f = lineFeatures(boxes, wh, texts);
    this.tick('order_feats', t0);
    t0 = now();
    const res = outputs(
      sess,
      await sess.run({
        feats: f32t(f, [1, n, N_FEATS]),
        mask: { type: 'bool', data: new Uint8Array(n).fill(1), dims: [1, n] },
      }),
    );
    this.tick('order_run', t0);
    t0 = now();
    const a = res[0]!.data as Float32Array;
    try {
      if (res.length >= 3) {
        const cls = res[1]!.data as Float32Array;
        const same = res[2]!.data as Float32Array;
        let tab: Float32Array[] | null = null;
        if (res.length > 3 && this.tableHeads) {
          const t = res[3]!.data as Float32Array;
          tab = [0, 1, 2].map((k) => t.slice(k * n * n, (k + 1) * n * n));
        }
        const order = decodeBlocksOrder(a, same, boxes, cls);
        return { order, layout: { cls, same, tab }, logits: a };
      }
      return { order: decodeOrder(a, n), layout: null, logits: a };
    } finally {
      this.tick('order_decode', t0);
    }
  }

  /** Quarter turns (counter-clockwise) the page content is turned by (orient.onnx). */
  async orientation(gray: GrayU8): Promise<number> {
    const sess = this.models.orient;
    if (!sess) return 0;
    let t0 = now();
    const x = orientInput(gray);
    this.tick('orient_pre', t0);
    t0 = now();
    const p = outputs(sess, await sess.run({ x: f32t(x, [1, 1, ORIENT_SIDE, ORIENT_SIDE]) }))[0]!
      .data as Float32Array;
    this.tick('orient_run', t0);
    const k = argmax(p, 0, p.length);
    return p[k]! > f32(ORIENT_MIN) ? k : 0;
  }

  /** The page turned upright and straightened: (page, quarter turns undone, degrees of skew undone). */
  async upright(gray: GrayU8, turn = true): Promise<{ gray: GrayU8; k: number; skew: number }> {
    const k = turn ? await this.orientation(gray) : 0;
    let t0 = now();
    if (k) {
      gray = rot90(gray, -k);
      this.tick('rot90', t0);
    }
    t0 = now();
    let a = estimateSkew(gray);
    this.tick('skew_estimate', t0);
    if (Math.abs(a) >= DESKEW_MIN) {
      t0 = now();
      gray = rotatePage(gray, a);
      this.tick('skew_rotate', t0);
    } else a = 0.0;
    return { gray, k, skew: a };
  }

  /** OCR of a page image. turn=false: the page is known to be upright (orient.onnx is not asked). */
  async ocr(page: GrayU8, turn = true): Promise<Page> {
    const t: Record<string, number> = {};
    this.onStage?.('orient');
    let t0 = now();
    const { gray, k, skew } = await this.upright(page, turn);
    t.orient_ms = now() - t0;
    this.onStage?.('det');
    t0 = now();
    const boxes = await this.detect(gray);
    t.det_ms = now() - t0;
    this.onStage?.('rec');
    t0 = now();
    const rec = await this.recognize(gray, boxes);
    t.rec_ms = now() - t0;
    const wh: [number, number] = [gray.width, gray.height];
    this.onStage?.('order');
    t0 = now();
    const out = await this.assemble(wh, boxes, rec, t);
    this.tick('assemble', t0);
    out.rotation = 90 * k;
    out.skew = pyRoundTo(skew, 2);
    if (skew) {
      // boxes back on the page as turned, before the deskew
      for (const ln of out.lines) ln.box = unrotateBox(ln.box, skew, wh);
      for (const b of out.blocks) b.bbox = unrotateBox(b.bbox, skew, wh) as Block['bbox'];
    }
    return out;
  }

  /** Lines -> split at wide gaps -> reading order -> markdown (see Assembler.assemble). */
  assemble(
    wh: [number, number],
    boxes: Box[],
    rec: AnyRecLine[],
    t: Record<string, number>,
    opts: {
      contentOrder?: boolean;
      pdfOrderCoherent?: (boxes: Box[], logits: Float32Array | null) => boolean;
    } = {},
  ): Promise<Page> {
    return this.asm.assemble(wh, boxes, rec, t, (b, tx, w) => this.readingOrder(b, tx, w), {
      ...opts,
      tableHeads: this.tableHeads,
    });
  }
}
