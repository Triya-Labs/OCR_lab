// The OpenCV operations indra-ocr uses, reimplemented to match opencv-python
// 5.0.0 (the reference's build) bit for bit where its code is portable:
//   resize       INTER_AREA / INTER_LINEAR on uint8 (resize.cpp, C paths; the IPP
//                path is off for these, since cv::ipp::useIPP_NotExact() is false)
//   warpAffine   INTER_LINEAR, uint8 BORDER_REPLICATE, uint8 and float32
//                BORDER_CONSTANT (warp_kernels.simd.hpp; see WARP_SIMD_LANES)
//   connectedComponentsWithStats, connectivity 4 and 8
//   getRotationMatrix2D, np.rot90
// Ported from OpenCV (Apache-2.0); see docs/indra-pwa/04-python-to-ts-port-map.md §2.

import { clampInt as clampInt_, roundHalfEven as roundHalfEven_ } from './pymath';

// Module-local: imported bindings are property reads under Vitest's module
// transform, which made the per-pixel loops several times slower in tests.
const f32 = Math.fround;
const roundHalfEven = roundHalfEven_;
const clampInt = clampInt_;

export interface GrayU8 {
  width: number;
  height: number;
  data: Uint8Array;
}

export interface GrayF32 {
  width: number;
  height: number;
  data: Float32Array;
}

const DBL_EPSILON = 2.220446049250313e-16;
const COEF_BITS = 11; // INTER_RESIZE_COEF_BITS
const COEF_SCALE = 1 << COEF_BITS;

const sat8 = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : v);

// ---------------------------------------------------------------------------
// resize
// ---------------------------------------------------------------------------

export type Interp = 'area' | 'linear';

/** cv2.resize(src, (dw, dh), interpolation=INTER_AREA | INTER_LINEAR) for uint8 gray. */
export function resize(src: GrayU8, dw: number, dh: number, interp: Interp): GrayU8 {
  const sw = src.width;
  const sh = src.height;
  if (dw <= 0 || dh <= 0) throw new Error(`resize to ${dw}x${dh}`);
  if (dw === sw && dh === sh) return { width: sw, height: sh, data: src.data.slice() };
  const invX = dw / sw;
  const invY = dh / sh;
  const scaleX = 1 / invX;
  const scaleY = 1 / invY;
  const iscaleX = roundHalfEven(scaleX);
  const iscaleY = roundHalfEven(scaleY);
  const areaFast =
    Math.abs(scaleX - iscaleX) < DBL_EPSILON && Math.abs(scaleY - iscaleY) < DBL_EPSILON;
  let mode = interp;
  // At exactly 2x down, OpenCV's INTER_LINEAR is the fast area path.
  if (mode === 'linear' && areaFast && iscaleX === 2 && iscaleY === 2) mode = 'area';
  if (mode === 'area' && scaleX >= 1 && scaleY >= 1) {
    return areaFast
      ? resizeAreaFast(src, dw, dh, iscaleX, iscaleY)
      : resizeArea(src, dw, dh, scaleX, scaleY);
  }
  return resizeLinear(src, dw, dh, invX, invY, scaleX, scaleY, mode === 'area');
}

/** resizeAreaFast_ (integer scale). 2x2 uses (a+b+c+d+2)>>2; other scales sum*float(1/area), rounded half-even. */
function resizeAreaFast(src: GrayU8, dw: number, dh: number, kx: number, ky: number): GrayU8 {
  const { width: sw, height: sh, data: S } = src;
  const D = new Uint8Array(dw * dh);
  const area = kx * ky;
  const scale = f32(1 / area);
  const dwidth1 = Math.trunc(sw / kx);
  for (let dy = 0; dy < dh; dy++) {
    const sy0 = dy * ky;
    const row = dy * dw;
    if (sy0 >= sh) continue; // zeros
    const w = sy0 + ky <= sh ? dwidth1 : 0;
    let dx = 0;
    if (kx === 2 && ky === 2) {
      for (; dx < w; dx++) {
        const i = sy0 * sw + dx * 2;
        D[row + dx] = (S[i]! + S[i + 1]! + S[i + sw]! + S[i + sw + 1]! + 2) >> 2;
      }
    } else {
      for (; dx < w; dx++) {
        let sum = 0;
        for (let yy = 0; yy < ky; yy++) {
          const base = (sy0 + yy) * sw + dx * kx;
          for (let xx = 0; xx < kx; xx++) sum += S[base + xx]!;
        }
        D[row + dx] = sat8(roundHalfEven(f32(f32(sum) * scale)));
      }
    }
    for (; dx < dw; dx++) {
      // partial cells at the right/bottom edge
      let sum = 0;
      let count = 0;
      const sx0 = dx * kx;
      if (sx0 >= sw) {
        D[row + dx] = 0;
      }
      for (let yy = 0; yy < ky && sy0 + yy < sh; yy++) {
        for (let xx = 0; xx < kx && sx0 + xx < sw; xx++) {
          sum += S[(sy0 + yy) * sw + sx0 + xx]!;
          count++;
        }
      }
      D[row + dx] = sat8(roundHalfEven(f32(f32(sum) / count)));
    }
  }
  return { width: dw, height: dh, data: D };
}

