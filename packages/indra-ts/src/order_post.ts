// Ported from indra_ocr/order_post.py (indra-ocr 1.1.2, https://github.com/datalab-to/indra).
// Modified from the original (Apache-2.0): inference only (line_features,
// display_len, decode_order, order_top_down, order_xycut, xycut_blocks,
// _cluster, decode_blocks_order, BLOCK_CLASSES); the metrics and label_order (training/eval) are not ported.
// numpy dtype semantics are reproduced: float32 arithmetic where numpy computes
// in float32 (numpy's SIMD log, pairwise row sums, sequential column sums and
// cumsums), float64 where it computes in float64. np.argsort's unstable
// quicksort is replaced by a stable sort: on ties the result may differ from
// numpy's, but where ties can occur here they do not change the order.

import { logaddexpF32, medianF32, npLogF32, pairwiseSumF32, pyRound } from './pymath';
import { cps, isDigitChar, isUpperChar, isWideChar, pyIsDigit, pyRstrip, pyStrip } from './pystr';

const f32 = Math.fround; // module-local (see imgops.ts)

export const N_GEOM = 10;
export const N_TEXT = 6;
export const N_FEATS = N_GEOM + N_TEXT;

/** A line's last character ends a sentence (CJK full stops and fullwidth forms included). */
export const SENTENCE_END = '.!?:;。！？：；．';

/** Length with East Asian wide characters (W, F) counted twice. */
export function displayLen(t: string): number {
  let n = 0;
  for (const c of t) n += isWideChar(c) ? 2 : 1;
  return n;
}

/** A line box: x0, y0, x1, y1 (float32 values; extra entries are ignored). */
export type Box = ArrayLike<number>;

/** Block classes the layout heads predict for each line (chandra block labels). */
export const BLOCK_CLASSES = [
  'Text',
  'Section-Header',
  'Page-Header',
  'Page-Footer',
  'List-Group',
  'Table',
  'Caption',
  'Footnote',
  'Table-Of-Contents',
  'Form',
] as const;
export const GRID_LABELS = ['Table', 'Form', 'Table-Of-Contents'] as const;
const CLASS_ID = new Map<string, number>(BLOCK_CLASSES.map((c, i) => [c, i]));

/** Stable argsort (ascending) of a numeric key. */
export function argsortStable(keys: ArrayLike<number>): number[] {
  return Array.from({ length: keys.length }, (_, i) => i).sort((a, b) => keys[a]! - keys[b]!);
}

/** First index of the maximum (np.argmax). */
export function argmax(a: ArrayLike<number>, off = 0, n = a.length - off): number {
  let k = 0;
  let best = a[off]!;
  for (let i = 1; i < n; i++) {
    if (a[off + i]! > best) {
      best = a[off + i]!;
      k = i;
    }
  }
  return k;
}

/** [N, 4] boxes (x0, y0, x1, y1) -> [N, N_FEATS] float32 features (row-major). */
export function lineFeatures(
  boxes: Box[],
  pageWh: [number, number],
  texts?: string[] | null,
): Float32Array {
  const [W, H] = pageWh;
  const n = boxes.length;
  const out = new Float32Array(n * N_FEATS);
  if (n === 0) return out;
  const eps = f32(1e-3);
  const w = boxes.map((b) => Math.max(f32(b[2]! - b[0]!), eps));
  const h = boxes.map((b) => Math.max(f32(b[3]! - b[1]!), eps));
  const medH = medianF32(h);
  const medCol = f32((medH / H) * 20.0); // np.full(n, python float): float64 until the end
  boxes.forEach((b, i) => {
    const r = out.subarray(i * N_FEATS, (i + 1) * N_FEATS);
    r[0] = b[0]! / W;
    r[1] = b[1]! / H;
    r[2] = b[2]! / W;
    r[3] = b[3]! / H;
    r[4] = f32(b[0]! + b[2]!) / (2 * W);
    r[5] = f32(b[1]! + b[3]!) / (2 * H);
    r[6] = w[i]! / W;
    r[7] = npLogF32(f32(h[i]! / medH));
    r[8] = npLogF32(f32(w[i]! / h[i]!)) / 4.0;
    r[9] = medCol;
  });
  if (texts) {
    texts.forEach((t0, i) => {
      const t = pyStrip(t0);
      if (!t) return;
      const c = cps(t);
      const r = out.subarray(i * N_FEATS + N_GEOM, (i + 1) * N_FEATS);
      // length in Latin-letter widths: a CJK character is about two wide
      r[0] = Math.log1p(displayLen(t)) / 5.0;
      r[1] = c.filter(isDigitChar).length / c.length;
      r[2] = Number(
        '•-–▪◦*·→'.includes(c[0]!) ||
          (pyIsDigit(pyRstrip(c.slice(0, 3).join(''), '.)')) && c.length > 3),
      );
      r[3] = Number(c[c.length - 1] === '-');
      r[4] = Number(SENTENCE_END.includes(c[c.length - 1]!));
      r[5] = Number(isUpperChar(c[0]!));
    });
  }
  return out;
}

