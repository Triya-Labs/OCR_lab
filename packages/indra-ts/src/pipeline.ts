// Ported from indra_ocr/pipeline.py (indra-ocr 0.3.1, https://github.com/datalab-to/indra).
// Modified from the original (Apache-2.0): ONNX Runtime calls go through an
// injected session interface (onnxruntime-web in the browser and in Node);
// file and image loading are left to the caller.

import { rotationMatrix2D } from './imgops';
import { pageBlocks, pageMarkdown, TABLE, type Block } from './layout_post';
import { argmax, BLOCK_CLASSES, type Box } from './order_post';
import { f32, meanF32 } from './pymath';
import { pyRoundTo, pySplitJoin, pyStrip } from './pystr';
import { PAD_X } from './rec_preproc';
import type { Vocab } from './vocab';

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
    if (res.layout) {
      const { cls, same, tab } = res.layout;
      blocks = pageBlocks(boxes, texts, ord, cls, same);
      // Inside tables, labels split cells at smaller gaps (CELL_GAP).
      const cells = new Map<number, [Box, string][]>(
        boxes.map((b, i) => [
          i,
          this.splitLine(b, rec[i]![2], CELL_GAP).map(([bx, tx]) => [bx, tx] as [Box, string]),
        ]),
      );
      md = pageMarkdown(boxes, texts, ord, cls, same, this.furniture, cells, tab);
    } else if (boxes.length < 2) {
      md = texts.join('\n');
    }
    return { lines, timings: t, markdown: md, source: 'ocr', note, blocks, rotation: 0, skew: 0 };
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