interface AreaTab {
  di: Int32Array;
  si: Int32Array;
  alpha: Float32Array;
  n: number;
}

/** computeResizeAreaTab (cn = 1). */
function areaTab(ssize: number, dsize: number, scale: number): AreaTab {
  const di = new Int32Array(ssize * 2 + 2);
  const si = new Int32Array(ssize * 2 + 2);
  const alpha = new Float32Array(ssize * 2 + 2);
  let k = 0;
  for (let dx = 0; dx < dsize; dx++) {
    const fsx1 = dx * scale;
    const fsx2 = fsx1 + scale;
    const cellWidth = Math.min(scale, ssize - fsx1);
    let sx1 = Math.ceil(fsx1);
    let sx2 = Math.floor(fsx2);
    sx2 = Math.min(sx2, ssize - 1);
    sx1 = Math.min(sx1, sx2);
    if (sx1 - fsx1 > 1e-3) {
      di[k] = dx;
      si[k] = sx1 - 1;
      alpha[k++] = (sx1 - fsx1) / cellWidth;
    }
    for (let sx = sx1; sx < sx2; sx++) {
      di[k] = dx;
      si[k] = sx;
      alpha[k++] = 1.0 / cellWidth;
    }
    if (fsx2 - sx2 > 1e-3) {
      di[k] = dx;
      si[k] = sx2;
      alpha[k++] = Math.min(Math.min(fsx2 - sx2, 1), cellWidth) / cellWidth;
    }
  }
  return { di, si, alpha, n: k };
}

/** resizeArea_<uchar, float>: separable weighted box filter, float32 accumulation. */
function resizeArea(src: GrayU8, dw: number, dh: number, scaleX: number, scaleY: number): GrayU8 {
  const { width: sw, height: sh, data: S } = src;
  const xt = areaTab(sw, dw, scaleX);
  const yt = areaTab(sh, dh, scaleY);
  const D = new Uint8Array(dw * dh);
  const buf = new Float32Array(dw);
  const sum = new Float32Array(dw);
  const { di: xdi, si: xsi, alpha: xal, n: xn } = xt;
  let prevDy = yt.di[0]!;
  let prevSi = -1;
  for (let j = 0; j < yt.n; j++) {
    const beta = yt.alpha[j]!;
    const dy = yt.di[j]!;
    const si = yt.si[j]!;
    if (si !== prevSi) {
      // the horizontal pass of a source row (shared by the two rows it straddles)
      const rowOff = si * sw;
      buf.fill(0);
      for (let k = 0; k < xn; k++) {
        const d = xdi[k]!;
        buf[d] = f32(buf[d]! + f32(S[rowOff + xsi[k]!]! * xal[k]!));
      }
      prevSi = si;
    }
    if (dy !== prevDy) {
      store(prevDy);
      for (let x = 0; x < dw; x++) sum[x] = f32(beta * buf[x]!);
      prevDy = dy;
    } else {
      for (let x = 0; x < dw; x++) sum[x] = f32(sum[x]! + f32(beta * buf[x]!));
    }
  }
  store(prevDy);
  return { width: dw, height: dh, data: D };

  function store(dy: number): void {
    const row = dy * dw;
    for (let x = 0; x < dw; x++) D[row + x] = sat8(roundHalfEven(sum[x]!));
  }
}

