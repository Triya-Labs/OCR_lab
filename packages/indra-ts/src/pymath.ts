// Python / numpy / C numeric semantics the port must reproduce exactly
// (docs/indra-pwa/04-python-to-ts-port-map.md §2).

/** float32 rounding of a JS number (C `float` arithmetic: wrap every operation). */
export const f32 = Math.fround;

/**
 * Round half to even: Python 3 `round(x)`, numpy `rint`, OpenCV `cvRound` and
 * `saturate_cast<int>(float)` (SSE cvtps2dq). `Math.round` rounds half up instead.
 */
export function roundHalfEven(x: number): number {
  const r = Math.round(x);
  return Math.abs(x - Math.trunc(x)) === 0.5 ? 2 * Math.round(x / 2) : r;
}

/** Python `round(x)` with no ndigits: banker's rounding to an integer. */
export const pyRound = roundHalfEven;

/** Python `int(x)`: truncation toward zero. */
export const pyInt = Math.trunc;

/** numpy `median`: the mean of the two middle values for an even count (float64). */
export function median(values: ArrayLike<number>): number {
  const n = values.length;
  if (n === 0) return NaN;
  const a = Float64Array.from(values).sort();
  const m = n >> 1;
  return n % 2 ? a[m]! : (a[m - 1]! + a[m]!) / 2;
}

/**
 * float32 fused multiply-add round(a*b + c) as SIMD FMA computes it. a*b is exact
 * in float64 (24+24 bits); the sum is rounded once to float64, then to float32,
 * which differs from a true single rounding only in vanishingly rare ties.
 */
export function fmaF32(a: number, b: number, c: number): number {
  return Math.fround(a * b + c);
}

