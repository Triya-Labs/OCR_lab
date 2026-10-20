// rec_preproc + vocab + OrtOCR.recognize against the golden data (indra-ocr
// 1.1.2): light-on-dark decisions, the window-1 and tall (rec.onnx) crops from
// our own page images, then recognize() itself replayed on sessions that answer
// with the recorded model outputs: the script classifier's batches, routing
// (sure / unsure lines, base read first), every recognizer batch's input bits,
// the LM beam search on unsure lines, and the recognized lines (text,
// confidence, tokens). Every beam_search record is also replayed directly.

import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { GOLDEN, loadArray, modelBytes, readJson, sha256, type ArrayRef } from '@ocr-lab/golden';
import {
  beamSearch,
  cropLines,
  lineDarkness,
  NgramLM,
  OrtOCR,
  preview,
  rot90,
  Vocab,
  type GrayU8,
  type InTensor,
  type OcrMeta,
  type OcrSession,
  type OutTensor,
} from '../src';
import { renderPage, stepPages, steps, type PageCase, type RunStep } from './helpers';

const meta = JSON.parse(new TextDecoder().decode(modelBytes('meta.json'))) as OcrMeta;
const vocab = Vocab.fromJson(meta.vocab);
const configs = readJson<{ configs: Record<string, { models: string }> }>(
  join(GOLDEN, 'manifest.json'),
).configs;

const LM_FILES: Record<string, string> = {
  base: 'lm.npz',
  cjk: 'lm_cjk.npz',
  world: 'lm_world.npz',
};
const lms = new Map<string, NgramLM>();
const lm = (g: string) => {
  if (!lms.has(g)) lms.set(g, NgramLM.fromNpz(modelBytes(LM_FILES[g]!)));
  return lms.get(g)!;
};

interface CropStep {
  height: number;
  window: number;
  dark: boolean[] | null;
  boxes: number[][];
  crops: { width: number; height: number; sha256: string }[];
}
interface RecognizeStep {
  vertical: boolean;
  boxes: number[][];
  lines: { text: string; conf: number; tokens: [number | string, number][] }[];
}

const name = (c: PageCase) => `${c.fixture}/${c.config}/p${c.index}`;

describe('vocab', () => {
  it('reads every vocabulary from meta.json', () => {
    expect(vocab.chars.length).toBeGreaterThan(1000);
    expect(vocab.hasCommands).toBe(true);
    expect(vocab.index.get(' ')).toBe(1);
    for (const g of ['cjk', 'rtl', 'world']) {
      const v = Vocab.fromJson(meta[`vocab_${g}`]!);
      expect(v.hasCommands).toBe(false);
      expect(v.jamo).toBe(g === 'cjk');
    }
  });
  it('decode spaces a LaTeX command from a following letter', () => {
    const id = (t: string) => vocab.index.get(t)!;
    expect(vocab.decode([id('\\alpha'), id('x'), 0, id('\\alpha'), id('1')])).toBe(
      '\\alpha x\\alpha1',
    );
    expect(vocab.decode([0, 9999, id('a')])).toBe('a');
  });
});

/**
 * The page image recognize() read: the turned page (OCR), or the page render
 * (a text-layer page), turned by the quarter turn whose crops match.
 */
async function pageImage(
  c: PageCase,
  at: number,
  first: CropStep | undefined,
): Promise<GrayU8 | null> {
  const before = c.page.steps!.slice(0, at).reverse();
  const last = before.find((s) => s.step === 'turn' || s.step === 'render') as unknown as
    { step: string; sha256: string; k?: number; angle_in?: number; preview?: boolean } | undefined;
  const render = before.find((s) => s.step === 'render') as unknown as
    { scale: number; sha256: string } | undefined;
  if (!last || !render) return null;
  const gray = await renderPage(c.fixture, c.index, render.scale);
  if (sha256(gray.data) !== render.sha256) return null; // rendered with another /Rotate
  if (last.step === 'turn') {
    const pv = steps<{ side: number }>(c.page, 'preview')[0]!;
    const out = model.turn(
      gray,
      last.k!,
      last.angle_in!,
      last.preview ? preview(gray, pv.side) : null,
    );
    return sha256(out.gray.data) === last.sha256 ? out.gray : null;
  }
  if (!first) return gray;
  for (const q of [0, -1, 1, 2]) {
    const g = q ? rot90(gray, q) : gray;
    const c0 = cropLines(g, first.boxes.slice(0, 1), first.height, {
      window: first.window,
      dark: first.dark?.slice(0, 1),
    });
    if (sha256(c0[0]!.data) === first.crops[0]!.sha256) return g;
  }
  return null;
}

const model = new OrtOCR(
  { det: null as unknown as OcrSession, rec: { outputNames: [], run: async () => ({}) } },
  meta,
  { vocab },
);

/** Sessions answering with the page's recorded run:<model> steps, in order. */
function replay(c: PageCase, runs: (RunStep & { step: string })[]) {
  let k = 0;
  let stored = true;
  const sess = (model: string, outputNames: string[]): OcrSession => ({
    outputNames,
    async run(feeds: Record<string, InTensor>, fetches?: readonly string[]) {
      const r = runs[k++]!;
      expect(r.step).toBe(`run:${model}`);
      for (const [n, ref] of Object.entries(r.inputs))
        expect(sha256(feeds[n]!.data)).toBe(ref.sha256);
      if (fetches) expect([...fetches]).toEqual(Object.keys(r.outputs));
      const out: Record<string, OutTensor> = {};
      for (const [n, ref] of Object.entries(r.outputs) as [string, ArrayRef][]) {
        if (!ref.file) {
          stored = false;
          out[n] = { data: null, dims: ref.shape };
          continue;
        }
        const a = loadArray(c.dir, ref);
        out[n] = { data: a.data, dims: a.shape };
      }
      if (!stored) throw new Error('outputs recorded by hash only');
      return out;
    },
  });
  return { sess, done: () => k === runs.length, stored: () => stored };
}