/** Linear coefficients for one axis: source index and fixed-point weights (resize.cpp). */
function linearCoeffs(
  ssize: number,
  dsize: number,
  scale: number,
  inv: number,
  areaMode: boolean,
  clampSource: boolean,
): { ofs: Int32Array; a0: Int32Array; a1: Int32Array } {
  const ofs = new Int32Array(dsize);
  const a0 = new Int32Array(dsize);
  const a1 = new Int32Array(dsize);
  for (let d = 0; d < dsize; d++) {
    let s: number;
    let fr: number;
    if (!areaMode) {
      fr = f32((d + 0.5) * scale - 0.5);
      s = Math.floor(fr);
      fr = f32(fr - s);
    } else {
      s = Math.floor(d * scale);
      fr = f32(d + 1 - (s + 1) * inv);
      fr = fr <= 0 ? 0 : f32(fr - Math.floor(fr));
    }
    if (clampSource) {
      if (s < 0) {
        fr = 0;
        s = 0;
      }
      if (s >= ssize - 1) {
        fr = 0;
        s = ssize - 1;
      }
    }
    ofs[d] = s;
    a0[d] = roundHalfEven(f32(f32(1 - fr) * COEF_SCALE));
    a1[d] = roundHalfEven(f32(fr * COEF_SCALE));
  }
  return { ofs, a0, a1 };
}

/** resizeGeneric_ with HResizeLinear<uchar,int,short> and the uint8 VResizeLinear specialization. */
function resizeLinear(
  src: GrayU8,
  dw: number,
  dh: number,
  invX: number,
  invY: number,
  scaleX: number,
  scaleY: number,
  areaMode: boolean,
): GrayU8 {
  const { width: sw, height: sh, data: S } = src;
  const xc = linearCoeffs(sw, dw, scaleX, invX, areaMode, true);
  const yc = linearCoeffs(sh, dh, scaleY, invY, areaMode, false);
  // Horizontal pass per source row, computed lazily and cached.
  const cache = new Map<number, Int32Array>();
  const hrow = (sy: number): Int32Array => {
    let r = cache.get(sy);
    if (r) return r;
    r = new Int32Array(dw);
    const base = sy * sw;
    for (let dx = 0; dx < dw; dx++) {
      const sx = xc.ofs[dx]!;
      r[dx] =
        sx >= sw - 1
          ? S[base + sx]! * COEF_SCALE
          : S[base + sx]! * xc.a0[dx]! + S[base + sx + 1]! * xc.a1[dx]!;
    }
    if (cache.size > 4) cache.delete(cache.keys().next().value!);
    cache.set(sy, r);
    return r;
  };
  const D = new Uint8Array(dw * dh);
  for (let dy = 0; dy < dh; dy++) {
    const sy0 = yc.ofs[dy]!;
    const r0 = hrow(clampInt(sy0, 0, sh - 1));
    const r1 = hrow(clampInt(sy0 + 1, 0, sh - 1));
    const b0 = yc.a0[dy]!;
    const b1 = yc.a1[dy]!;
    const row = dy * dw;
    for (let x = 0; x < dw; x++) {
      D[row + x] = ((((b0 * (r0[x]! >> 4)) >> 16) + ((b1 * (r1[x]! >> 4)) >> 16) + 2) >> 2) & 0xff;
    }
  }
  return { width: dw, height: dh, data: D };
}

// ---------------------------------------------------------------------------
// Rotation and warpAffine
// ---------------------------------------------------------------------------

/** cv2.getRotationMatrix2D(center, angle, scale) as [m00, m01, m02, m10, m11, m12] (float64). */
export function rotationMatrix2D(cx: number, cy: number, angleDeg: number, scale = 1): number[] {
  // The C++ API takes Point2f: the centre is float32.
  const x = f32(cx);
  const y = f32(cy);
  const a = (angleDeg * Math.PI) / 180;
  const alpha = Math.cos(a) * scale;
  const beta = Math.sin(a) * scale;
  return [alpha, beta, (1 - alpha) * x - beta * y, -beta, alpha, beta * x + (1 - alpha) * y];
}

/**
 * Pixels per SIMD step of OpenCV's new warp kernels (2 x float32 lanes) in the
 * x86-64 wheels' AVX2 dispatch: x < floor(cols/16)*16 take the vector formula, the
 * rest the scalar tail. Both use fused multiply-adds there (vector v_fma, and the
 * tail's `x*M0 + y*M1 + M2` and `p0 + f*(p1-p0)` contracted by the compiler), which
 * reproduces opencv-python 5.0.0 bit for bit (golden/_imgops: 0 differing pixels
 * at 16 and 32 lanes).
 */
export const WARP_SIMD_LANES = 16;

