// Ported from indra_ocr/rec_preproc.py and indra_ocr/line_mask.py (crop_lines,
// line_darkness) (indra-ocr 1.1.2, https://github.com/datalab-to/indra).
// Modified from the original (Apache-2.0): the CenterMask path of crop_lines
// (mask.onnx) is not ported, since the models ship no mask model; the thread
// pool is not used (one page worker is one thread).

import { inkF32 } from './det_post';
import { resize, type GrayF32, type GrayU8 } from './imgops';
import { pyRound } from './pymath';

export const LINE_HEIGHT = 32;
export const PAD_Y = 0.2;
export const PAD_X = 0.3;
export const WIDTH_MULTIPLE = 8;

const f32 = Math.fround; // module-local (see imgops.ts)

/** Python slice bounds [a:b] on a length n axis (negative indices from the end, clipped). */
function sliceBounds(a: number, b: number, n: number): [number, number] {
  const norm = (v: number) => (v < 0 ? Math.max(0, v + n) : Math.min(v, n));
  return [norm(a), norm(b)];
}

/**
 * np.percentile(b, 100 * qs) (linear) of uint8 pixels from their histogram
 * (rec_preproc._percentiles): numpy's lerp, from the nearer end.
 */
export function percentilesU8(
  hist: ArrayLike<number>,
  n: number,
  qs = [0.02, 0.5, 0.98],
): number[] {
  const cum = new Float64Array(256);
  let acc = 0;
  for (let v = 0; v < 256; v++) cum[v] = acc += hist[v]!;
  // np.searchsorted(cum, v, side="right"): the first index whose cum exceeds v
  const right = (v: number) => {
    let lo = 0;
    let hi = 256;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (cum[m]! <= v) lo = m + 1;
      else hi = m;
    }
    return lo;
  };
  return qs.map((q) => {
    const x = q * (n - 1);
    const i = Math.floor(x);
    const g = x - i;
    const lo = right(i);
    const hi = right(Math.min(i + 1, n - 1));
    const d = hi - lo;
    return g >= 0.5 ? hi - d * (1 - g) : lo + d * g;
  });
}

/**
 * Light text on a dark ground (a banner, a dark table head, a slide): the bright
 * tail of the line box is the longer one. The recognizers read dark text on
 * light paper, so a light-on-dark line is read inverted.
 */
export function isDarkLine(gray: GrayU8, box: ArrayLike<number>): boolean {
  const { width: W, height: H, data: G } = gray;
  const [ya, yb] = sliceBounds(
    Math.max(0, Math.trunc(box[1]!)),
    Math.min(H, Math.trunc(box[3]!) + 1),
    H,
  );
  const [xa, xb] = sliceBounds(
    Math.max(0, Math.trunc(box[0]!)),
    Math.min(W, Math.trunc(box[2]!) + 1),
    W,
  );
  if (yb <= ya || xb <= xa) return false;
  const hist = new Float64Array(256);
  for (let y = ya; y < yb; y++) {
    const r = y * W;
    for (let x = xa; x < xb; x++) hist[G[r + x]!]!++;
  }
  const [lo, med, hi] = percentilesU8(hist, (yb - ya) * (xb - xa)) as [number, number, number];
  return hi - med > 2 * (med - lo) + 8;
}

/** isDarkLine of each line box (line_mask.line_darkness). */
export function lineDarkness(gray: GrayU8, boxes: ArrayLike<number>[]): boolean[] {
  return boxes.map((b) => isDarkLine(gray, b));
}

export interface CropOptions {
  padY?: number;
  padX?: number;
  maxWidth?: number;
  /** A tall window (> 1) keeps the text scale and adds the page above and below the line. */
  window?: number;
  /** isDarkLine of the box, when already known. */
  dark?: boolean | null;
}

/**
 * Crop one line from a uint8 page and return a float32 ink map
 * [window * height, W]. A light-on-dark line is read inverted (padding 0).
 */
