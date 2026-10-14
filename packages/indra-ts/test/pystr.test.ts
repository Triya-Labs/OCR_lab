// Python str semantics over the whole recognizer vocabulary, and round(x, n).

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  cps,
  isAlphaChar,
  isDigitChar,
  isLowerChar,
  isSpaceChar,
  isUpperChar,
  pyRoundTo,
  pySplitJoin,
  pyStrip,
} from '../src';

const d = JSON.parse(readFileSync(new URL('./data/pystr.json', import.meta.url), 'utf8')) as {
  chars: string;
  flags: string;
  round: { vals: number[]; r1: number[]; r2: number[]; r4: number[] };
  strip: [string, string, string][];
};

describe('Python str semantics', () => {
  it('isalpha / isupper / islower / isdigit / isspace agree on every vocabulary character', () => {
    const chars = cps(d.chars);
    expect(chars.length).toBeGreaterThan(10000);
    const flags = chars.map((c) =>
      String(
        Number(isAlphaChar(c)) |
          (Number(isUpperChar(c)) << 1) |
          (Number(isLowerChar(c)) << 2) |
          (Number(isDigitChar(c)) << 3) |
          (Number(isSpaceChar(c)) << 4),
      ).padStart(2, '0'),
    );
    const want = d.flags.match(/../g)!;
    const bad = chars.filter((_, i) => flags[i] !== want[i]);
    expect(bad).toEqual([]);
  });
  it('strip() and " ".join(split()) use Python whitespace', () => {
    for (const [s, strip, join] of d.strip) {
      expect(pyStrip(s)).toBe(strip);
      expect(pySplitJoin(s)).toBe(join);
    }
  });
  it('round(x, n) rounds the exact binary value half to even', () => {
    expect(d.round.vals.map((v) => pyRoundTo(v, 1))).toEqual(d.round.r1);
    expect(d.round.vals.map((v) => pyRoundTo(v, 2))).toEqual(d.round.r2);
    expect(d.round.vals.map((v) => pyRoundTo(v, 4))).toEqual(d.round.r4);
  });
});