function invertAffine(M: readonly number[]): number[] {
  const m = M.slice();
  let D = m[0]! * m[4]! - m[1]! * m[3]!;
  D = D !== 0 ? 1 / D : 0;
  const A11 = m[4]! * D;
  const A22 = m[0]! * D;
  m[0] = A11;
  m[1]! *= -D;
  m[3]! *= -D;
  m[4] = A22;
  const b1 = -m[0] * m[2]! - m[1]! * m[5]!;
  const b2 = -m[3]! * m[2]! - m[4] * m[5]!;
  m[2] = b1;
  m[5] = b2;
  return m;
}

/**
 * The inverse map as float32 and the first x of the scalar tail. Pixel (x, y)
 * samples (sx, sy): the vector lanes compute fma(m0, x, y*m1 + m2), the scalar
 * tail fma(x, m0, y*m1) + m2 (see WARP_SIMD_LANES).
 */
function warpSetup(width: number, M: readonly number[], lanes: number) {
  const m = invertAffine(M).map(f32) as [number, number, number, number, number, number];
  return { m, vecEnd: Math.floor(width / lanes) * lanes };
}

/** cv2.warpAffine(src, M, (w, h), flags=INTER_LINEAR, borderMode=BORDER_REPLICATE) on uint8. */
export function warpAffineU8Replicate(
  src: GrayU8,
  M: readonly number[],
  lanes = WARP_SIMD_LANES,
): GrayU8 {
  const { width: w, height: h, data: S } = src;
  const out = new Uint8Array(w * h);
  const { m, vecEnd } = warpSetup(w, M, lanes);
  const [m0, m1, m2, m3, m4, m5] = m;
  const xMax = w - 1;
  const yMax = h - 1;
  for (let y = 0; y < h; y++) {
    const ym1 = f32(y * m1);
    const ym4 = f32(y * m4);
    const Mx = f32(ym1 + m2);
    const My = f32(ym4 + m5);
    for (let x = 0; x < w; x++) {
      let sx: number, sy: number;
      if (x < vecEnd) {
        sx = f32(m0 * x + Mx);
        sy = f32(m3 * x + My);
      } else {
        sx = f32(f32(x * m0 + ym1) + m2);
        sy = f32(f32(x * m3 + ym4) + m5);
      }
      const ix = Math.floor(sx);
      const iy = Math.floor(sy);
      const fx = f32(sx - ix);
      const fy = f32(sy - iy);
      const x0 = ix < 0 ? 0 : ix > xMax ? xMax : ix;
      const x1 = ix + 1 < 0 ? 0 : ix + 1 > xMax ? xMax : ix + 1;
      const r0 = (iy < 0 ? 0 : iy > yMax ? yMax : iy) * w;
      const r1 = (iy + 1 < 0 ? 0 : iy + 1 > yMax ? yMax : iy + 1) * w;
      const p00 = S[r0 + x0]!;
      const p01 = S[r0 + x1]!;
      const p10 = S[r1 + x0]!;
      const p11 = S[r1 + x1]!;
      const v0 = f32(fx * (p01 - p00) + p00);
      const v1 = f32(fx * (p11 - p10) + p10);
      out[y * w + x] = sat8(roundHalfEven(f32(fy * f32(v1 - v0) + v0)));
    }
  }
  return { width: w, height: h, data: out };
}

/**
 * cv2.warpAffine(src, M, (w, h)) on float32 (INTER_LINEAR, BORDER_CONSTANT 0).
 * `out` (w * h) is reused when given, to save allocations in loops.
 */