/**
 * Order from a pairwise logit matrix a [n, n] (float32; a[i, j] > 0: i before j):
 * the row-sum ranking, then insertion moves while they raise the summed
 * log-probability of the pairwise relations.
 */
export function decodeOrder(a: Float32Array, n: number, sweeps = 4): number[] {
  if (n <= 1) return Array.from({ length: n }, (_, i) => i);
  const lp = new Float32Array(n * n);
  for (let i = 0; i < n * n; i++) lp[i] = -logaddexpF32(0, -a[i]!);
  const colSum = new Float32Array(n); // lp.sum(0): rows accumulated in order
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) colSum[j] = colSum[j]! + lp[i * n + j]!;
  const key = new Float32Array(n);
  for (let i = 0; i < n; i++) key[i] = -pairwiseSumF32(lp, i * n, n) + colSum[i]!;
  let order = argsortStable(key);
  const m = n - 1;
  const gains = new Float64Array(n);
  const suffix = new Float32Array(n);
  for (let s = 0; s < sweeps; s++) {
    let improved = false;
    for (const x of order.slice()) {
      const rest = order.filter((v) => v !== x);
      // gains[k] = cumsum(before)[k-1] + reverse cumsum(after)[k] (float32 sums, float64 add)
      suffix[m] = 0;
      let acc = 0;
      for (let k = m - 1; k >= 0; k--) {
        acc = k === m - 1 ? lp[x * n + rest[k]!]! : f32(acc + lp[x * n + rest[k]!]!);
        suffix[k] = acc;
      }
      let pre = 0;
      for (let k = 0; k <= m; k++) {
        gains[k] = pre + suffix[k]!;
        if (k < m) pre = k === 0 ? lp[rest[0]! * n + x]! : f32(pre + lp[rest[k]! * n + x]!);
      }
      const k = argmax(gains);
      const cur = order.indexOf(x);
      if (gains[k]! > gains[cur]! + 1e-6) {
        order = [...rest.slice(0, k), x, ...rest.slice(k)];
        improved = true;
      }
    }
    if (!improved) break;
  }
  return order;
}

/** Rows top to bottom (centres within half a line height share a row), left to right. */
export function orderTopDown(boxes: Box[]): number[] {
  const n = boxes.length;
  if (n === 0) return [];
  const cy = boxes.map((b) => f32(f32(b[1]! + b[3]!) / 2));
  const h = medianF32(boxes.map((b) => f32(b[3]! - b[1]!)));
  const half = f32(h * 0.5);
  const den = f32(1e-3) > half ? f32(1e-3) : half; // max(np.float32, 1e-3): a float32 comparison
  const row = cy.map((c) => pyRound(f32(c / den)));
  return Array.from({ length: n }, (_, i) => i).sort(
    (a, b) => row[a]! - row[b]! || boxes[a]![0]! - boxes[b]![0]!,
  );
}

/**
 * Recursive XY-cut: split at the widest whitespace gap on either axis (upper
 * part first for a horizontal cut, left part first for a vertical one); without
 * a gap, top-down order.
 */
