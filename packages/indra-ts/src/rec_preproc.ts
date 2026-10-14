// Ported from indra_ocr/rec_preproc.py and indra_ocr/line_mask.py (crop_lines)
// (indra-ocr 0.3.1, https://github.com/datalab-to/indra).
// Modified from the original (Apache-2.0): the CenterMask path of crop_lines
// (mask.onnx) is not ported, since models v3.1 ship no mask model.

import { inkF32 } from './det_post';
import { resize, type GrayF32, type GrayU8 } from './imgops';
import { pyRound } from './pymath';

export const LINE_HEIGHT = 32;
export const PAD_Y = 0.2;
export const PAD_X = 0.3;
export const WIDTH_MULTIPLE = 8;

/** Crop one line from a uint8 page and return a float32 ink map [height, W]. */
export function cropLine(
  gray: GrayU8,
  box: ArrayLike<number>,
  height = LINE_HEIGHT,
  padY = PAD_Y,
  padX = PAD_X,
  maxWidth = 4096,
): GrayF32 {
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
  const crop = new Uint8Array(cw * ch).fill(255);
  const sx0 = Math.max(0, ix0);
  const sy0 = Math.max(0, iy0);
  const sx1 = Math.min(W, ix1);
  const sy1 = Math.min(H, iy1);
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
  for (let i = 0; i < out.length; i++) out[i] = inkF32(r.data[i]!);
  return { width: outW, height, data: out };
}

/** Recognizer inputs for the line boxes of one page (line_mask.crop_lines without a mask). */
export function cropLines(gray: GrayU8, boxes: ArrayLike<number>[], height: number): GrayF32[] {
  return boxes.map((b) => cropLine(gray, b, height));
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
