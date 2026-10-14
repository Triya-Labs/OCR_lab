// document.assign_runs against the golden `assign_runs` steps, from the recorded
// text-layer runs and detector boxes; readable and right_to_left.

import { describe, expect, it } from 'vitest';
import { modelBytes } from '@ocr-lab/golden';
import { assignRuns, readable, rightToLeft, Vocab, type TextLine } from '../src';
import { stepPages, steps, type PageCase } from './helpers';

interface TextLayerStep {
  runs: { bbox: number[]; text: string; chars: [string, number, number, number, number][] }[];
}
const toLines = (s: TextLayerStep): TextLine[] =>
  s.runs.map((r) => ({
    bbox: r.bbox as TextLine['bbox'],
    text: r.text,
    chars: r.chars.map(([c, ...b]) => [c, b as [number, number, number, number]]),
  }));

const cases = stepPages().filter((c) => steps(c.page, 'assign_runs').length);
const name = (c: PageCase) => `${c.fixture}/${c.config}/p${c.index}`;

describe('assignRuns', () => {
  it('has pages to test', () => expect(cases.length).toBeGreaterThan(10));
  it.each(cases.map((c) => [name(c), c] as const))('%s: tokens and lost chars', (_, c) => {
    const tl = steps<TextLayerStep>(c.page, 'textlayer')[0]!;
    const det = steps<{ boxes: number[][] }>(c.page, 'detect')[0]!;
    const want = steps<{ k: number; lost: number; tokens: [string, number, number][][] }>(
      c.page,
      'assign_runs',
    )[0]!;
    const got = assignRuns(toLines(tl), det.boxes, want.k);
    expect(got.lost).toBe(want.lost);
    expect(got.tokens).toEqual(want.tokens);
  });
});

describe('document helpers', () => {
  const meta = JSON.parse(new TextDecoder().decode(modelBytes('meta.json'))) as {
    vocab: string;
    vocab_cjk: string;
  };
  const vocab = Vocab.fromJson(meta.vocab);
  const line = (text: string): TextLine => ({ bbox: [0, 0, 1, 1], text, chars: [] });
  it('readable: 90% of the letters must be in a recognizer vocabulary', () => {
    expect(readable({ vocab, vocabCjk: null }, [line('Hello world 123')])).toBe(true);
    expect(readable({ vocab, vocabCjk: null }, [line('小型潮汐三角洲')])).toBe(false);
    expect(
      readable({ vocab, vocabCjk: Vocab.fromJson(meta.vocab_cjk) }, [line('小型潮汐三角洲')]),
    ).toBe(true);
    expect(readable({ vocab, vocabCjk: null }, [line('12 34 --')])).toBe(true);
  });
  it('rightToLeft counts strong bidi classes', () => {
    const t = (s: string) => Array.from(s).map((c) => [c, 0, 0] as [string, number, number]);
    expect(rightToLeft(t('שלום abc'))).toBe(true);
    expect(rightToLeft(t('مرحبا ab'))).toBe(true);
    expect(rightToLeft(t('ab 12 ש'))).toBe(false);
    expect(rightToLeft([['\\alpha', 0, 0]])).toBe(false);
  });
});