export function orderXycut(boxes: Box[]): number[] {
  const bestCut = (b: Box[], axis: 0 | 1): [number, number, number[]] => {
    const lo = b.map((x) => x[axis]!);
    const hi = b.map((x) => x[axis + 2]!);
    const o = argsortStable(lo);
    let end = hi[o[0]!]!;
    let bestGap = 0;
    let bestK = -1;
    for (let k = 1; k < o.length; k++) {
      const gap = f32(lo[o[k]!]! - end);
      if (gap > bestGap) {
        bestGap = gap;
        bestK = k;
      }
      end = Math.max(end, hi[o[k]!]!);
    }
    return [bestGap, bestK, o];
  };
  const rec = (ids: number[]): number[] => {
    if (ids.length <= 1) return ids.slice();
    const b = ids.map((i) => boxes[i]!);
    const [gy, ky, oy] = bestCut(b, 1);
    const [gx, kx, ox] = bestCut(b, 0);
    if (ky < 0 && kx < 0) return orderTopDown(b).map((i) => ids[i]!);
    const [k, o] = gy >= gx ? [ky, oy] : [kx, ox];
    return [...rec(o.slice(0, k).map((i) => ids[i]!)), ...rec(o.slice(k).map((i) => ids[i]!))];
  };
  return rec(Array.from({ length: boxes.length }, (_, i) => i));
}

/**
 * Blocks in reading order by recursive XY-cut, for pages the order model does
 * not know (vertical pages, read turned). A cut needs a whitespace gap of at
 * least `minGap` median line heights; the widest gap cuts first, the upper or
 * left part first. Lines inside a block go by `orderXycut`.
 */
export function xycutBlocks(boxes: Box[], minGap = 1.0): number[][] {
  if (boxes.length === 0) return [];
  const h = medianF32(boxes.map((b) => f32(b[3]! - b[1]!)));
  const bestCut = (b: Box[], axis: 0 | 1): [number, number, number[]] => {
    const lo = b.map((x) => x[axis]!);
    const hi = b.map((x) => x[axis + 2]!);
    const o = argsortStable(lo);
    let end = hi[o[0]!]!;
    let bestGap = 0;
    let bestK = -1;
    for (let k = 1; k < o.length; k++) {
      const gap = f32(lo[o[k]!]! - end);
      if (gap > bestGap) {
        bestGap = gap;
        bestK = k;
      }
      end = Math.max(end, hi[o[k]!]!);
    }
    return [bestGap, bestK, o];
  };
  const rec = (ids: number[]): number[][] => {
    const b = ids.map((i) => boxes[i]!);
    if (ids.length > 1) {
      const [gy, ky, oy] = bestCut(b, 1);
      const [gx, kx, ox] = bestCut(b, 0);
      const [gap, k, o] = gy >= gx ? [gy, ky, oy] : [gx, kx, ox];
      // gap (float32) >= min_gap * h: the Python float is weak, compared in float32
      if (k >= 0 && gap >= f32(minGap * h))
        return [...rec(o.slice(0, k).map((i) => ids[i]!)), ...rec(o.slice(k).map((i) => ids[i]!))];
    }
    return [orderXycut(b).map((i) => ids[i]!)];
  };
  return rec(Array.from({ length: boxes.length }, (_, i) => i));
}

/**
 * Average-linkage clustering of pairwise "same group" logits [n, n]: merge the
 * two groups with the highest mean logit between them while it is positive.
 */
