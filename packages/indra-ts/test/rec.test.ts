// rec_preproc + vocab + the CTC decoding of OrtOCR.recognize against the golden
// data: crops from our own page render, the recognizer batches (run:script,
// run:rec, run:rec_cjk inputs) and, from the recorded recognizer outputs, the
// recognized lines (text, confidence, tokens).

import { describe, expect, it } from 'vitest';
import { loadArray, modelBytes, sha256, type ArrayRef } from '@ocr-lab/golden';
import { cropLines, ctcLine, padBatch, Vocab, widthBatches, type GrayF32 } from '../src';
import { ocrRender, renderPage, stepPages, steps, type PageCase, type RunStep } from './helpers';

const meta = JSON.parse(new TextDecoder().decode(modelBytes('meta.json'))) as {
  vocab: string;
  vocab_cjk: string;
  rec_height: number;
};
const vocab = Vocab.fromJson(meta.vocab);
const vocabCjk = Vocab.fromJson(meta.vocab_cjk);

interface CropStep {
  height: number;
  boxes: number[][];
  crops: { width: number; sha256: string }[];
}
interface RecognizeStep {
  boxes: number[][];
  lines: { text: string; conf: number; tokens: [number | string, number][] }[];
}

// Math (S9) also crops lines; every other page whose recognizer input is its render.
const cases = stepPages((_, config) => !config.includes('math')).filter((c) => {
  const up = steps<{ sha256: string }>(c.page, 'upright')[0];
  return steps(c.page, 'crop_lines').length > 0 && (!up || up.sha256 === ocrRender(c.page).sha256);
});

const name = (c: PageCase) => `${c.fixture}/${c.config}/p${c.index}`;

describe('vocab', () => {
  it('reads both vocabularies from meta.json', () => {
    expect(vocab.chars.length).toBe(1677);
    expect(vocab.hasCommands).toBe(true);
    expect(vocabCjk.hasCommands).toBe(false);
    expect(vocab.index.get(' ')).toBe(1);
  });
  it('decode spaces a LaTeX command from a following letter', () => {
    const id = (t: string) => vocab.index.get(t)!;
    expect(vocab.decode([id('\\alpha'), id('x'), 0, id('\\alpha'), id('1')])).toBe(
      '\\alpha x\\alpha1',
    );
    expect(vocab.decode([0, 9999, id('a')])).toBe('a');
  });
});

let compared = 0;
let cjkCompared = 0;

describe('recognize', () => {
  it('has pages to test', () => expect(cases.length).toBeGreaterThan(10));
  it.each(cases.map((c) => [name(c), c] as const))('%s', async (_, c) => {
    const gray = await renderPage(c.fixture, c.index, ocrRender(c.page).scale);
    const all = c.page.steps!;
    const at = all.findIndex((s) => s.step === 'crop_lines');
    const cl = all[at] as unknown as CropStep;
    const crops = cropLines(gray, cl.boxes, cl.height);
    expect(crops.map((x) => x.width)).toEqual(cl.crops.map((x) => x.width));
    expect(crops.map((x) => sha256(x.data))).toEqual(cl.crops.map((x) => x.sha256));

    // The recognizer calls that follow, in order.
    const end = all.findIndex((s, i) => i > at && s.step === 'recognize');
    const runs = all
      .slice(at, end)
      .filter((s) => /^run:(script|rec|rec_cjk)$/.test(s.step)) as unknown as (RunStep & {
      step: string;
    })[];
    const rec = all[end] as unknown as RecognizeStep;
    const hanzi = steps<{ flags: boolean[] }>(c.page, 'hanzi_lines')[0]?.flags;

    const expected: { model: string; idx: number[] }[] = [];
    const ids = crops.map((_, i) => i);
    if (hanzi) {
      for (const b of widthBatches(crops.map((x) => x.width)))
        expected.push({ model: 'script', idx: b });
    }
    const groups: [string, number[]][] = hanzi
      ? [
          ['rec', ids.filter((j) => !hanzi[j])],
          ['rec_cjk', ids.filter((j) => hanzi[j])],
        ]
      : [['rec', ids]];
    for (const [model, sel] of groups) {
      for (const part of widthBatches(sel.map((j) => crops[j]!.width)))
        expected.push({ model, idx: part.map((i) => sel[i]!) });
    }
    expect(runs.map((r) => r.step.slice(4))).toEqual(expected.map((e) => e.model));

    const out: (unknown[] | undefined)[] = new Array(crops.length);
    runs.forEach((run, k) => {
      const { idx, model } = expected[k]!;
      const batch = padBatch(idx.map((j) => crops[j]!) as GrayF32[]);
      expect(batch.dims).toEqual(run.inputs.x!.shape);
      expect(sha256(batch.data)).toBe(run.inputs.x!.sha256);
      expect(sha256(BigInt64Array.from(batch.widths.map(BigInt)))).toBe(run.inputs.widths!.sha256);
      if (model === 'script') return;
      const refs = Object.values(run.outputs) as ArrayRef[];
      if (!refs.every((r) => r.file)) return;
      const [best, pmax, lengths] = refs.map((r) => loadArray(c.dir, r));
      const T = best!.shape[1]!;
      const stride = batch.dims[3] / Math.max(T, 1);
      const seq = Array.from(best!.data as BigInt64Array, Number);
      const len = Array.from(lengths!.data as BigInt64Array, Number);
      const pm = pmax!.data as Float32Array;
      idx.forEach((j, b) => {
        const line = ctcLine(
          seq.slice(b * T, (b + 1) * T),
          pm.subarray(b * T, (b + 1) * T),
          len[b]!,
          cl.boxes[j]!,
          crops[j]!.width,
          stride,
          model === 'rec' ? vocab : vocabCjk,
          model === 'rec_cjk',
        );
        out[j] = line;
      });
    });
    rec.lines.forEach((want, j) => {
      if (!out[j]) return; // recognizer outputs recorded by hash only
      expect(out[j]).toEqual([want.text, want.conf, want.tokens]);
      compared++;
      if (typeof want.tokens[0]?.[0] === 'string') cjkCompared++;
    });
  });
  it('compared recognized lines from recorded outputs, CJK ones included', () => {
    expect(compared).toBeGreaterThan(600);
    expect(cjkCompared).toBeGreaterThan(10);
  });
});
