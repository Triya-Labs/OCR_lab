// Ported from indra_ocr/det_post.py (indra-ocr 1.1.2, unchanged since 0.3.1, https://github.com/datalab-to/indra).
// Modified from the original (Apache-2.0): inference only (page_to_input, decode);
// encode_targets (training) is not ported. numpy dtype semantics are reproduced
// (float32 maps, float64 bincount sums), so boxes match given the same det output.

import { connectedComponents4, resize, type GrayF32, type GrayU8 } from './imgops';
import { npExpF32, pyRound } from './pymath';

const f32 = Math.fround; // module-local (see imgops.ts)

export const CORE_FRAC = 0.4;
export const CORE_X_SHRINK = 0.15;
export const OUT_STRIDE = 2;
export const INPUT_MULTIPLE = 32;

/**
 * Resize a uint8 page so its long side is `longSide` and pad to a multiple of 32
 * with white. Returns the float32 ink map [H, W] (0 = white) and the scale.
 */
export function pageToInput(gray: GrayU8, longSide: number): { x: GrayF32; scale: number } {
  const { width: w, height: h } = gray;
  const scale = longSide / Math.max(h, w);
  const nh = Math.max(1, pyRound(h * scale));
  const nw = Math.max(1, pyRound(w * scale));
  let g = gray;
  if (nh !== h || nw !== w) g = resize(gray, nw, nh, scale < 1 ? 'area' : 'linear');
  const ph = Math.ceil(nh / INPUT_MULTIPLE) * INPUT_MULTIPLE;
  const pw = Math.ceil(nw / INPUT_MULTIPLE) * INPUT_MULTIPLE;
  const out = new Float32Array(ph * pw);
  const D = g.data;
  for (let y = 0; y < nh; y++) {
    for (let x = 0; x < nw; x++) out[y * pw + x] = inkF32(D[y * nw + x]!);
  }
  return { x: { width: pw, height: ph, data: out }, scale };
}

const INK = new Float32Array(256);
for (let v = 0; v < 256; v++) INK[v] = f32(1 - f32(v / 255));

/** numpy `1.0 - g.astype(float32) / 255.0` for one uint8 value. */
export function inkF32(v: number): number {
  return INK[v]!;
}

/** One detected box in detector input pixels: x0, y0, x1, y1, score (float32 values). */
export type DetBox = [number, number, number, number, number];

/** numpy float32 sigmoid `1 / (1 + np.exp(-x))` (numpy's SIMD exp). */
function sigmoidF32(x: number): number {
  return f32(1 / f32(1 + npExpF32(-x)));
}

/**
 * Decode one page. out: [3, h, w] (core logit, top dist, bottom dist), row-major.
 * Returns boxes in input pixels.
 */
export function decode(
  out: Float32Array,
  h: number,
  w: number,
  thresh = 0.5,
  minArea = 2,
  growY = 0,
  growX = 0,
): DetBox[] {
  const n0 = h * w;
  const prob = new Float32Array(n0);
  const mask = new Uint8Array(n0);
  for (let i = 0; i < n0; i++) {
    const p = sigmoidF32(out[i]!);
    prob[i] = p;
    mask[i] = p > thresh ? 1 : 0;
  }
  const { n, labels, stats } = connectedComponents4(mask, w, h);
  if (n <= 1) return [];
  const s = OUT_STRIDE;
  // np.bincount casts the float32 weights to float64 and sums in raster order.
  const cnt = new Float64Array(n);
  const top = new Float64Array(n);
  const bot = new Float64Array(n);
  const sc = new Float64Array(n);
  for (let y = 0; y < h; y++) {
    const ys = f32(f32(y + 0.5) * s);
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const l = labels[i]!;
      if (l <= 0) continue;
      cnt[l]!++;
      top[l]! += f32(ys - out[n0 + i]!);
      bot[l]! += f32(ys + out[2 * n0 + i]!);
      sc[l]! += prob[i]!;
    }
  }
  const boxes: DetBox[] = [];
  for (let i = 1; i < n; i++) {
    if (stats[5 * i + 4]! < minArea) continue;
    const c = Math.max(f32(cnt[i]!), 1);
    const y0 = top[i]! / c;
    const y1 = bot[i]! / c;
    const score = sc[i]! / c;
    const lh = Math.max(1, y1 - y0);
    const ex = Math.min(CORE_X_SHRINK * lh, 0.5 * lh);
    const left = stats[5 * i]!;
    const x0 = left * s - ex;
    const x1 = (left + stats[5 * i + 2]!) * s + ex;
    boxes.push([
      f32(x0 - growX * lh),
      f32(y0 - growY * lh),
      f32(x1 + growX * lh),
      f32(y1 + growY * lh),
      f32(score),
    ]);
  }
  return boxes;
}
