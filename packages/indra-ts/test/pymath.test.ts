import { describe, expect, it } from 'vitest';
import { median, pyRound, roundHalfEven } from '../src';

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