export function cropLine(
  gray: GrayU8,
  box: ArrayLike<number>,
  height = LINE_HEIGHT,
  opts: CropOptions = {},
): GrayF32 {
  const window = opts.window ?? 1;
  const padX = opts.padX ?? PAD_X;
  const maxWidth = opts.maxWidth ?? 4096;
  // Python recomputes pad_y even for window 1: (1 * 1.4 - 1) / 2 is not 0.2.
  const padY = (window * (1 + 2 * (opts.padY ?? PAD_Y)) - 1) / 2;
  height = height * window;
  const x0 = box[0]!;
  const y0 = box[1]!;
  const x1 = box[2]!;
  const y1 = box[3]!;
  const h = Math.max(1, y1 - y0);
  const X0 = x0 - padX * h;
  const X1 = x1 + padX * h;
  const Y0 = y0 - padY * h;
  const Y1 = y1 + padY * h;
  const { width: W, height: H, data: G } = gray;
  const ix0 = Math.floor(X0);
  const iy0 = Math.floor(Y0);
  const ix1 = Math.ceil(X1);
  const iy1 = Math.ceil(Y1);
  const cw = Math.max(1, ix1 - ix0);
  const ch = Math.max(1, iy1 - iy0);
  const sx0 = Math.max(0, ix0);
  const sy0 = Math.max(0, iy0);
  const sx1 = Math.min(W, ix1);
  const sy1 = Math.min(H, iy1);
  const dark = opts.dark ?? isDarkLine(gray, box);
  const crop = new Uint8Array(cw * ch).fill(dark ? 0 : 255);
  if (sx1 > sx0 && sy1 > sy0) {
    for (let y = sy0; y < sy1; y++) {
      crop.set(G.subarray(y * W + sx0, y * W + sx1), (y - iy0) * cw + (sx0 - ix0));
    }
  }
  const outW = Math.max(WIDTH_MULTIPLE, Math.min(maxWidth, pyRound((cw * height) / ch)));
  const r = resize(
    { width: cw, height: ch, data: crop },
    outW,
    height,
    ch > height ? 'area' : 'linear',
  );
  const out = new Float32Array(outW * height);
  const R = r.data;
  if (dark) for (let i = 0; i < out.length; i++) out[i] = f32(R[i]! / 255);
  else for (let i = 0; i < out.length; i++) out[i] = inkF32(R[i]!);
  return { width: outW, height, data: out };
}

/**
 * Recognizer inputs for the line boxes of one page (line_mask.crop_lines
 * without a mask). `dark`: lineDarkness of the boxes, when already known.
 */
export function cropLines(
  gray: GrayU8,
  boxes: ArrayLike<number>[],
  height: number,
  opts: { window?: number; dark?: boolean[] | null } = {},
): GrayF32[] {
  return boxes.map((b, i) =>
    cropLine(gray, b, height, { window: opts.window ?? 1, dark: opts.dark?.[i] ?? null }),
  );
}

export interface Batch {
  /** float32 [B, 1, H, W] */
  data: Float32Array;
  dims: [number, number, number, number];
  widths: number[];
}

/** Right-pad ink maps to one width (a multiple of `multiple`). */
export function padBatch(lines: GrayF32[], multiple = WIDTH_MULTIPLE): Batch {
  const H = lines[0]!.height;
  let Wm = Math.max(...lines.map((x) => x.width));
  Wm = Math.ceil(Wm / multiple) * multiple;
  const data = new Float32Array(lines.length * H * Wm);
  lines.forEach((x, i) => {
    for (let y = 0; y < H; y++) {
      data.set(x.data.subarray(y * x.width, (y + 1) * x.width), (i * H + y) * Wm);
    }
  });
  return { data, dims: [lines.length, 1, H, Wm], widths: lines.map((x) => x.width) };
}

/** Group line indices into batches of similar width (narrowest first). */
export function widthBatches(
  widths: number[],
  maxBatch = 64,
  maxRatio = 1.3,
  minWidth = 64,
  maxArea = 64 * 640,
): number[][] {
  // Python's sorted() is stable, like Array.prototype.sort.
  const order = widths.map((_, i) => i).sort((a, b) => widths[a]! - widths[b]!);
  const batches: number[][] = [];
  for (const i of order) {
    const last = batches[batches.length - 1];
    if (
      last &&
      last.length < maxBatch &&
      Math.max(widths[i]!, minWidth) <= maxRatio * Math.max(widths[last[0]!]!, minWidth) &&
      (last.length + 1) * Math.max(widths[i]!, minWidth) <= maxArea
    ) {
      last.push(i);
    } else {
      batches.push([i]);
    }
  }
  return batches;
}
