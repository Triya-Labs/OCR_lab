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
