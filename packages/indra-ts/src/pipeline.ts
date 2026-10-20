// Ported from indra_ocr/pipeline.py (indra-ocr 1.1.2, https://github.com/datalab-to/indra).
// Modified from the original (Apache-2.0): ONNX Runtime calls go through an
// injected session interface (onnxruntime-web in the browser and in Node);
// file and image loading are left to the caller; no thread pool (one page
// worker is one thread). Lab extras that change no output: per-stage timings
// (stageMs, onStage), Page.blockLines / blockMarkdown, Page.unroutedGroups.

import { decode, inkF32, pageToInput, type DetBox } from './det_post';
import {
  connectedComponents8,
  resize,
  rot90,
  rotationMatrix2D,
  warpRowSumsU8,
  warpAffineU8Replicate,
  type GrayF32,
  type GrayU8,
} from './imgops';
import { pageBlocks, pageMarkdown, splitBlocks, TABLE, type Block } from './layout_post';
import { beamSearch, type NgramLM } from './lm';
import {
  argmax,
  argsortStable,
  BLOCK_CLASSES,
  decodeBlocksOrder,
  decodeOrder,
  GRID_LABELS,
  lineFeatures,
  N_FEATS,
  orderXycut,
  xycutBlocks,
  type Box,
} from './order_post';
import { meanF32, medianF32, pyRound } from './pymath';
import { cps, isAlphaChar, pyRoundTo, pySplitJoin, pyStrip } from './pystr';
import { cropLines, lineDarkness, PAD_X, padBatch, widthBatches } from './rec_preproc';
import { flip, hasRtl, isRtl } from './rtl';
import { Vocab } from './vocab';

const f32 = Math.fround; // module-local (see imgops.ts)

/** A recognized line below this confidence (mean CTC peak probability) gets no text. */
export const MIN_CONF = 0.5;

/**
 * A token: (vocab id, page x) from the main recognizer, (char, page x) from a
 * group recognizer (characters, in visual order for right-to-left text).
 */
export type Token = [number | string, number];

/** (text, confidence, tokens) per line, as OrtOCR.recognize returns. */
export type RecLine = [string, number, Token[]];

/**
 * One line of a recognizer batch: CTC greedy decoding of the best ids (`seq`,
 * `pm` = their probabilities, `n` valid timesteps), with each kept token's page
 * x from its timestep mapped back through the crop. `lm`: the beam search with
 * a language model for a line under its gate (the tokens and their x come from
 * the beam; the confidence stays the greedy one).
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
  lm?: { run: () => [number[], number[]]; gate: number } | null,
): RecLine {
  let t: number[] = [];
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
  let ids = t.map((i) => seq[i]!);
  const conf = t.length ? meanF32(t.map((i) => pm[i]!)) : 0;
  if (lm && MIN_CONF <= conf && conf < lm.gate) [ids, t] = lm.run();
  const toks: Token[] = t.map((i, k) => [
    asChars ? vocab.chars[ids[k]! - 1]! : ids[k]!,
    ix0 + (i + 0.5) * stride * f,
  ]);
  return conf >= MIN_CONF ? [vocab.decode(ids), conf, toks] : ['', conf, []];
}

// ---------------------------------------------------------------------------
// Constants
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
/** orient.onnx class (5-class models): the page is set in vertical columns. */
export const VERTICAL = 4;
/** Beam search with a language model reads a recognizer's lines under this confidence. */
export const LM_GATE = 0.9;
export const LM_ALPHA = 0.5;
export const LM_BETA = 1.5;
export const LM_BEAM = 8;
export const LM_CAND_FLOOR = 3e-3;
export const OUT_GREEDY = ['ids', 'conf', 'lengths'] as const;
export const OUT_LM = ['blank', 'topv', 'topi'] as const;
/** Recognizer groups in script.onnx's class order, unless meta.json names them (script_groups). */
export const GROUPS = ['base', 'cjk', 'rtl', 'other'] as const;
/** A line goes to one recognizer when the classifier is surer than this. */
export const ROUTE_SURE = 0.95;
export const PICTURE_MIN = 0.5;
export const PICTURE_MIN_AREA = 0.004;
/** Degrees of tilt searched (quarter turns cover the rest). */
export const DESKEW_MAX = 45.0;
export const DESKEW_MIN = 0.3;
/** The skew search and orient.onnx read a preview of at most this many pixels a side. */
export const PREVIEW_SIDE = 1600;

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
  /** Set in vertical columns: read turned a quarter turn; boxes on the page as it is (rotation 0). */
  vertical: boolean;
  /** Per block, the indices of its lines in `lines` (reading order); not in indra-ocr's output. */
  blockLines?: number[][];
  /** Per block, its part of `markdown` ('' for dropped furniture); not in indra-ocr's output. */
  blockMarkdown?: string[];
  /**
   * Lab extra (not in indra-ocr, no effect on the output): per script group the
   * line classifier saw without a loaded recognizer, its number of lines (read
   * by the base recognizer), e.g. { rtl: 12 }.
   */
  unroutedGroups?: Record<string, number>;
}

export function pageText(page: Page): string {
  return page.lines.map((l) => l.text).join('\n');
}

/** Page.pictures: picture regions in reading order ([x0, y0, x1, y1] pixels); markdown names them picture-<k>. */
export function pagePictures(page: Page): number[][] {
  return page.blocks.filter((b) => b.label === 'Picture').map((b) => b.bbox);
}