export function warpAffineF32Constant(
  src: GrayF32,
  M: readonly number[],
  lanes = WARP_SIMD_LANES,
  out = new Float32Array(src.width * src.height),
): GrayF32 {
  const { width: w, height: h, data: S } = src;
  const { m, vecEnd } = warpSetup(w, M, lanes);
  const [m0, m1, m2, m3, m4, m5] = m;
  const wi = w - 1;
  const hi = h - 1;
  for (let y = 0; y < h; y++) {
    const ym1 = f32(y * m1);
    const ym4 = f32(y * m4);
    const Mx = f32(ym1 + m2);
    const My = f32(ym4 + m5);
    for (let x = 0; x < w; x++) {
      let sx: number, sy: number;
      if (x < vecEnd) {
        sx = f32(m0 * x + Mx);
        sy = f32(m3 * x + My);
      } else {
        sx = f32(f32(x * m0 + ym1) + m2);
        sy = f32(f32(x * m3 + ym4) + m5);
      }
      const ix = Math.floor(sx);
      const iy = Math.floor(sy);
      const fx = f32(sx - ix);
      const fy = f32(sy - iy);
      if (ix >= 0 && iy >= 0 && ix < wi && iy < hi) {
        // All four taps inside (most pixels): the same arithmetic without the checks.
        const r = iy * w + ix;
        const q00 = S[r]!;
        const q10 = S[r + w]!;
        const u0 = f32(fx * f32(S[r + 1]! - q00) + q00);
        const u1 = f32(fx * f32(S[r + w + 1]! - q10) + q10);
        out[y * w + x] = f32(fy * f32(u1 - u0) + u0);
        continue;
      }
      // Fully outside: all four taps are border zeros.
      if (ix < -1 || ix >= w || iy < -1 || iy >= h) {
        out[y * w + x] = 0;
        continue;
      }
      const in0 = iy >= 0;
      const in1 = iy + 1 < h;
      const inL = ix >= 0;
      const inR = ix + 1 < w;
      const r0 = iy * w;
      const r1 = r0 + w;
      const p00 = in0 && inL ? S[r0 + ix]! : 0;
      const p01 = in0 && inR ? S[r0 + ix + 1]! : 0;
      const p10 = in1 && inL ? S[r1 + ix]! : 0;
      const p11 = in1 && inR ? S[r1 + ix + 1]! : 0;
      const v0 = f32(fx * f32(p01 - p00) + p00);
      const v1 = f32(fx * f32(p11 - p10) + p10);
      out[y * w + x] = f32(fy * f32(v1 - v0) + v0);
    }
  }
  return { width: w, height: h, data: out };
}

/**
 * cv2.warpAffine(src, M, (w, h)) on uint8 (INTER_LINEAR, BORDER_CONSTANT 0).
 * With `rowSums` (length h), nothing is written: each output row's pixel sum
 * (`r.sum(1)`, exact integers) goes there instead (estimate_skew's profile).
 */
export function warpAffineU8Constant(
  src: GrayU8,
  M: readonly number[],
  lanes = WARP_SIMD_LANES,
  rowSums?: Float64Array,
): GrayU8 {
  const { width: w, height: h, data: S } = src;
  const out = rowSums ? null : new Uint8Array(w * h);
  const { m, vecEnd } = warpSetup(w, M, lanes);
  const [m0, m1, m2, m3, m4, m5] = m;
  const wi = w - 1;
  const hi = h - 1;
  for (let y = 0; y < h; y++) {
    const ym1 = f32(y * m1);
    const ym4 = f32(y * m4);
    const Mx = f32(ym1 + m2);
    const My = f32(ym4 + m5);
    let sum = 0;
    for (let x = 0; x < w; x++) {
      let sx: number, sy: number;
      if (x < vecEnd) {
        sx = f32(m0 * x + Mx);
        sy = f32(m3 * x + My);
      } else {
        sx = f32(f32(x * m0 + ym1) + m2);
        sy = f32(f32(x * m3 + ym4) + m5);
      }
      const ix = Math.floor(sx);
      const iy = Math.floor(sy);
      let t: number;
      if (ix >= 0 && iy >= 0 && ix < wi && iy < hi) {
        // All four taps inside (most pixels): the same arithmetic without the checks.
        const r = iy * w + ix;
        const q00 = S[r]!;
        const q01 = S[r + 1]!;
        const q10 = S[r + w]!;
        const q11 = S[r + w + 1]!;
        if ((q00 | q01 | q10 | q11) === 0) continue; // blank paper: exactly 0
        const fx = f32(sx - ix);
        const fy = f32(sy - iy);
        const u0 = f32(fx * (q01 - q00) + q00);
        const u1 = f32(fx * (q11 - q10) + q10);
        t = f32(fy * f32(u1 - u0) + u0);
      } else if (ix < -1 || ix >= w || iy < -1 || iy >= h) {
        continue; // fully outside: all four taps are border zeros
      } else {
        const fx = f32(sx - ix);
        const fy = f32(sy - iy);
        const in0 = iy >= 0;
        const in1 = iy + 1 < h;
        const inL = ix >= 0;
        const inR = ix + 1 < w;
        const r0 = iy * w;
        const r1 = r0 + w;
        const p00 = in0 && inL ? S[r0 + ix]! : 0;
        const p01 = in0 && inR ? S[r0 + ix + 1]! : 0;
        const p10 = in1 && inL ? S[r1 + ix]! : 0;
        const p11 = in1 && inR ? S[r1 + ix + 1]! : 0;
        const v0 = f32(fx * (p01 - p00) + p00);
        const v1 = f32(fx * (p11 - p10) + p10);
        t = f32(fy * f32(v1 - v0) + v0);
      }
      // round half to even (t is in [0, 255]: no saturation)
      let v = Math.floor(t + 0.5);
      if (v - t === 0.5 && (v & 1) === 1) v--;
      if (out) out[y * w + x] = v;
      else sum += v;
    }
    if (rowSums) rowSums[y] = sum;
  }
  return { width: w, height: h, data: out ?? new Uint8Array(0) };
}

