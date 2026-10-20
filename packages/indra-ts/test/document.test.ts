// document.assign_runs against the golden `assign_runs` steps, from the
// text-layer runs and detector boxes recorded just before each call (a page can
// be tried from its layer more than once: read without its /Rotate, then turned);
// readable, latin_share, layer_agrees, _covered and right_to_left.

import { describe, expect, it } from 'vitest';
import { modelBytes } from '@ocr-lab/golden';
import {
  assignRuns,
  covered,
  latinShare,
  layerAgrees,
  readable,
  rightToLeft,
  Vocab,
  type TextLine,
} from '../src';
import { stepPages, type PageCase } from './helpers';
import type { RunJson } from './textlayer-replay';

const toLines = (runs: RunJson[]): TextLine[] =>
  runs.map((r) => ({
    bbox: r.bbox as TextLine['bbox'],
    text: r.text,
    chars: r.chars.map(([c, ...b]) => [c as string, b as [number, number, number, number]]),
    quarter: r.quarter ?? 0,
    seq: r.seq ?? null,
  }));

/** Each assign_runs step with the textlayer and detect steps before it. */
function calls(c: PageCase) {
  const out: {
    runs: RunJson[];
    boxes: number[][];
    want: { k: number; lost: number; tokens: [string, number, number][][] };
  }[] = [];
  let runs: RunJson[] | null = null;
  let boxes: number[][] | null = null;
  for (const s of c.page.steps ?? []) {
    if (s.step === 'textlayer') runs = (s as unknown as { runs: RunJson[] }).runs;
    else if (s.step === 'detect') boxes = (s as unknown as { boxes: number[][] }).boxes;
    else if (s.step === 'assign_runs')
      out.push({ runs: runs!, boxes: boxes!, want: s as unknown as (typeof out)[0]['want'] });
  }
  return out;
}

const cases = stepPages().filter((c) => calls(c).length);
const name = (c: PageCase) => `${c.fixture}/${c.config}/p${c.index}`;

describe('assignRuns', () => {
  it('has pages to test', () => expect(cases.length).toBeGreaterThan(10));
  it.each(cases.map((c) => [name(c), c] as const))('%s: tokens and lost chars', (_, c) => {
    for (const { runs, boxes, want } of calls(c)) {
      const got = assignRuns(toLines(runs), boxes, want.k);
      expect(got.lost).toBe(want.lost);
      expect(got.tokens).toEqual(want.tokens);
    }
  });
  it('numbers a run by its seq (its place among all the page runs, sideways ones included)', () => {
    const run = (text: string, x: number, seq: number): TextLine => ({
      bbox: [x, 0, x + 10, 10],
      text,
      chars: Array.from(text).map((c, i) => [c, [x + i, 0, x + i + 1, 10]]),
      quarter: 0,
      seq,
    });
    const { tokens } = assignRuns([run('ab', 0, 3), run('cd', 20, 7)], [[0, 0, 400, 100, 1]], 10);
    expect(tokens[0]!.map((t) => [t[0], t[2]])).toEqual([
      ['a', 3],
      ['b', 3],
      [' ', 7],
      ['c', 7],
      ['d', 7],
    ]);
  });
});

describe('document helpers', () => {
  const meta = JSON.parse(new TextDecoder().decode(modelBytes('meta.json'))) as Record<
    string,
    string
  >;
  const vocab = Vocab.fromJson(meta.vocab!);
  const group = (g: string) => ({ vocab: Vocab.fromJson(meta[`vocab_${g}`]!) });
  const line = (text: string): TextLine => ({ bbox: [0, 0, 1, 1], text, chars: [] });

  it('readable: 90% of the letters must be in a recognizer vocabulary (base or a group)', () => {
    const core = { vocab, groups: new Map() };
    expect(readable(core, [line('Hello world 123')])).toBe(true);
    expect(readable(core, [line('小型潮汐三角洲')])).toBe(false);
    expect(
      readable({ vocab, groups: new Map([['cjk', group('cjk')]]) }, [line('小型潮汐三角洲')]),
    ).toBe(true);
    expect(readable(core, [line('שלום עולם')])).toBe(false);
    expect(readable({ vocab, groups: new Map([['rtl', group('rtl')]]) }, [line('שלום עולם')])).toBe(
      true,
    );
    expect(readable(core, [line('12 34 --')])).toBe(true);
  });

  it('readable: a recognizer that reads Hangul as jamo knows a syllable by its jamo', () => {
    const cjk = group('cjk');
    expect(cjk.vocab.index.has('한')).toBe(false);
    expect(readable({ vocab, groups: new Map() }, [line('한국어 문장')])).toBe(false);
    expect(readable({ vocab, groups: new Map([['cjk', cjk]]) }, [line('한국어 문장')])).toBe(true);
  });

  it('latinShare and layerAgrees', () => {
    expect(latinShare('Hello, мир 42')).toBeCloseTo(5 / 8, 12);
    expect(latinShare('42 --')).toBe(0);
    expect(latinShare('Ünïcode')).toBeCloseTo(5 / 7, 12); // ASCII letters only
    expect(layerAgrees([])).toBe(true);
    expect(layerAgrees([false, false, false, true])).toBe(true); // 1 >= 0.25 * 4
    expect(layerAgrees([false, false, false, false, false, true])).toBe(false);
  });

  it('covered: more than half of a box inside one of the boxes', () => {
    const side = [[100, 100, 120, 300]];
    expect(covered([100, 150, 120, 250], side)).toBe(true);
    expect(covered([110, 150, 130, 250], side)).toBe(false); // exactly half
    expect(covered([109, 150, 127, 250], side)).toBe(true);
    expect(covered([0, 0, 50, 50], side)).toBe(false);
    expect(covered([5, 5, 5, 5], [[0, 0, 10, 10]])).toBe(false); // empty box: area 1e-6
  });

  it('rightToLeft counts strong bidi classes', () => {
    const t = (s: string) => Array.from(s).map((c) => [c, 0, 0] as [string, number, number]);
    expect(rightToLeft(t('שלום abc'))).toBe(true);
    expect(rightToLeft(t('مرحبا ab'))).toBe(true);
    expect(rightToLeft(t('ab 12 ש'))).toBe(false);
    expect(rightToLeft([['\\alpha', 0, 0]])).toBe(false);
  });
});
