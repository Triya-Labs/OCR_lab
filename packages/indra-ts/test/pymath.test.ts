import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import {
  fmaF32Exact,
  meanF32,
  median,
  medianF32,
  npExpF32,
  npLogF32,
  pairwiseSumF32,
  pyRound,
  roundHalfEven,
} from '../src';

describe('Python/numpy numerics', () => {
  it("round() is banker's rounding", () => {
    expect([0.5, 1.5, 2.5, -0.5, -1.5, -2.5, 2.4999, 2.5001].map(pyRound)).toEqual([
      0, 2, 2, -0, -2, -2, 2, 3,
    ]);
    expect(roundHalfEven(1023.5)).toBe(1024);
    expect(roundHalfEven(1022.5)).toBe(1022);
  });
  it('median averages the two middle values', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });
});

describe('numpy float32 reductions', () => {
  // The same LCG in tools: values are exact float32 (k / 2^24 * 1000).
  function lcg(n: number, seed: number): Float32Array {
    let s = BigInt(seed);
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      s = (s * 1103515245n + 12345n) % 2n ** 31n;
      const v = Math.fround((Number(s >> 7n) / 2 ** 24) * (s % 3n ? 1 : -1));
      out[i] = Math.fround(v * 1000);
    }
    return out;
  }
  // [n, np.add.reduce(a), a.mean()] from numpy 2.5.3 for lcg(n, n).
  const want = [
    [1, -513.8700561523438, -513.8700561523438],
    [7, -3124.317138671875, -446.3310241699219],
    [8, 752.2642211914062, 94.03302764892578],
    [9, 1065.2734375, 118.36371612548828],
    [17, 318.81036376953125, 18.753551483154297],
    [127, 26229.8046875, 206.5338897705078],
    [128, 31396.5859375, 245.28582763671875],
    [129, 22967.87109375, 178.04551696777344],
    [257, 43688.2734375, 169.9932861328125],
    [1000, 184546.78125, 184.54678344726562],
    [1700, 271826.96875, 159.89822387695312],
    [9000, 1543763.625, 171.529296875],
  ] as const;
  it.each(want)('n=%i: pairwise sum and mean are bit-exact', (n, sum, mean) => {
    const a = lcg(n, n);
    expect(pairwiseSumF32(a)).toBe(sum);
    expect(meanF32(a)).toBe(mean);
  });
  it('row sums of a 2-D array (a.sum(1)), its mean and a float32 median', () => {
    const a = lcg(37 * 300, 5);
    const rows = [0, 1, 2, 3, 4].map((r) => pairwiseSumF32(a, r * 300, 300));
    expect(rows).toEqual([27242.515625, 61894.3984375, 59395.1484375, 49575.125, 33655.515625]);
    expect(meanF32(a)).toBe(170.39239501953125);
    const block: number[] = [];
    for (let r = 0; r < 37; r++) for (let c = 0; c < 10; c++) block.push(a[r * 300 + c]!);
    expect(medianF32(block)).toBe(260.7588806152344);
  });
});

describe('numpy float32 SIMD exp and log', () => {
  const sha = (a: Float32Array) => createHash('sha256').update(a).digest('hex');
  it('np.log over 1e6 positive float32 bit patterns (denormals included) is bit-exact', () => {
    const out = new Float32Array(1_000_000);
    const bits = new Uint32Array(1);
    const val = new Float32Array(bits.buffer);
    for (let k = 0; k < 1_000_000; k++) {
      bits[0] = 1 + k * 2129;
      out[k] = npLogF32(val[0]!);
    }
    expect(sha(out)).toBe('7d5fcd43eb84e0746b5c5c9a2f57e190869e8b21b761ecbc29882e1c437412ef');
  });
  it('np.exp over [-110, 90) in 2e-4 steps (underflow and overflow included) is bit-exact', () => {
    const out = new Float32Array(1_000_000);
    const step = Math.fround(0.0002);
    for (let i = 0; i < 1_000_000; i++)
      out[i] = npExpF32(Math.fround(-110 + Math.fround(i * step)));
    expect(sha(out)).toBe('0ae2b4d4a8c40f8cf50be91c8464d42da03bab852c5d11439d316a34eaf4eb5d');
  });
  it('fmaF32Exact rounds once', () => {
    // (1 + 2^-12)^2 = 1 + 2^-11 + 2^-24 is a float32 midpoint; the tiny addend
    // (lost in the float64 sum) decides the side.
    const a = 1 + 2 ** -12;
    expect(fmaF32Exact(a, a, 2 ** -60)).toBe(1 + 2 ** -11 + 2 ** -23);
    expect(fmaF32Exact(a, a, -(2 ** -60))).toBe(1 + 2 ** -11);
    expect(Math.fround(a * a + 2 ** -60)).toBe(1 + 2 ** -11); // the naive double rounding
  });
});