/**
 * For each source pixel (x, y): the first column x' >= x where the row pair
 * (y, y + 1) holds ink (non-zero), or w. A bilinear sample whose top-left tap
 * is (ix, iy) is exactly 0 when next[iy * w + ix] > ix + 1.
 */
function nextInk(src: GrayU8): Int32Array {
  const { width: w, height: h, data: S } = src;
  const next = new Int32Array(w * h);
  for (let y = 0; y < h; y++) {
    const r = y * w;
    const r1 = y + 1 < h ? r + w : -1;
    let n = w;
    for (let x = w - 1; x >= 0; x--) {
      if (S[r + x]! || (r1 >= 0 && S[r1 + x]!)) n = x;
      next[r + x] = n;
    }
  }
  return next;
}

const NEXT_INK = new WeakMap<Uint8Array, Int32Array>();
const SKIP_EPS = 1e-3; // sample-position slack for the skips (pixels)

/**
 * The row sums of cv2.warpAffine(src, M, (w, h)) on uint8 (INTER_LINEAR,
 * BORDER_CONSTANT 0): `r.sum(1)`, exactly as warpAffineU8Constant's, but
 * without evaluating the pixels that are certainly 0 (sampled outside the
 * page or on blank paper). Each skip stops a pixel short of where a real-valued
 * sample position could reach ink, so float32 rounding cannot hide a pixel.
 */
export function warpRowSumsU8(
  src: GrayU8,
  M: readonly number[],
  rowSums: Float64Array,
  lanes = WARP_SIMD_LANES,
): Float64Array {
  const { width: w, height: h, data: S } = src;
  let next = NEXT_INK.get(S);
  if (!next) NEXT_INK.set(S, (next = nextInk(src)));
  const { m, vecEnd } = warpSetup(w, M, lanes);
  const [m0, m1, m2, m3, m4, m5] = m;
  const wi = w - 1;
  const hi = h - 1;
  for (let y = 0; y < h; y++) {
    const ym1 = f32(y * m1);
    const ym4 = f32(y * m4);
    const Mx = f32(ym1 + m2);
    const My = f32(ym4 + m5);
    // x range where the sample can touch the page: sx in [-1, w), sy in [-1, h),
    // widened by SKIP_EPS (float32 rounding of a coordinate under 2^11 is < 2^-12)
    let lo = 0;
    let hiX = w - 1;
    for (const [k, c, top] of [
      [m0, Mx, w],
      [m3, My, h],
    ] as const) {
      if (k > 0) {
        lo = Math.max(lo, Math.floor((-1 - SKIP_EPS - c) / k) - 1);
        hiX = Math.min(hiX, Math.ceil((top + SKIP_EPS - c) / k) + 1);
      } else if (k < 0) {
        lo = Math.max(lo, Math.floor((top + SKIP_EPS - c) / k) - 1);
        hiX = Math.min(hiX, Math.ceil((-1 - SKIP_EPS - c) / k) + 1);
      } else if (!(c >= -1 - SKIP_EPS && c < top + SKIP_EPS)) hiX = -1;
    }
    let sum = 0;
    for (let x = lo; x <= hiX; x++) {
      let sx: number, sy: number;
      if (x < vecEnd) {
        sx = f32(m0 * x + Mx);
        sy = f32(m3 * x + My);
      } else {
        sx = f32(f32(x * m0 + ym1) + m2);
        sy = f32(f32(x * m3 + ym4) + m5);
      }
      const ix = Math.floor(sx);
      const iy = Math.floor(sy);
      let t: number;
      if (ix >= 0 && iy >= 0 && ix < wi && iy < hi) {
        const r = iy * w + ix;
        const nx = next[r]!;
        if (nx > ix + 1) {
          // Blank taps: skip while the sample stays on this row pair, left of the ink.
          if (m0 > 0) {
            let xe = (nx - 1 - SKIP_EPS - Mx) / m0; // sx < nx - 1 keeps the taps blank
            if (m3 > 0) xe = Math.min(xe, (iy + 1 - SKIP_EPS - My) / m3);
            else if (m3 < 0) xe = Math.min(xe, (iy + SKIP_EPS - My) / m3);
            const xs = Math.ceil(xe) - 1; // the last x strictly before xe
            if (xs > x) x = xs;
          }
          continue;
        }
        const q00 = S[r]!;
        const q01 = S[r + 1]!;
        const q10 = S[r + w]!;
        const q11 = S[r + w + 1]!;
        const fx = f32(sx - ix);
        const fy = f32(sy - iy);
        const u0 = f32(fx * (q01 - q00) + q00);
        const u1 = f32(fx * (q11 - q10) + q10);
        t = f32(fy * f32(u1 - u0) + u0);
      } else if (ix < -1 || ix >= w || iy < -1 || iy >= h) {
        continue;
      } else {
        const fx = f32(sx - ix);
        const fy = f32(sy - iy);
        const in0 = iy >= 0;
        const in1 = iy + 1 < h;
        const inL = ix >= 0;
        const inR = ix + 1 < w;
        const r0 = iy * w;
        const r1 = r0 + w;
        const p00 = in0 && inL ? S[r0 + ix]! : 0;
        const p01 = in0 && inR ? S[r0 + ix + 1]! : 0;
        const p10 = in1 && inL ? S[r1 + ix]! : 0;
        const p11 = in1 && inR ? S[r1 + ix + 1]! : 0;
        const v0 = f32(fx * (p01 - p00) + p00);
        const v1 = f32(fx * (p11 - p10) + p10);
        t = f32(fy * f32(v1 - v0) + v0);
      }
      let v = Math.floor(t + 0.5);
      if (v - t === 0.5 && (v & 1) === 1) v--;
      sum += v;
    }
    rowSums[y] = sum;
  }
  return rowSums;
}