/** numpy-style clip of an integer to [lo, hi]. */
export function clampInt(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

/**
 * numpy's float32 `add.reduce` over n elements (`a[off + i*stride]`): pairwise
 * summation in float32 (blocks of up to 128 with 8 accumulators, halves split at
 * a multiple of 8). The reduction starts from the identity 0 and sums all n
 * elements pairwise; it does not peel off the first element (checked against
 * numpy 2.5.3 on contiguous 1-D arrays and on the rows of 2-D arrays).
 */
export function pairwiseSumF32(
  a: ArrayLike<number>,
  off = 0,
  n = a.length - off,
  stride = 1,
): number {
  if (n < 8) {
    let res = 0;
    for (let i = 0; i < n; i++) res = f32(res + a[off + i * stride]!);
    return res;
  }
  if (n <= 128) {
    // Eight float32 accumulators (locals, rounded on every add: no allocation).
    let r0 = f32(a[off]!);
    let r1 = f32(a[off + stride]!);
    let r2 = f32(a[off + 2 * stride]!);
    let r3 = f32(a[off + 3 * stride]!);
    let r4 = f32(a[off + 4 * stride]!);
    let r5 = f32(a[off + 5 * stride]!);
    let r6 = f32(a[off + 6 * stride]!);
    let r7 = f32(a[off + 7 * stride]!);
    let i = 8;
    const end = n - (n % 8);
    for (; i < end; i += 8) {
      const k = off + i * stride;
      r0 = f32(r0 + a[k]!);
      r1 = f32(r1 + a[k + stride]!);
      r2 = f32(r2 + a[k + 2 * stride]!);
      r3 = f32(r3 + a[k + 3 * stride]!);
      r4 = f32(r4 + a[k + 4 * stride]!);
      r5 = f32(r5 + a[k + 5 * stride]!);
      r6 = f32(r6 + a[k + 6 * stride]!);
      r7 = f32(r7 + a[k + 7 * stride]!);
    }
    let res = f32(f32(f32(r0 + r1) + f32(r2 + r3)) + f32(f32(r4 + r5) + f32(r6 + r7)));
    for (; i < n; i++) res = f32(res + a[off + i * stride]!);
    return res;
  }
  let n2 = Math.trunc(n / 2);
  n2 -= n2 % 8;
  return f32(
    pairwiseSumF32(a, off, n2, stride) + pairwiseSumF32(a, off + n2 * stride, n - n2, stride),
  );
}

/** numpy's float64 `add.reduce`: the same pairwise summation as pairwiseSumF32, in float64. */
export function pairwiseSumF64(a: ArrayLike<number>, off = 0, n = a.length - off): number {
  if (n < 8) {
    let res = 0;
    for (let i = 0; i < n; i++) res += a[off + i]!;
    return res;
  }
  if (n <= 128) {
    const r = new Float64Array(8);
    for (let j = 0; j < 8; j++) r[j] = a[off + j]!;
    let i = 8;
    const end = n - (n % 8);
    for (; i < end; i += 8) for (let j = 0; j < 8; j++) r[j] = r[j]! + a[off + i + j]!;
    let res = r[0]! + r[1]! + (r[2]! + r[3]!) + (r[4]! + r[5]! + (r[6]! + r[7]!));
    for (; i < n; i++) res += a[off + i]!;
    return res;
  }
  let n2 = Math.trunc(n / 2);
  n2 -= n2 % 8;
  return pairwiseSumF64(a, off, n2) + pairwiseSumF64(a, off + n2, n - n2);
}

/** numpy `np.mean(list_of_floats)`: the pairwise float64 sum divided by n. */
export function meanF64(a: ArrayLike<number>): number {
  return pairwiseSumF64(a) / a.length;
}

/** numpy `a.mean()` of a float32 array: the pairwise float32 sum divided by n in float32. */
export function meanF32(a: ArrayLike<number>): number {
  return f32(pairwiseSumF32(a) / a.length);
}

/** numpy `median` of a float32 array: float32 result (the two middle values averaged in float32). */
export function medianF32(values: ArrayLike<number>): number {
  const n = values.length;
  if (n === 0) return NaN;
  const a = Float32Array.from(values).sort();
  const m = n >> 1;
  return n % 2 ? a[m]! : f32(f32(a[m - 1]! + a[m]!) / 2);
}

// ---------------------------------------------------------------------------
// numpy's float32 SIMD exp / log (x86-64 AVX512F and AVX2+FMA3 kernels,
// numpy/_core/src/umath/loops_exponent_log.dispatch.c.src). They are not
// correctly rounded (up to 2.5 / 3.8 ulp), so Math.exp / Math.log would differ
// in the last bit for a few percent of inputs. Ported from numpy (BSD-3-Clause).
// ---------------------------------------------------------------------------

const F32 = new Float32Array(1);
const U32 = new Uint32Array(F32.buffer);

/** The adjacent float32 above (dir > 0) or below (dir < 0) a finite float32 x. */
function nextF32(x: number, dir: number): number {
  if (x === 0) return dir > 0 ? 1.401298464324817e-45 : -1.401298464324817e-45;
  F32[0] = x;
  U32[0]! += x > 0 === dir > 0 ? 1 : -1;
  return F32[0]!;
}

/** Exact float32 fused multiply-add: a*b + c rounded once (a, b, c float32 values). */
export function fmaF32Exact(a: number, b: number, c: number): number {
  const p = a * b; // exact: 24 + 24 bits
  const t = p + c;
  const r = f32(t);
  if (r === t) return r;
  // Double rounding can only go wrong when t is exactly a float32 midpoint.
  const o = nextF32(r, t > r ? 1 : -1);
  if (2 * t !== r + o) return r;
  const bp = t - c;
  const err = p - bp + (c - (t - bp)); // TwoSum: p + c = t + err exactly
  if (err === 0) return r;
  return err > 0 === o > r ? o : r;
}

const LOG2E_F = f32(1.4426950408889634);
const LOGE2_F = f32(0.6931471805599453);
const SQRT1_2_F = f32(0.7071067811865476);
const EXP_C1 = f32(-6.93145752e-1);
const EXP_C2 = f32(-1.42860677e-6);
// npy_simd_data.h coefficients (C float literals: each rounded to float32).
const EXP_P = [
  9.999999999980870924916e-1, 7.257664613233124478488e-1, 2.473615434895520810817e-1,
  5.114512081637298353406e-2, 6.757896990527504603057e-3, 5.082762527590693718096e-4,
].map(f32);
const EXP_Q = [1, -2.742335390411667452936e-1, 2.159509375685829852307e-2].map(f32);
const LOG_P = [
  0, 9.999999999999998702752e-1, 2.112677543073053063722, 1.480000633576506585156,
  3.808837741388407920751e-1, 2.589979117907922693523e-2,
].map(f32);
const LOG_Q = [
  1, 2.612677543073109236779, 2.453006071784736363091, 9.864942958519418960339e-1,
  1.546476374983906719538e-1, 5.87509540312457434295e-3,
].map(f32);
const RINT_MAGIC = 12582912; // 0x1.8p+23

/** numpy float32 `np.exp` (SIMD kernel) of a float32 value. */
export function npExpF32(xin: number): number {
  if (xin !== xin) return NaN;
  if (xin >= 88.72283935546875) return Infinity;
  if (xin <= -103.97208404541016) return 0;
  let q = f32(xin * LOG2E_F);
  q = f32(f32(q + RINT_MAGIC) - RINT_MAGIC);
  let x = fmaF32Exact(q, EXP_C1, xin);
  x = fmaF32Exact(q, EXP_C2, x);
  x = fmaF32Exact(q, 0, x);
  let num = fmaF32Exact(EXP_P[5]!, x, EXP_P[4]!);
  for (let k = 3; k >= 0; k--) num = fmaF32Exact(num, x, EXP_P[k]!);
  let den = fmaF32Exact(EXP_Q[2]!, x, EXP_Q[1]!);
  den = fmaF32Exact(den, x, EXP_Q[0]!);
  return f32(f32(num / den) * 2 ** q); // scalef: one rounding (denormals included)
}

/** numpy float32 `np.log` (SIMD kernel) of a float32 value. */
export function npLogF32(xin: number): number {
  if (xin !== xin) return NaN;
  if (xin < 0) return NaN;
  if (xin === 0) return -Infinity;
  if (xin === Infinity) return Infinity;
  // getexp / getmant (_MM_MANT_NORM_p5_1): xin = m * 2^e with m in [0.5, 1)
  let e = Math.floor(Math.log2(xin));
  if (2 ** e > xin) e--;
  else if (2 ** (e + 1) <= xin) e++;
  let exponent = e + 1;
  let x = xin / 2 ** exponent; // exact
  if (x <= SQRT1_2_F) {
    x = x + x;
    exponent -= 1;
  }
  x = f32(x - 1);
  let num = fmaF32Exact(LOG_P[5]!, x, LOG_P[4]!);
  for (let k = 3; k >= 0; k--) num = fmaF32Exact(num, x, LOG_P[k]!);
  let den = fmaF32Exact(LOG_Q[5]!, x, LOG_Q[4]!);
  for (let k = 3; k >= 0; k--) den = fmaF32Exact(den, x, LOG_Q[k]!);
  return fmaF32Exact(exponent, LOGE2_F, f32(num / den));
}

/** numpy float32 `np.logaddexp(x, y)`: npy_logaddexpf, with libm expf / log1pf. */
export function logaddexpF32(x: number, y: number): number {
  if (x === y) return f32(x + LOGE2_F);
  const tmp = f32(x - y);
  if (tmp > 0) return f32(x + f32(Math.log1p(f32(Math.exp(-tmp)))));
  if (tmp <= 0) return f32(y + f32(Math.log1p(f32(Math.exp(tmp)))));
  return tmp;
}