const REC_OUT = ['ids', 'conf', 'lengths', 'blank', 'topv', 'topi'];
let replayed = 0;
let lmLines = 0;
let groupLines = 0;

describe('recognize', () => {
  // Math rewrites lines after recognition (math.test.ts); every other config.
  const cases = stepPages((_, config) => !config.includes('math')).filter(
    (c) => steps(c.page, 'recognize').length > 0,
  );
  it('has pages to test', () => expect(cases.length).toBeGreaterThan(30));
  it.each(cases.map((c) => [name(c), c] as const))(
    '%s',
    async (_, c) => {
      const all = c.page.steps!;
      const models = configs[c.config]!.models;
      const groupsOn = models !== 'core';
      for (let end = 0; end < all.length; end++) {
        if (all[end]!.step !== 'recognize') continue;
        const rec = all[end] as unknown as RecognizeStep;
        // the crops of this call: the crop_lines steps right before it
        let start = end;
        const stop = new Set(['recognize', 'detect', 'box_groups']);
        while (start > 0 && !stop.has(all[start - 1]!.step)) start--;
        const crops = all
          .slice(start, end)
          .filter((s) => s.step === 'crop_lines') as unknown as CropStep[];
        const gray = await pageImage(c, start, crops[0]);
        if (!gray) continue;
        const dark = all.slice(start, end).find((s) => s.step === 'line_darkness') as unknown as
          { dark: boolean[] } | undefined;
        const ld = lineDarkness(gray, rec.boxes);
        if (dark) expect(ld).toEqual(dark.dark);
        for (const cs of crops) {
          const got = cropLines(gray, cs.boxes, cs.height, { window: cs.window, dark: cs.dark });
          expect(got.map((x) => [x.width, x.height, sha256(x.data)])).toEqual(
            cs.crops.map((x) => [x.width, x.height, x.sha256]),
          );
        }
        // replay recognize() on the recorded model outputs
        const runs = all
          .slice(start, end)
          .filter((s) => /^run:(script|rec|rec_\w+)$/.test(s.step)) as unknown as (RunStep & {
          step: string;
        })[];
        const r = replay(c, runs);
        const groups = groupsOn
          ? Object.fromEntries(['cjk', 'rtl', 'world'].map((g) => [g, r.sess(`rec_${g}`, REC_OUT)]))
          : {};
        const ocr = new OrtOCR(
          {
            det: null as unknown as OcrSession,
            rec: r.sess('rec', REC_OUT),
            script: r.sess('script', ['p']),
            groups,
          },
          meta,
          { vocab },
          {
            scriptStats: false,
            lms: groupsOn
              ? { base: lm('base'), cjk: lm('cjk'), world: lm('world') }
              : { base: lm('base') },
          },
        );
        let out;
        try {
          out = await ocr.recognize(gray, rec.boxes, { vertical: rec.vertical });
        } catch (e) {
          if (!r.stored()) continue; // recorded by hash only
          throw e;
        }
        expect(r.done()).toBe(true);
        expect(out.map((l) => [l[0], l[1], l[2]])).toEqual(
          rec.lines.map((l) => [l.text, l.conf, l.tokens]),
        );
        replayed++;
        groupLines += rec.lines.filter((l) => typeof l.tokens[0]?.[0] === 'string').length;
        lmLines += all.slice(start, end).filter((s) => s.step === 'beam_search').length;
      }
    },
    120_000,
  );
  it('replayed recognize calls with group recognizers and LM lines', () => {
    expect(replayed).toBeGreaterThan(20);
    expect(groupLines).toBeGreaterThan(20);
    expect(lmLines).toBeGreaterThan(5);
  });
});

describe('beam_search records', () => {
  interface BeamStep {
    lm: string;
    alpha: number;
    beta: number;
    beam: number;
    blank_skip: number;
    cand_floor: number;
    blank: ArrayRef;
    topv: ArrayRef;
    topi: ArrayRef;
    ids: number[];
    steps: number[];
  }
  const cases = stepPages().flatMap((c) =>
    steps<BeamStep>(c.page, 'beam_search').map((b, k) => [`${name(c)} #${k}`, c, b] as const),
  );
  // (no golden page runs the cjk LM; lm.test.ts replays it on make-vectors.py lines)
  it('has records for the base and world LMs', () => {
    for (const g of ['base', 'world']) expect(cases.some(([, , b]) => b.lm === g)).toBe(true);
  });
  it.each(cases)('%s', (_, c, b) => {
    // (a record may share its file with the run output it was sliced from: the ref's shape counts)
    const topv = loadArray(c.dir, b.topv);
    const [T, K] = b.topv.shape as [number, number];
    const got = beamSearch(
      {
        blank: loadArray(c.dir, b.blank).data as Float32Array,
        topv: topv.data as Float32Array,
        topi: loadArray(c.dir, b.topi).data as BigInt64Array,
        k: K,
        T,
      },
      lm(b.lm),
      {
        alpha: b.alpha,
        beta: b.beta,
        beam: b.beam,
        blankSkip: b.blank_skip,
        candFloor: b.cand_floor,
      },
    );
    expect(got).toEqual([b.ids, b.steps]);
  });
});
