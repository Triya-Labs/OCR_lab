// Python's float64 math.exp / math.log (glibc 2.39, FMA variants) reproduced
// bit for bit by pymath.pyExp / pyLog, and the group vocabularies' decode
// (Hangul jamo composed with NFC), against make-vectors.py.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { REPO } from '@ocr-lab/golden';
import { fma64, pyExp, pyLog, Vocab } from '../src';
import { vectors } from './vectors';

const v = vectors<{ exp: [number, number][]; log: [number, number][]; log1p: [number, number][] }>(
  'v11-libm.json.gz',
);

describe('pyExp / pyLog', () => {
  it('math.exp bit for bit', () => {
    const bad = v.exp.filter(([x, y]) => !Object.is(pyExp(x), y));
    expect(bad).toEqual([]);
  });
  it('math.log bit for bit', () => {
    const bad = v.log.filter(([x, y]) => !Object.is(pyLog(x), y));
    expect(bad).toEqual([]);
  });
  it('Math.exp / Math.log would not be (V8 is not glibc)', () => {
    expect(v.exp.filter(([x, y]) => Math.exp(x) !== y).length).toBeGreaterThan(100);
    expect(v.log.filter(([x, y]) => Math.log(x) !== y).length).toBeGreaterThan(100);
  });
  it('math.log1p(n) / 5 of a line length (line_features) agrees with Math.log1p', () => {
    for (const [n, y] of v.log1p) expect(Math.fround(Math.log1p(n) / 5)).toBe(Math.fround(y));
  });
  it('fma64 rounds once', () => {
    // 1 + 2^-52 squared: the exact product 1 + 2^-51 + 2^-104 needs the fused rounding
    const a = 1 + 2 ** -52;
    expect(fma64(a, a, -(1 + 2 ** -51))).toBe(2 ** -104);
    expect(fma64(0.1, 10, -1)).toBe(5.551115123125783e-17);
  });
});

describe('group vocabularies', () => {
  const meta = JSON.parse(readFileSync(join(REPO, '.cache/models/meta.json'), 'utf8')) as Record<
    string,
    string
  >;
  const d =
    vectors<Record<string, { jamo: boolean; n: number; cases: [number[], string][] }>>(
      'v11-vocab.json.gz',
    );
  it.each(Object.keys(d))('%s: decode (NFC for jamo) like Python', (g) => {
    const vocab = Vocab.fromJson(meta[`vocab_${g}`]!);
    expect(vocab.chars.length).toBe(d[g]!.n);
    expect(vocab.jamo).toBe(d[g]!.jamo);
    for (const [ids, text] of d[g]!.cases) expect(vocab.decode(ids)).toBe(text);
  });
});
