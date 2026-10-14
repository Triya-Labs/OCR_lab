import { describe, expect, it } from 'vitest';
import { parsePageRange } from '../src/page-range';

describe('parsePageRange', () => {
  it('reads pages and ranges, 1-based, ascending and deduplicated', () => {
    expect(parsePageRange('', 3)).toEqual({ pages: [0, 1, 2] });
    expect(parsePageRange('all', 2)).toEqual({ pages: [0, 1] });
    expect(parsePageRange('5, 1-3, 2', 9)).toEqual({ pages: [0, 1, 2, 4] });
    expect(parsePageRange('8-', 9)).toEqual({ pages: [7, 8] });
    expect(parsePageRange('-2', 9)).toEqual({ pages: [0, 1] });
    expect(parsePageRange('3-20', 4)).toEqual({ pages: [2, 3] });
  });

  it('rejects what is not a range', () => {
    for (const s of ['0', '3-1', 'a', '1,,2', '-', '12']) {
      expect(parsePageRange(s, 10)).toHaveProperty('error');
    }
  });
});