/** np.rot90(img, k): k quarter turns counter-clockwise (negative k: clockwise). */
export function rot90(src: GrayU8, k: number): GrayU8 {
  const t = ((k % 4) + 4) % 4;
  const { width: w, height: h, data: S } = src;
  if (t === 0) return { width: w, height: h, data: S.slice() };
  if (t === 2) {
    const out = new Uint8Array(w * h);
    for (let i = 0, n = w * h; i < n; i++) out[i] = S[n - 1 - i]!;
    return { width: w, height: h, data: out };
  }
  const out = new Uint8Array(w * h); // new size: h wide, w high
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      // counter-clockwise (t=1): new(r, c) = old(c, w-1-r); clockwise (t=3): new(r, c) = old(h-1-c, r)
      const idx = t === 1 ? (w - 1 - x) * h + y : x * h + (h - 1 - y);
      out[idx] = S[y * w + x]!;
    }
  }
  return { width: h, height: w, data: out };
}

// ---------------------------------------------------------------------------
// Connected components
// ---------------------------------------------------------------------------

export interface Components {
  /** Number of labels including the background (label 0). */
  n: number;
  labels: Int32Array;
  /** Per label: left, top, width, height, area (cv2.CC_STAT_* order). */
  stats: Int32Array;
}

/**
 * cv2.connectedComponentsWithStats(mask, connectivity=4). Labels are numbered in
 * raster order of each component's first pixel, as OpenCV's two-pass labelling
 * (union to the smaller label, then flattening) numbers them.
 */