// ---------------------------------------------------------------------------
// tidy_lines: leader-only lines and lone list markers
// ---------------------------------------------------------------------------

export const LEADER_CHARS = new Set('.·…‥_-–—=');
export const DASHES = new Set('-–—');
export const BULLETS = new Set('•◦▪▫●○■□‣⁃∙*');
/** A numbered list marker: "1.", "12)", "a.", "B)", "(3)", "(b)", "(iv)" (Python \d: Unicode digits). */
export const ENUMERATOR =
  /^(?:(?:\p{Nd}{1,3}|[A-Za-z])[.)]|\((?:\p{Nd}{1,3}|[A-Za-z]|[ivxlcIVXLC]{1,5})\))$/u;
export const MARKER_GAP = 2.5;

/**
 * Drop lines of leader characters only and join lone list markers to their
 * item (pipeline.tidy_lines). `boxes` are float32 values and are changed in
 * place, like the numpy array; returns the kept boxes and lines.
 */
export function tidyLines(
  boxes: number[][],
  rec0: AnyRecLine[],
  rtl = false,
  space: number | null = null,
): [number[][], AnyRecLine[]] {
  const n = rec0.length;
  const keep = new Array<boolean>(n).fill(true);
  const rec = rec0.slice();
  const h = boxes.map((b) => f32(b[3]! - b[1]!));
  const w = boxes.map((b) => f32(b[2]! - b[0]!));
  rec.forEach(([text], i) => {
    const core = cps(text).filter((c) => c !== ' ');
    if (core.length && core.every((c) => LEADER_CHARS.has(c))) {
      const wide = w[i]! >= f32(3 * h[i]!);
      if (core.length >= 3 || wide || !core.some((c) => DASHES.has(c))) keep[i] = false;
    }
  });
  for (let i = 0; i < n; i++) {
    const [text, , toks] = rec[i]!;
    const t = pyStrip(text);
    if (!keep[i] || !(BULLETS.has(t) || ENUMERATOR.test(t))) continue;
    let best = -1;
    let bestGap = 0;
    for (let j = 0; j < n; j++) {
      if (j === i || !keep[j] || !pyStrip(rec[j]![0])) continue;
      const bi = boxes[i]!;
      const bj = boxes[j]!;
      const ov = f32(Math.min(bi[3]!, bj[3]!) - Math.max(bi[1]!, bj[1]!));
      if (ov < f32(0.5 * Math.min(h[i]!, h[j]!))) continue;
      const gap = rtl ? f32(bi[0]! - bj[2]!) : f32(bj[0]! - bi[2]!);
      if (
        f32(-0.3 * h[i]!) <= gap &&
        gap <= f32(MARKER_GAP * Math.max(h[i]!, h[j]!)) &&
        (best < 0 || gap < bestGap)
      ) {
        best = j;
        bestGap = gap;
      }
    }
    if (best < 0) continue;
    const [tj, cj, kj0] = rec[best]!;
    let kj = kj0;
    const chars = kj.length > 0 && typeof kj[0]![0] === 'string';
    const sp: string | number | null = chars ? ' ' : space;
    // same kind of tokens (text-layer chars or recognizer ids) only
    if (!rtl && toks.length && kj.length && sp !== null) {
      if ((typeof toks[0]![0] === 'string') === chars) {
        const x = f32(boxes[i]![2]! + boxes[best]![0]!) / 2;
        const lastTok = toks[toks.length - 1]!;
        const marker = [sp, x, ...lastTok.slice(2)] as AnyToken;
        kj = [...toks, marker, ...kj];
      }
    }
    rec[best] = [`${t} ${pyStrip(tj)}`, cj, kj];
    const bi = boxes[i]!;
    const bb = boxes[best]!;
    boxes[best] = [
      Math.min(bi[0]!, bb[0]!),
      Math.min(bi[1]!, bb[1]!),
      Math.max(bi[2]!, bb[2]!),
      Math.max(bi[3]!, bb[3]!),
    ];
    keep[i] = false;
  }
  const idx = keep.flatMap((k, i) => (k ? [i] : []));
  return [idx.map((i) => boxes[i]!), idx.map((i) => rec[i]!)];
}

// ---------------------------------------------------------------------------
// Assembly: gutter cuts, line splits, reading order, markdown (pure)
// ---------------------------------------------------------------------------

/** A Python value in a numpy comparison: float32 (np.float32) or float64 (a Python float). */
type Num = { v: number; f32: boolean };
const lessThan = (a: Num, b: Num) => (a.f32 || b.f32 ? f32(a.v) < f32(b.v) : a.v < b.v);
const pyMin = (a: Num, b: Num) => (lessThan(b, a) ? b : a);
const pyMax = (a: Num, b: Num) => (lessThan(a, b) ? b : a);

/** The pure (model-free) parts of OrtOCR that assemble a page from recognized lines. */
export class Assembler {
  /**
   * Set by assemble: the page reads right to left (OrtOCR._page_rtl). Python's
   * _decode reads it, so decodeTokens outside assemble sees the last page's.
   */
  pageRtl = false;

  constructor(
    readonly vocab: Vocab,
    readonly furniture = false,
  ) {}

  isSpace(tok: number | string): boolean {
    return tok === ' ' || tok === this.vocab.index.get(' ');
  }