export function cluster(logits: ArrayLike<number>, n: number): number[][] {
  if (n === 0) return [];
  const S = Float64Array.from(logits as ArrayLike<number>);
  for (let i = 0; i < n; i++) S[i * n + i] = 0;
  const size = new Float64Array(n).fill(1);
  const alive = new Uint8Array(n).fill(1);
  const members: number[][] = Array.from({ length: n }, (_, i) => [i]);
  const M = Float64Array.from(S);
  for (let i = 0; i < n; i++) M[i * n + i] = -Infinity;
  const best = new Int32Array(n);
  const bestV = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    best[i] = argmax(M, i * n, n);
    bestV[i] = M[i * n + best[i]!]!;
  }
  const row = new Float64Array(n);
  for (let it = 0; it < n - 1; it++) {
    let a = argmax(bestV);
    let b = best[a]!;
    if (bestV[a]! <= 0) break;
    [a, b] = [Math.min(a, b), Math.max(a, b)];
    for (let j = 0; j < n; j++) S[a * n + j] = S[a * n + j]! + S[b * n + j]!;
    for (let i = 0; i < n; i++) S[i * n + a] = S[i * n + a]! + S[i * n + b]!;
    S[a * n + a] = 0;
    size[a] = size[a]! + size[b]!;
    alive[b] = 0;
    members[a]!.push(...members[b]!);
    for (let j = 0; j < n; j++)
      row[j] = alive[j] ? S[a * n + j]! / (size[a]! * size[j]!) : -Infinity;
    row[a] = -Infinity;
    for (let j = 0; j < n; j++) {
      M[a * n + j] = row[j]!;
      M[j * n + a] = row[j]!;
    }
    for (let j = 0; j < n; j++) {
      M[b * n + j] = -Infinity;
      M[j * n + b] = -Infinity;
    }
    bestV[b] = -Infinity;
    best[a] = argmax(row);
    bestV[a] = row[best[a]!]!;
    // other rows: (j, a) changed and (j, b) is gone
    for (let j = 0; j < n; j++) {
      if (j === a || !alive[j] || (best[j] !== a && best[j] !== b)) continue;
      best[j] = argmax(M, j * n, n);
      bestV[j] = M[j * n + best[j]!]!;
    }
    for (let j = 0; j < n; j++) {
      if (j !== a && alive[j] && row[j]! > bestV[j]!) {
        best[j] = a;
        bestV[j] = row[j]!;
      }
    }
  }
  const out: number[][] = [];
  for (let i = 0; i < n; i++) if (alive[i]) out.push(members[i]!.slice().sort((x, y) => x - y));
  return out;
}

/** float32 column sums of the rows `idx` of a [*, cols] matrix, accumulated in `idx` order. */
export function rowsSumF32(m: ArrayLike<number>, cols: number, idx: number[]): Float32Array {
  const s = new Float32Array(cols);
  for (const i of idx) for (let c = 0; c < cols; c++) s[c] = s[c]! + m[i * cols + c]!;
  return s;
}

/** The block class of a group of lines: argmax of their summed class logits. */
export function blockClass(cls: ArrayLike<number>, idx: number[]): number {
  return argmax(rowsSumF32(cls, BLOCK_CLASSES.length, idx));
}

/**
 * Reading order with the layout heads: blocks (average-linkage clusters of the
 * same-block logits), lines inside a block by XY-cut (row by row in a table,
 * form or table of contents), blocks by their mean pairwise order logit.
 */
export function decodeBlocksOrder(
  a: Float32Array,
  same: Float32Array,
  boxes: Box[],
  cls?: Float32Array | null,
): number[] {
  const n = boxes.length;
  if (n <= 1) return Array.from({ length: n }, (_, i) => i);
  const blocks = cluster(same, n);
  const grid = new Set(GRID_LABELS.map((c) => CLASS_ID.get(c)!));
  const inner = blocks.map((b) => {
    const bx = b.map((i) => boxes[i]!);
    const local = cls && grid.has(blockClass(cls, b)) ? orderTopDown(bx) : orderXycut(bx);
    return local.map((k) => b[k]!);
  });
  // Mean order logit between blocks p < q (G a G^T, G = block membership / size), float64.
  const m = blocks.length;
  const g = blocks.map((b) => 1 / b.length);
  const GA = new Float64Array(m * n);
  blocks.forEach((b, k) => {
    for (let l = 0; l < n; l++) {
      let s = 0;
      for (const j of b) s += g[k]! * a[j * n + l]!;
      GA[k * n + l] = s;
    }
  });
  const ab = new Float32Array(m * m);
  for (let p = 0; p < m; p++) {
    for (let q = p + 1; q < m; q++) {
      let s = 0;
      for (const l of blocks[q]!) s += GA[p * n + l]! * g[q]!;
      ab[p * m + q] = s;
      ab[q * m + p] = -s;
    }
  }
  return decodeOrder(ab, m).flatMap((k) => inner[k]!);
}
