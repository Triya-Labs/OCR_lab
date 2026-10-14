// math.ts (MathReader, detokenize) against the pinned Python package: the
// classifier's flags, every reading's text and mean token probability, and the
// number of decoder steps (early stop included), recorded on the math fixture
// in both paths (auto-math: text-layer lines; ocr-math: OCR lines).

import { describe, expect, it } from 'vitest';
import { goldenPages } from '@ocr-lab/golden';
import { detokenize, MathReader, meanF64, pairwiseSumF64 } from '../src';
import { CONFIGS, loadOcr, runFixture } from '../parity/harness';

describe('detokenize', () => {
  it('joins text tokens, and math tokens with spaces between "$"', () => {
    expect(
      detokenize(['w', 'e', ' ', 'h', 'a', 'v', 'e', ' ', '$', 'x', '_', '{', 'i', '}', '$']),
    ).toBe('we have $x _ { i }$');
    // An unclosed formula is closed; an empty one disappears.
    expect(detokenize(['a', ' ', '$', '\\alpha'])).toBe('a $\\alpha$');
    expect(detokenize(['a', ' ', '$'])).toBe('a');
    expect(detokenize([' ', ' ', 'b', ' ', ' '])).toBe('b');
  });
});

describe('float64 pairwise mean', () => {
  // numpy 2.5.3: np.mean / np.add.reduce of the first n values.
  const xs = Array.from({ length: 300 }, (_, i) => ((i * 7919) % 1000) / 997.0 + 1e-9 * i);
  it.each([
    [5, 0.6399197612778336, 3.199598806389168],
    [8, 0.5932798430185557, 4.746238744148446],
    [37, 0.48941420651148043, 18.108325640924775],
    [128, 0.4986209260877633, 63.823478539233705],
    [129, 0.4996696152895275, 64.45738037234905],
    [300, 0.5020061675541624, 150.60185026624873],
  ])('n=%i equals numpy bit for bit', (n, mean, sum) => {
    expect(meanF64(xs.slice(0, n))).toBe(mean);
    expect(pairwiseSumF64(xs.slice(0, n))).toBe(sum);
  });
});

describe.each(['auto-math', 'ocr-math'])('%s: MathReader stage by stage', (config) => {
  it('flags, readings and decoder steps equal the golden records', async () => {
    const ocr = await loadOcr('math', CONFIGS[config]!.furniture);
    const reader = ocr.math as MathReader;
    const flags: boolean[][] = [];
    const reads: [string, number][][] = [];
    let steps = 0;
    const f = reader.flags.bind(reader);
    const r = reader.read.bind(reader);
    reader.flags = async (...a) => {
      const out = await f(...a);
      flags.push(out);
      return out;
    };
    reader.read = async (...a) => {
      const out = await r(...a);
      reads.push(out);
      steps += reader.steps;
      return out;
    };
    await runFixture('math', config, ocr);
    const g = goldenPages('math', config)[0]!;
    const step = (name: string) => g.steps!.filter((s) => s.step === name);
    expect(flags).toEqual(step('math_flags').map((s) => s.flags));
    const want = step('math_read').map((s) => s.lines as { text: string; conf: number }[]);
    expect(reads.map((rs) => rs.map(([t]) => t))).toEqual(want.map((ls) => ls.map((l) => l.text)));
    // onnxruntime-web vs native: logits may differ in the last bits.
    reads.flat().forEach(([, c], k) => expect(c).toBeCloseTo(want.flat()[k]!.conf, 5));
    expect(steps).toBe(g.session_runs!.math_dec_step);
  }, 120_000);
});
