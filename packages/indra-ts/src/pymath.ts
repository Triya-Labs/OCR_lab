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
    const r = new Float32Array(8);
    for (let j = 0; j < 8; j++) r[j] = a[off + j * stride]!;
    let i = 8;
    const end = n - (n % 8);
    for (; i < end; i += 8) {
      for (let j = 0; j < 8; j++) r[j] = r[j]! + a[off + (i + j) * stride]!;
    }
    let res = f32(
      f32(f32(r[0]! + r[1]!) + f32(r[2]! + r[3]!)) + f32(f32(r[4]! + r[5]!) + f32(r[6]! + r[7]!)),
    );
    for (; i < n; i++) res = f32(res + a[off + i * stride]!);
    return res;
  }
  let n2 = Math.trunc(n / 2);
  n2 -= n2 % 8;
  return f32(
    pairwiseSumF32(a, off, n2, stride) + pairwiseSumF32(a, off + n2 * stride, n - n2, stride),
  );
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
