// rtl.ts and order_post.displayLen against indra-ocr 1.1.2 (make-vectors.py).

import { describe, expect, it } from 'vitest';
import { clusters, displayLen, flip, hasRtl, isRtl, isWideChar, rtlBase } from '../src';
import { vectors } from './vectors';

interface Case {
  s: string;
  flip: string;
  flip_nomirror: string;
  flip_rtl: string;
  flip_ltr: string;
  rtl_base: boolean;
  has_rtl: boolean;
  clusters: string[];
  display_len: number;
}
const v = vectors<{ cases: Case[]; is_rtl: string; wide: string; chars: string }>(
  'v11-rtl.json.gz',
);

describe('rtl', () => {
  it('has many mixed strings', () => expect(v.cases.length).toBeGreaterThan(3000));
  it('flip, rtlBase, hasRtl and clusters match Python on every string', () => {
    const bad: string[] = [];
    for (const c of v.cases) {
      const got = {
        flip: flip(c.s),
        flip_nomirror: flip(c.s, false),
        flip_rtl: flip(c.s, true, true),
        flip_ltr: flip(c.s, true, false),
        rtl_base: rtlBase(c.s),
        has_rtl: hasRtl(c.s),
        clusters: clusters(c.s),
        display_len: displayLen(c.s),
      };
      const want = { ...c } as Partial<Case>;
      delete want.s;
      if (JSON.stringify(got) !== JSON.stringify(want)) bad.push(JSON.stringify(c.s));
    }
    expect(bad).toEqual([]);
  });
  it('flip turns visual order back into logical order', () => {
    const s = 'سعر 25% (فقط) abc';
    expect(flip(flip(s))).toBe(s);
  });
  it('isRtl and East Asian width agree with unicodedata on sampled code points', () => {
    const chars = Array.from(v.chars);
    expect(chars.map((c) => (isRtl(c) ? '1' : '0')).join('')).toBe(v.is_rtl);
    expect(chars.map((c) => (isWideChar(c) ? '1' : '0')).join('')).toBe(v.wide);
  });
});
