import { describe, expect, it } from 'vitest';
import { cer, editDistance, normalize, wer, wordDiff, wordF1, words } from '../src';

describe('text metrics', () => {
  it('normalizes whitespace and Unicode before comparing', () => {
    expect(normalize('  a\n\tb  c ')).toBe('a b c');
    expect(normalize('é')).toBe('é');
    expect(words('The delta, 2.4 m — Дельта!')).toEqual(['the', 'delta', '2', '4', 'm', 'дельта']);
  });

  it('computes edit distances, CER and WER', () => {
    expect(editDistance('kitten', 'sitting')).toBe(3);
    expect(editDistance([], ['a'])).toBe(1);
    expect(cer('abcd', 'abxd')).toBe(0.25);
    expect(cer('a b\nc', 'a b c')).toBe(0); // layout does not count
    expect(cer('', '')).toBe(0);
    expect(cer('', 'x')).toBe(1);
    expect(wer('the delta changes shape', 'the delta change shape')).toBe(0.25);
    // Code points, not UTF-16 units: one astral character is one character.
    expect(cer('a😀b', 'ab')).toBeCloseTo(1 / 3, 12);
  });

  it('scores word overlap without order', () => {
    expect(wordF1('a b c d', 'd c b a')).toBe(1);
    expect(wordF1('a b c d', 'a b')).toBeCloseTo(2 / 3, 12);
    expect(wordF1('', '')).toBe(1);
    expect(wordF1('a', '')).toBe(0);
  });

  it('diffs two texts word by word', () => {
    expect(wordDiff('the small delta changes', 'the delta changes fast')).toEqual([
      { op: 'same', text: 'the' },
      { op: 'del', text: 'small' },
      { op: 'same', text: 'delta changes' },
      { op: 'ins', text: 'fast' },
    ]);
    expect(wordDiff('a b', 'c d', 2)).toEqual([
      { op: 'del', text: 'a b' },
      { op: 'ins', text: 'c d' },
    ]);
  });
});