  /**
   * Text of tokens: (vocab id, x) from the main recognizer, (char, x) from a
   * group recognizer (NFC, and right-to-left text flipped by the page
   * direction), or (char, x, content index) from a PDF text layer.
   */
  decodeTokens(toks: AnyToken[], pageRtl = this.pageRtl): string {
    if (toks.length && typeof toks[0]![0] === 'string') {
      let text = pySplitJoin(toks.map((tk) => tk[0]).join(''));
      if (toks[0]!.length === 2) {
        text = text.normalize('NFC'); // Hangul jamo -> syllables
        if (hasRtl(text)) text = flip(text, true, pageRtl || null);
      }
      return text;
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
    pageRtl = this.pageRtl,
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
    if (segs.length === 1) return [[b4, this.decodeTokens(toks, pageRtl), toks]];
    const out: [number[], string, AnyToken[]][] = [];
    for (const sg of segs) {
      const text = pyStrip(this.decodeTokens(sg, pageRtl));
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
   * Lines -> split at wide gaps -> tidy -> reading order -> markdown. `order`
   * runs the reading order (the order model) on the split lines. `vertical`:
   * a vertical page turned a quarter turn (blocks and order by XY-cut);
   * `pictures` [P, 4]: picture regions (Picture blocks, picture-<k> in the
   * markdown).
   */
  async assemble(
    wh: [number, number],
    boxes0: Box[],
    rec0: AnyRecLine[],
    t: Record<string, number>,
    order: (boxes: Box[], texts: string[], wh: [number, number]) => Promise<OrderResult>,
    opts: { tableHeads?: boolean; vertical?: boolean; pictures?: Box[] | null } = {},
  ): Promise<Page> {
    const t0 = now();
    const vertical = opts.vertical ?? false;
    // A right-to-left page: reading order and markdown work on the page
    // mirrored left to right. Letter counts do not depend on order.
    let nLetters = 0;
    let nRtl = 0;
    for (const r of rec0) {
      for (const c of r[0]) {
        if (!isAlphaChar(c)) continue;
        nLetters++;
        if (isRtl(c)) nRtl++;
      }
    }
    const rtl = nRtl > nLetters - nRtl;
    this.pageRtl = rtl;
    const width = wh[0];
    // geo: boxes mirrored on a right-to-left page (float32 values)
    const geo = (bs: Box[]): Box[] =>
      rtl ? bs.map((b) => [f32(width - b[2]!), f32(b[1]!), f32(width - b[0]!), f32(b[3]!)]) : bs;

    // Text-layer labels split a line at wide gaps; do the same (SPLIT_GAP).
    const nb: number[][] = [];
    const nrec: AnyRecLine[] = [];
    const cuts = boxes0.length ? this.gutterCuts(boxes0, rec0) : [];
    boxes0.forEach((b, i) => {
      const [, conf, toks] = rec0[i]!;
      for (const [bx, tx, tk] of this.splitLine(b, toks, SPLIT_GAP, cuts[i], rtl)) {
        nb.push(bx.map(f32));
        nrec.push([tx, conf, tk]);
      }
    });
    let [boxes, rec]: [Box[], AnyRecLine[]] = tidyLines(
      nb,
      nrec,
      rtl,
      this.vocab.index.get(' ') ?? null,
    );
    let texts = rec.map((r) => r[0]);
    let res = await order(geo(boxes), texts, wh);
    if (vertical && res.layout) {
      // The order model saw no vertical pages: blocks and order from XY-cut,
      // without grid classes.
      const n = boxes.length;
      const blocks = xycutBlocks(boxes);
      const same = new Float32Array(n * n).fill(-1.0);
      for (const b of blocks) for (const i of b) for (const j of b) same[i * n + j] = 1.0;
      const C = BLOCK_CLASSES.length;
      const cls = res.layout.cls.slice();
      for (const c of GRID_LABELS) {
        const k = BLOCK_CLASSES.indexOf(c);
        for (let i = 0; i < n; i++) cls[i * C + k] = -1e4;
      }
      res = { order: blocks.flat(), layout: { cls, same, tab: null }, logits: res.logits };
    } else if (opts.tableHeads && res.layout?.tab) {
      // The table heads learned one line per cell, but the detector can join
      // cells: split table lines into cells, then run the order model again.
      const C = BLOCK_CLASSES.length;
      const isTable = boxes.map((_, i) => argmax(res.layout!.cls, i * C, C) === TABLE);
      if (isTable.some(Boolean)) {
        const nb2: Box[] = [];
        const nrec2: AnyRecLine[] = [];
        boxes.forEach((b, i) => {
          const r = rec[i]!;
          const parts: [Box, string, AnyToken[]][] = isTable[i]
            ? this.splitLine(b, r[2], CELL_GAP, null, rtl)
            : [[b, r[0], r[2]]];
          for (const [bx, tx, tk] of parts) {
            nb2.push(Array.from(bx as ArrayLike<number>, f32));
            nrec2.push([tx, r[1], tk]);
          }
        });
        if (nb2.length !== boxes.length) {
          boxes = nb2;
          rec = nrec2;
          texts = rec.map((r) => r[0]);
          res = await order(geo(boxes), texts, wh);
        }
      }
    }
    const ord = res.order;
    const note = vertical ? 'order=xycut' : 'order=model';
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
      const g = geo(boxes);
      blocks = pageBlocks(g, texts, ord, cls, same);
      if (rtl) {
        // back on the page as it is: np.array(bbox) mirrored into a float32 array
        for (const b of blocks) {
          const [x0, y0, x1, y1] = b.bbox;
          b.bbox = [f32(width - x1), f32(y0), f32(width - x0), f32(y1)].map((v) =>
            pyRoundTo(v, 1),
          ) as Block['bbox'];
        }
      }
      const pos = new Map(ord.map((i, k) => [i, k]));
      blockLines = splitBlocks(ord, same, boxes.length).map((blk) => blk.map((i) => pos.get(i)!));
      // Inside tables, labels split cells at smaller gaps (CELL_GAP).
      const cells = new Map<number, [Box, string][]>(
        boxes.map((b, i) => [
          i,
          this.splitLine(b, rec[i]![2], CELL_GAP, null, rtl).map(
            ([bx, tx]) => [geo([bx.map(f32)])[0]!, tx] as [Box, string],
          ),
        ]),
      );
      const pics = opts.pictures && opts.pictures.length ? opts.pictures : null;
      blockMarkdown = [];
      md = pageMarkdown(
        g,
        texts,
        ord,
        cls,
        same,
        this.furniture,
        cells,
        tab,
        blockMarkdown,
        pics ? geo(pics) : null,
      );
      if (pics) {
        // Picture blocks, in reading order by the same rule as the markdown.
        pics.forEach((p, k) => {
          const P = (v: number) => ({ v: p[v]!, f32: true });
          const cy = f32(f32(p[1]! + p[3]!) / 2);
          let at = blocks.findIndex((b) => {
            const B = (v: number) => ({ v: b.bbox[v]!, f32: false });
            return (
              f32((b.bbox[1] + b.bbox[3]) / 2) > cy &&
              lessThan(pyMax(P(0), B(0)), pyMin(P(2), B(2)))
            );
          });
          if (at < 0) at = blocks.length;
          blocks.splice(at, 0, {
            label: 'Picture',
            bbox: [p[0]!, p[1]!, p[2]!, p[3]!].map((v) => pyRoundTo(v, 1)) as Block['bbox'],
            text: '',
          });
          blockLines!.splice(at, 0, []);
          blockMarkdown!.splice(at, 0, `![](picture-${k})`);
        });
      }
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
      vertical: false,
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
// Page geometry: preview, deskew, orientation input, pictures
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

/** The page shrunk to `side` pixels (area averaging), as an ink map (255 = ink). */
export function inkThumb(gray: GrayU8, side: number): GrayU8 {
  const { width: w, height: h } = gray;
  const s = side / Math.max(h, w);
  const small = resize(gray, Math.max(1, pyRound(w * s)), Math.max(1, pyRound(h * s)), 'area');
  const d = small.data;
  for (let i = 0; i < d.length; i++) d[i] = 255 - d[i]!;
  return small;
}

/**
 * How sharply the horizontal ink profile changes row to row, the ink map
 * turned by `a` degrees (uint8 warp, int64 row sums, float64 squares: all exact
 * integers, so the sum does not depend on its order).
 */
export function rowSharpness(ink: GrayU8, a: number, rows = new Float64Array(ink.height)): number {
  const { width: w, height: h } = ink;
  warpRowSumsU8(ink, rotationMatrix2D(w / 2, h / 2, a, 1.0), rows);
  let s = 0;
  for (let y = 0; y + 1 < h; y++) {
    const d = rows[y + 1]! - rows[y]!;
    s += d * d;
  }
  return s;
}

/**
 * CPython's iteration order of a small set of integral floats, built by adding
 * `values` in order (setobject.c: table of 8, hash(x) = int(x), -1 -> -2, one
 * probe then perturbation). Only for up to 4 distinct integral values.
 */
export function pySetOrder(values: number[]): number[] {
  const table: (number | null)[] = new Array(8).fill(null);
  const mask = 7n;
  for (const v of values) {
    if (!Number.isInteger(v) || table.some((x) => x !== null && x === v)) continue;
    const hash = BigInt.asUintN(64, BigInt(v === -1 ? -2 : v));
    let perturb = hash;
    let i = hash & mask;
    for (;;) {
      if (table[Number(i)] === null) {
        table[Number(i)] = v;
        break;
      }
      perturb >>= 5n;
      i = BigInt.asUintN(64, i * 5n + 1n + perturb) & mask;
    }
  }
  return table.filter((x): x is number => x !== null);
}

/**
 * Degrees (counter-clockwise) that straighten the text rows of a page: the
 * angle whose horizontal ink profile changes most sharply row to row, searched
 * over +-DESKEW_MAX in 2 degree steps on a half-size thumbnail; the two best
 * angles and 0 are then refined in 0.5 and 0.1 degree steps on the full
 * thumbnail (`side` pixels).
 */
export function estimateSkew(gray: GrayU8, side = 800): number {
  const fine = inkThumb(gray, side);
  let sum = 0;
  for (let i = 0; i < fine.data.length; i++) sum += fine.data[i]!;
  if (sum / fine.data.length < 0.003 * 255) return 0.0; // a blank page
  const coarse = inkThumb(gray, Math.floor(side / 2));
  const rowsC = new Float64Array(coarse.height);
  const rowsF = new Float64Array(fine.height);
  // One score per angle on the fine thumbnail (Python scores the refining
  // range again; the values are the same).
  const memo = new Map<number, number>();
  const fineScore = (a: number) => {
    let v = memo.get(a);
    if (v === undefined) memo.set(a, (v = rowSharpness(fine, a, rowsF)));
    return v;
  };
  const grid = npArange(-DESKEW_MAX, DESKEW_MAX + 1e-6, 2.0);
  const scores = grid.map((a) => rowSharpness(coarse, a, rowsC));
  // np.argsort is unstable; a stable sort agrees except on exactly equal scores.
  const top2 = argsortStable(scores).slice(-2);
  const starts = pySetOrder([0.0, ...top2.map((i) => grid[i]!)]);
  const near = starts.flatMap((a0) => npArange(a0 - 2.0, a0 + 2.0 + 1e-6, 0.5));
  // Each angle is scored once (dict.fromkeys); max() keeps the first best.
  const seen = new Map<number, number>();
  for (const a of near) if (!seen.has(a)) seen.set(a, fineScore(a));
  let a1 = near[0]!;
  for (const a of near) if (seen.get(a)! > seen.get(a1)!) a1 = a;
  const last = npArange(a1 - 0.5, a1 + 0.5 + 1e-6, 0.1);
  let best = last[0]!;
  let top = fineScore(best);
  for (const a of last.slice(1)) {
    const v = fineScore(a);
    if (v > top) {
      top = v;
      best = a;
    }
  }
  return best;
}

/** The page shrunk once to at most `side` pixels a side (area averaging); the page itself when smaller. */
export function preview(gray: GrayU8, side = PREVIEW_SIDE): GrayU8 {
  const { width: w, height: h } = gray;
  const s = side / Math.max(h, w);
  if (s >= 1) return gray;
  return resize(gray, Math.max(1, pyRound(w * s)), Math.max(1, pyRound(h * s)), 'area');
}

/**
 * Picture regions [P, 4] in page pixels from det.onnx's picture channel
 * (`logit` [h, w], at half the detector's input scale `s`): connected regions
 * above PICTURE_MIN, at least PICTURE_MIN_AREA of the page. float32 values.
 */
export function pictureBoxes(
  logit: Float32Array,
  lw: number,
  lh: number,
  s: number,
  pageHw: [number, number],
): number[][] {
  // np.log(PICTURE_MIN / (1 - PICTURE_MIN)) = log(1) = 0
  const mask = new Uint8Array(lw * lh);
  for (let i = 0; i < mask.length; i++) mask[i] = logit[i]! > 0 ? 1 : 0;
  const { n, stats } = connectedComponents8(mask, lw, lh);
  const f = 2.0 / s;
  const minArea = PICTURE_MIN_AREA * pageHw[0] * pageHw[1];
  const out: number[][] = [];
  for (let l = 1; l < n; l++) {
    const x = stats[5 * l]!;
    const y = stats[5 * l + 1]!;
    const w = stats[5 * l + 2]!;
    const h = stats[5 * l + 3]!;
    const b = [x * f, y * f, Math.min((x + w) * f, pageHw[1]), Math.min((y + h) * f, pageHw[0])];
    if ((b[2]! - b[0]!) * (b[3]! - b[1]!) >= minArea) out.push(b.map(f32));
  }
  return out;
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

/**
 * One ONNX model session; outputs in the graph's order are `outputNames`.
 * `fetches`: the outputs wanted (Python's `sess.run(names, ...)`; a recognizer
 * without a language model skips its top-k outputs); a session may return more.
 */
export interface OcrSession {
  readonly outputNames: readonly string[];
  run(
    feeds: Record<string, InTensor>,
    fetches?: readonly string[],
  ): Promise<Record<string, OutTensor>>;
}

/** A script group with its own recognizer (rec_<group>.onnx). */
export type ScriptGroup = 'cjk' | 'rtl' | 'world';

export interface OcrModels {
  det: OcrSession;
  rec: OcrSession;
  order?: OcrSession | null;
  orient?: OcrSession | null;
  /** script.onnx: routes each line to its group's recognizer (used when a group is loaded). */
  script?: OcrSession | null;
  /** The group recognizers that are loaded (rec_cjk, rec_rtl, rec_world). */
  groups?: Partial<Record<string, OcrSession | null>>;
}

/** meta.json of a model folder. */
export interface OcrMeta {
  det_long_side: number;
  rec_height: number;
  vocab: string;
  /** rec.onnx reads a tall window of this many line heights (default 1). */
  rec_window?: number;
  /** script.onnx's class order (default GROUPS). */
  script_groups?: string[];
  /** Per recognizer (base or a group): LM alpha, beta and gate. */
  lm_params?: Record<string, { alpha?: number; beta?: number; gate?: number }>;
  [k: `vocab_${string}`]: string;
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
  /** Language models: lm.npz for rec.onnx (base), lm_<group>.npz for a group's recognizer. */
  lms?: Partial<Record<string, NgramLM | null>>;
  /**
   * Lab extra: with script.onnx and no group recognizer loaded (Python then
   * never runs script.onnx), still classify the lines to count, per group,
   * those the base recognizer reads (Page.unroutedGroups). No effect on the
   * output. Default true.
   */
  scriptStats?: boolean;
}

/** Statistics a recognize call fills in (lab extras). */
export interface RecognizeStats {
  /** Lines whose script group has no loaded recognizer, per group. */
  unroutedGroups?: Record<string, number>;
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

interface LmEntry {
  lm: NgramLM;
  alpha: number;
  beta: number;
  gate: number;
}

/** The OCR pipeline: line detection, CTC line recognition, reading order and layout. */
export class OrtOCR {
  readonly vocab: Vocab;
  /** Loaded group recognizers and their vocabularies, in meta.json's order. */
  readonly groups: Map<string, { session: OcrSession; vocab: Vocab }>;
  /** script.onnx when a group recognizer is loaded (Python's self.script), else null. */
  readonly script: OcrSession | null;
  readonly scriptGroups: readonly string[];
  readonly longSide: number;
  readonly height: number;
  /** rec.onnx's window (line heights); the classifiers and group recognizers read 1. */
  readonly window: number;
  readonly adaptive: boolean;
  readonly tableHeads: boolean;
  readonly asm: Assembler;
  readonly math: MathHook | null;
  /** Language model per recognizer session. */
  readonly lms: Map<OcrSession, LmEntry>;
  private readonly scriptStats: OcrSession | null;
  /** The last detection's picture channel (Python's self._pic). */
  private pic: { logit: Float32Array; w: number; h: number; scale: number } | null = null;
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
    vocabs: { vocab: Vocab; groups?: Partial<Record<string, Vocab>> },
    opts: OcrOptions = {},
  ) {
    this.vocab = vocabs.vocab;
    this.groups = new Map();
    for (const key of Object.keys(meta)) {
      if (!key.startsWith('vocab_')) continue;
      const g = key.slice('vocab_'.length);
      const session = models.groups?.[g];
      if (!session) continue;
      const vocab = vocabs.groups?.[g] ?? Vocab.fromJson(meta[key as `vocab_${string}`]!);
      this.groups.set(g, { session, vocab });
    }
    this.script = this.groups.size && models.script ? models.script : null;
    this.scriptStats =
      !this.script && models.script && (opts.scriptStats ?? true) ? models.script : null;
    this.scriptGroups = meta.script_groups ?? GROUPS;
    this.longSide = meta.det_long_side;
    this.height = meta.rec_height;
    this.window = meta.rec_window ?? 1;
    this.adaptive = opts.adaptive ?? true;
    this.tableHeads = opts.tableHeads ?? false;
    this.asm = new Assembler(this.vocab, opts.furniture ?? false);
    this.math = opts.math ?? null;
    this.lms = new Map();
    const params = meta.lm_params ?? {};
    const recs: [string, OcrSession][] = [
      ['base', models.rec],
      ...[...this.groups].map(([g, v]) => [g, v.session] as [string, OcrSession]),
    ];
    for (const [name, sess] of recs) {
      const lm = opts.lms?.[name];
      if (!lm || !OUT_LM.every((o) => sess.outputNames.includes(o))) continue;
      const p = params[name] ?? {};
      this.lms.set(sess, {
        lm,
        alpha: p.alpha ?? LM_ALPHA,
        beta: p.beta ?? LM_BETA,
        gate: p.gate ?? LM_GATE,
      });
    }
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
    const [, C, oh, ow] = out.dims as number[];
    const data = out.data as Float32Array;
    this.pic =
      C! > 3 ? { logit: data.subarray(3 * oh! * ow!, 4 * oh! * ow!), w: ow!, h: oh!, scale } : null;
    const boxes = decode(data, oh!, ow!);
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

  /** Text-line boxes and picture boxes [P, 4] (none from a det.onnx without the picture channel). */
  async detectAll(gray: GrayU8): Promise<{ boxes: DetBox[]; pictures: number[][] }> {
    this.pic = null;
    const boxes = await this.detect(gray);
    const p = this.pic as { logit: Float32Array; w: number; h: number; scale: number } | null;
    if (!p) return { boxes, pictures: [] };
    return { boxes, pictures: pictureBoxes(p.logit, p.w, p.h, p.scale, [gray.height, gray.width]) };
  }

  /**
   * Per line crop, the group whose recognizer reads it (script.onnx), and
   * whether the classifier is sure of it; a group without its recognizer goes
   * to base. `stats`: counts of those lines per group (lab extra).
   */
  async lineGroups(
    crops: GrayF32[],
    batch = 64,
    stats?: RecognizeStats,
    sess: OcrSession | null = this.script,
  ): Promise<[string[], boolean[]]> {
    const out = crops.map(() => 'base');
    const sure = crops.map(() => true);
    if (!sess) return [out, sure];
    const unrouted: Record<string, number> = {};
    for (const idx of widthBatches(
      crops.map((c) => c.width),
      batch,
    )) {
      const b = padBatch(idx.map((j) => crops[j]!));
      const pt = outputs(
        sess,
        await sess.run({ x: f32t(b.data, b.dims), widths: i64t(b.widths) }),
      )[0]!;
      const p = pt.data as Float32Array;
      const oneD = pt.dims.length === 1;
      const C = oneD ? 1 : pt.dims[1]!;
      idx.forEach((j, k) => {
        let g: string;
        let pk: number;
        if (oneD) {
          g = p[k]! > 0.5 ? 'cjk' : 'base';
          pk = Math.max(p[k]!, 1.0 - p[k]!);
        } else {
          const a = argmax(p, k * C, C);
          g = this.scriptGroups[a]!;
          pk = p[k * C + a]!;
        }
        out[j] = this.groups.has(g) ? g : 'base';
        sure[j] = pk > ROUTE_SURE;
        if (g !== 'base' && !this.groups.has(g)) unrouted[g] = (unrouted[g] ?? 0) + 1;
      });
    }
    if (stats) stats.unroutedGroups = unrouted;
    return [out, sure];
  }

  /** lineGroups for line boxes on the page (crops as recognize makes them); all "base" without script. */
  async boxGroups(gray: GrayU8, boxes: Box[]): Promise<[string[], boolean[]]> {
    if (!this.script || !boxes.length) return [boxes.map(() => 'base'), boxes.map(() => false)];
    const dark = this.window > 1 ? lineDarkness(gray, boxes) : null;
    const crops = cropLines(gray, boxes, this.height, { dark });
    return this.lineGroups(crops);
  }

  /**
   * (text, confidence, tokens) per line; a line under MIN_CONF comes back
   * empty. `vertical`: a vertical page turned a quarter turn (every line to the
   * CJK recognizer). `stats` receives lab statistics (unrouted groups).
   */
  async recognize(
    gray: GrayU8,
    boxes: Box[],
    opts: { batch?: number; vertical?: boolean; stats?: RecognizeStats } = {},
  ): Promise<RecLine[]> {
    const batch = opts.batch ?? 64;
    let t0 = now();
    // Light-on-dark is decided once per line box, for both crops.
    const dark = this.window > 1 ? lineDarkness(gray, boxes) : null;
    const crops = cropLines(gray, boxes, this.height, { dark });
    const tall =
      this.window > 1 ? cropLines(gray, boxes, this.height, { window: this.window, dark }) : crops;
    this.tick('rec_crop', t0);
    const out: RecLine[] = crops.map(() => ['', 0.0, []]);
    const all = crops.map((_, i) => i);
    let groups: [OcrSession, Vocab, number[], boolean][] = [
      [this.models.rec, this.vocab, all, false],
    ];
    const cjk = this.groups.get('cjk');
    if (opts.vertical && cjk) {
      // A vertical page's lines are CJK columns, characters on their side.
      groups = [[cjk.session, cjk.vocab, all, true]];
    } else if (this.script && crops.length) {
      t0 = now();
      const [names, sure] = await this.lineGroups(crops, batch, opts.stats);
      this.tick('rec_script', t0);
      // A line the classifier is not sure about is read by base as well; the
      // reading with the higher confidence wins (below).
      groups = [
        [this.models.rec, this.vocab, all.filter((j) => names[j] === 'base' || !sure[j]), false],
        ...[...this.groups].map(
          ([name, g]) =>
            [g.session, g.vocab, all.filter((j) => names[j] === name), true] as [
              OcrSession,
              Vocab,
              number[],
              boolean,
            ],
        ),
      ];
    } else if (this.scriptStats && crops.length) {
      // Lab extra: the classifier's view without any group recognizer loaded.
      t0 = now();
      await this.lineGroups(crops, batch, opts.stats, this.scriptStats);
      this.tick('rec_script', t0);
    }
    const bestConf = crops.map(() => -1.0);
    for (const [sess, vocab, sel, asChars] of groups) {
      const lmE = this.lms.get(sess) ?? null;
      const fetches: string[] = [...OUT_GREEDY, ...(lmE ? OUT_LM : [])];
      for (const part of widthBatches(
        sel.map((j) => crops[j]!.width),
        batch,
      )) {
        const idx = part.map((i) => sel[i]!);
        const src = sess === this.models.rec ? tall : crops;
        const b = padBatch(idx.map((j) => src[j]!));
        t0 = now();
        const res = await sess.run({ x: f32t(b.data, b.dims), widths: i64t(b.widths) }, fetches);
        this.tick('rec_run', t0);
        t0 = now();
        const best = res.ids!;
        const T = best.dims[1]!;
        const ids = best.data as BigInt64Array;
        const pm = res.conf!.data as Float32Array;
        const len = res.lengths!.data as BigInt64Array;
        const stride = b.dims[3] / Math.max(T, 1);
        const K = lmE ? res.topv!.dims[2]! : 0;
        idx.forEach((j, k) => {
          const n = Number(len[k]!);
          const seq = Array.from(ids.subarray(k * T, k * T + n), Number);
          const lm = lmE
            ? {
                gate: lmE.gate,
                run: () => {
                  const t1 = now();
                  const r = beamSearch(
                    {
                      blank: (res.blank!.data as Float32Array).subarray(k * T, k * T + n),
                      topv: (res.topv!.data as Float32Array).subarray(k * T * K, (k * T + n) * K),
                      topi: (res.topi!.data as BigInt64Array).subarray(k * T * K, (k * T + n) * K),
                      k: K,
                      T: n,
                    },
                    lmE.lm,
                    { alpha: lmE.alpha, beta: lmE.beta, beam: LM_BEAM, candFloor: LM_CAND_FLOOR },
                  );
                  this.tick('rec_lm', t1);
                  return r;
                },
              }
            : null;
          const line = ctcLine(
            seq,
            pm.subarray(k * T, k * T + n),
            n,
            boxes[j]!,
            crops[j]!.width,
            stride,
            vocab,
            asChars,
            lm,
          );
          if (line[1] <= bestConf[j]!) return;
          bestConf[j] = line[1];
          out[j] = line;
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

  /** orient.onnx class probabilities for the page (null without the model). */
  async orientationProbs(gray: GrayU8): Promise<Float32Array | null> {
    const sess = this.models.orient;
    if (!sess) return null;
    let t0 = now();
    const x = orientInput(gray);
    this.tick('orient_pre', t0);
    t0 = now();
    const p = outputs(sess, await sess.run({ x: f32t(x, [1, 1, ORIENT_SIDE, ORIENT_SIDE]) }))[0]!
      .data as Float32Array;
    this.tick('orient_run', t0);
    return p;
  }

  /**
   * Quarter turns (counter-clockwise) the page content is turned by (orient.onnx):
   * 0 without the model or under ORIENT_MIN; VERTICAL for a page in vertical columns.
   */
  async orientation(gray: GrayU8): Promise<number> {
    const p = await this.orientationProbs(gray);
    if (!p) return 0;
    const k = argmax(p, 0, p.length);
    return p[k]! > f32(ORIENT_MIN) ? k : 0;
  }

  /**
   * The page turned upright (`k` quarter turns, or orient.onnx's choice) and
   * straightened: (page, quarter turns undone, degrees of skew undone).
   */
  async upright(
    gray: GrayU8,
    turn = true,
    k?: number,
  ): Promise<{ gray: GrayU8; k: number; skew: number }> {
    const t0 = now();
    const a = estimateSkew(gray);
    this.tick('skew_estimate', t0);
    if (k === undefined)
      k = turn ? await this.orientation(Math.abs(a) >= DESKEW_MIN ? rotatePage(gray, a) : gray) : 0;
    return this.turn(gray, k, a);
  }

  /**
   * Turn the page by `k` (a quarter turn counter-clockwise for VERTICAL) and
   * straighten it by `a` degrees; after a quarter turn the angle is measured
   * again (on `small`, the page's preview, when given). Python's _turn.
   */
  turn(
    gray: GrayU8,
    k: number,
    a: number,
    small?: GrayU8 | null,
  ): { gray: GrayU8; k: number; skew: number } {
    let t0 = now();
    const q = k === VERTICAL ? 1 : -k;
    if (k === VERTICAL) gray = rot90(gray, 1);
    else if (k) gray = rot90(gray, -k);
    if (k) this.tick('rot90', t0);
    if (k === 1 || k === 3 || k === VERTICAL) {
      t0 = now();
      a = estimateSkew(small ? rot90(small, q) : gray);
      this.tick('skew_estimate', t0);
    }
    if (Math.abs(a) >= DESKEW_MIN) {
      t0 = now();
      gray = rotatePage(gray, a);
      this.tick('skew_rotate', t0);
    } else a = 0.0;
    return { gray, k, skew: a };
  }

  /** OCR of a page image. turn=false: the page is known to be upright (orient.onnx is not asked). */
  async ocr(page: GrayU8, turn = true): Promise<Page> {
    this.onStage?.('orient');
    let t0 = now();
    const small = preview(page);
    this.tick('preview', t0);
    t0 = now();
    const a = estimateSkew(small);
    this.tick('skew_estimate', t0);
    // The orientation model reads the page straightened by its row angle.
    const k = turn
      ? await this.orientation(Math.abs(a) >= DESKEW_MIN ? rotatePage(small, a) : small)
      : 0;
    const orientMs = now() - t0;
    const out = await this.read(page, k, a, small);
    out.timings.orient_ms! += orientMs;
    return out;
  }

  /** Read a page known to be turned by `k` and tilted by `a` degrees (Python's _read). */
  async read(page: GrayU8, k: number, a: number, small?: GrayU8 | null): Promise<Page> {
    const t: Record<string, number> = {};
    let t0 = now();
    const { gray, k: kk, skew } = this.turn(page, k, a, small);
    t.orient_ms = now() - t0;
    this.onStage?.('det');
    t0 = now();
    const { boxes, pictures } = await this.detectAll(gray);
    t.det_ms = now() - t0;
    this.onStage?.('rec');
    t0 = now();
    const vertical = kk === VERTICAL;
    const stats: RecognizeStats = {};
    const rec = await this.recognize(gray, boxes, { vertical, stats });
    t.rec_ms = now() - t0;
    const wh: [number, number] = [gray.width, gray.height];
    this.onStage?.('order');
    t0 = now();
    const out = await this.assemble(wh, boxes, rec, t, {
      vertical,
      pictures: vertical ? null : pictures,
    });
    this.tick('assemble', t0);
    out.rotation = vertical ? 0 : 90 * kk;
    out.skew = pyRoundTo(skew, 2);
    out.vertical = vertical;
    if (stats.unroutedGroups && Object.keys(stats.unroutedGroups).length)
      out.unroutedGroups = stats.unroutedGroups;
    if (skew) {
      // boxes back on the page as turned, before the deskew
      for (const ln of out.lines) ln.box = unrotateBox(ln.box, skew, wh);
      for (const b of out.blocks) b.bbox = unrotateBox(b.bbox, skew, wh) as Block['bbox'];
    }
    if (vertical) {
      // back on the page as it is: (x, y) -> (W - y, x)
      const W = gray.height;
      const back = (b: number[]) => [W - b[3]!, b[0]!, W - b[1]!, b[2]!];
      for (const ln of out.lines) ln.box = back(ln.box);
      for (const b of out.blocks) b.bbox = back(b.bbox) as Block['bbox'];
    }
    return out;
  }

  /** Lines -> split at wide gaps -> reading order -> markdown (see Assembler.assemble). */
  assemble(
    wh: [number, number],
    boxes: Box[],
    rec: AnyRecLine[],
    t: Record<string, number>,
    opts: { vertical?: boolean; pictures?: Box[] | null } = {},
  ): Promise<Page> {
    return this.asm.assemble(wh, boxes, rec, t, (b, tx, w) => this.readingOrder(b, tx, w), {
      ...opts,
      tableHeads: this.tableHeads,
    });
  }
}