export function connectedComponents4(mask: Uint8Array, width: number, height: number): Components {
  const labels = new Int32Array(width * height);
  const parent: number[] = [0];
  const find = (a: number): number => {
    while (parent[a]! !== a) {
      parent[a] = parent[parent[a]!]!;
      a = parent[a]!;
    }
    return a;
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (!mask[i]) continue;
      const up = y > 0 ? labels[i - width]! : 0;
      const left = x > 0 ? labels[i - 1]! : 0;
      if (!up && !left) {
        const l = parent.length;
        parent.push(l);
        labels[i] = l;
      } else if (up && left) {
        const a = find(up);
        const b = find(left);
        const r = Math.min(a, b);
        parent[a] = r;
        parent[b] = r;
        labels[i] = r;
      } else {
        labels[i] = up || left;
      }
    }
  }
  // Flatten: consecutive labels in order of each root's provisional label.
  const final = new Int32Array(parent.length);
  let n = 1;
  for (let l = 1; l < parent.length; l++) final[l] = find(l) === l ? n++ : final[find(l)]!;
  const stats = new Int32Array(n * 5);
  for (let l = 0; l < n; l++) {
    stats[l * 5] = width; // left (min)
    stats[l * 5 + 1] = height; // top (min)
    stats[l * 5 + 2] = -1; // right (max), converted to width below
    stats[l * 5 + 3] = -1; // bottom (max)
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const l = labels[i] ? final[labels[i]!]! : 0;
      labels[i] = l;
      const s = l * 5;
      if (x < stats[s]!) stats[s] = x;
      if (y < stats[s + 1]!) stats[s + 1] = y;
      if (x > stats[s + 2]!) stats[s + 2] = x;
      if (y > stats[s + 3]!) stats[s + 3] = y;
      stats[s + 4]!++;
    }
  }
  for (let l = 0; l < n; l++) {
    const s = l * 5;
    if (stats[s + 4] === 0) {
      stats[s] = stats[s + 1] = stats[s + 2] = stats[s + 3] = 0;
      continue;
    }
    stats[s + 2] = stats[s + 2]! - stats[s]! + 1;
    stats[s + 3] = stats[s + 3]! - stats[s + 1]! + 1;
  }
  return { n, labels, stats };
}

/**
 * cv2.connectedComponentsWithStats(mask, connectivity=8). OpenCV labels
 * 8-connectivity block-wise (BBDT / Spaghetti: 2x2 blocks, block rows top to
 * bottom, blocks left to right), so a component's label follows the first 2x2
 * block that holds one of its pixels. Labels and stats are in that order.
 */
export function connectedComponents8(mask: Uint8Array, width: number, height: number): Components {
  const raw = new Int32Array(width * height);
  const parent: number[] = [0];
  const find = (a: number): number => {
    while (parent[a]! !== a) {
      parent[a] = parent[parent[a]!]!;
      a = parent[a]!;
    }
    return a;
  };
  const union = (a: number, b: number): number => {
    const ra = find(a);
    const rb = find(b);
    const r = Math.min(ra, rb);
    parent[ra] = r;
    parent[rb] = r;
    return r;
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (!mask[i]) continue;
      let l = 0;
      const nb = [
        y > 0 && x > 0 ? raw[i - width - 1]! : 0,
        y > 0 ? raw[i - width]! : 0,
        y > 0 && x + 1 < width ? raw[i - width + 1]! : 0,
        x > 0 ? raw[i - 1]! : 0,
      ];
      for (const q of nb) if (q) l = l ? union(l, q) : find(q);
      if (!l) {
        l = parent.length;
        parent.push(l);
      }
      raw[i] = l;
    }
  }
  // Order of the components: the first 2x2 block (block-raster order) holding a pixel.
  const firstBlock = new Map<number, number>();
  const bw = Math.ceil(width / 2);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const l = raw[y * width + x]!;
      if (!l) continue;
      const r = find(l);
      const blk = (y >> 1) * bw + (x >> 1);
      const cur = firstBlock.get(r);
      if (cur === undefined || blk < cur) firstBlock.set(r, blk);
    }
  }
  const roots = [...firstBlock.keys()].sort((a, b) => firstBlock.get(a)! - firstBlock.get(b)!);
  const final = new Map<number, number>(roots.map((r, k) => [r, k + 1]));
  const n = roots.length + 1;
  const labels = new Int32Array(width * height);
  const stats = new Int32Array(n * 5);
  for (let l = 0; l < n; l++) {
    stats[l * 5] = width;
    stats[l * 5 + 1] = height;
    stats[l * 5 + 2] = -1;
    stats[l * 5 + 3] = -1;
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const l = raw[i] ? final.get(find(raw[i]!))! : 0;
      labels[i] = l;
      const s = l * 5;
      if (x < stats[s]!) stats[s] = x;
      if (y < stats[s + 1]!) stats[s + 1] = y;
      if (x > stats[s + 2]!) stats[s + 2] = x;
      if (y > stats[s + 3]!) stats[s + 3] = y;
      stats[s + 4]!++;
    }
  }
  for (let l = 0; l < n; l++) {
    const s = l * 5;
    if (stats[s + 4] === 0) {
      stats[s] = stats[s + 1] = stats[s + 2] = stats[s + 3] = 0;
      continue;
    }
    stats[s + 2] = stats[s + 2]! - stats[s]! + 1;
    stats[s + 3] = stats[s + 3]! - stats[s + 1]! + 1;
  }
  return { n, labels, stats };
}
