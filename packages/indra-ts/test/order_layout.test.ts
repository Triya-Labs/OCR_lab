// order_post + layout_post + OrtOCR.assemble against the golden data (indra-ocr
// 1.1.2). These are pure functions, so they must be exact: every reading_order
// step's features and order from its recorded boxes, texts and order-model
// outputs, every gutter_cuts / tidy_lines / xycut_blocks record, then whole OCR
// pages (line splits, tidying, right-to-left mirroring, vertical pages, reading
// order, lines, blocks, markdown, rotation, skew) from the recorded detector
// boxes and recognized lines. (Text-layer pages end to end: e2e.test.ts.)

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadArray, modelBytes, sha256, type ArrayRef } from '@ocr-lab/golden';
import {
  Assembler,
  headsPlausible,
  tableHtml,
  tableHtmlHeads,
  decodeBlocksOrder,
  lineFeatures,
  orderXycut,
  pyRoundTo,
  tidyLines,
  unrotateBox,
  Vocab,
  xycutBlocks,
  type AnyRecLine,
  type AnyToken,
  type Block,
  type Box,
  type OrderResult,
} from '../src';
import { stepPages, steps, type PageCase, type RunStep } from './helpers';

const meta = JSON.parse(new TextDecoder().decode(modelBytes('meta.json'))) as { vocab: string };
const vocab = Vocab.fromJson(meta.vocab);

interface OrderStep {
  boxes: number[][];
  texts: string[];
  wh: [number, number];
  order: number[];
  a?: ArrayRef;
  cls?: ArrayRef;
  same?: ArrayRef;
  tab?: ArrayRef;
}
interface FinalPage {
  source: string;
  rotation: number;
  skew: number;
  vertical: boolean;
  note: string;
  lines: { box: number[]; text: string; conf: number }[];
  markdown: string | null;
  blocks: { label: string; bbox: number[]; text: string }[];
}

const pages = stepPages();
const name = (c: PageCase) => `${c.fixture}/${c.config}/p${c.index}`;
const f32arr = (c: PageCase, r: ArrayRef) => loadArray(c.dir, r).data as Float32Array;

/** The recorded order-model result of a reading_order step. */
function recorded(c: PageCase, ro: OrderStep): OrderResult {
  if (!ro.a) return { order: ro.order, layout: null, logits: null };
  return {
    order: ro.order,
    layout: { cls: f32arr(c, ro.cls!), same: f32arr(c, ro.same!), tab: null },
    logits: f32arr(c, ro.a),
  };
}

describe('reading order', () => {
  const cases = pages.filter((c) => steps(c.page, 'reading_order').length);
  it('has pages to test', () => expect(cases.length).toBeGreaterThan(30));
  it.each(cases.map((c) => [name(c), c] as const))('%s: features and order', (_, c) => {
    const all = c.page.steps!;
    all.forEach((s, k) => {
      if (s.step !== 'reading_order') return;
      const ro = s as unknown as OrderStep;
      const n = ro.boxes.length;
      if (n < 2) {
        expect(n ? orderXycut(ro.boxes) : []).toEqual(ro.order);
        return;
      }
      const run = all
        .slice(0, k)
        .reverse()
        .find((x) => x.step === 'run:order') as unknown as RunStep;
      const feats = lineFeatures(ro.boxes, ro.wh, ro.texts);
      const ref = run.inputs.feats!;
      expect([1, n, 16]).toEqual(ref.shape);
      if (ref.file) expect(feats).toEqual(loadArray(c.dir, ref).data);
      expect(sha256(feats)).toBe(ref.sha256);
      const r = recorded(c, ro);
      expect(decodeBlocksOrder(r.logits!, r.layout!.same, ro.boxes, r.layout!.cls)).toEqual(
        ro.order,
      );
    });
  });
});

interface LinesRec {
  boxes: number[][];
  texts: string[];
  conf: number[];
  tokens: AnyToken[][];
}
const linesOf = (r: LinesRec): AnyRecLine[] => r.texts.map((t, i) => [t, r.conf[i]!, r.tokens[i]!]);

describe('gutter_cuts, tidy_lines, xycut_blocks records', () => {
  const asm = new Assembler(vocab);
  const cases = pages.filter((c) => steps(c.page, 'tidy_lines').length);
  it('has pages to test', () => expect(cases.length).toBeGreaterThan(30));
  it.each(cases.map((c) => [name(c), c] as const))('%s', (_, c) => {
    for (const t of steps<{
      rtl: boolean;
      space: number | null;
      input: LinesRec;
      output: LinesRec;
    }>(c.page, 'tidy_lines')) {
      const [b, r] = tidyLines(
        t.input.boxes.map((x) => x.slice()),
        linesOf(t.input),
        t.rtl,
        t.space,
      );
      expect(b).toEqual(t.output.boxes);
      expect(r).toEqual(linesOf(t.output));
    }
    for (const x of steps<{ boxes: number[][]; min_gap: number; blocks: number[][] }>(
      c.page,
      'xycut_blocks',
    ))
      expect(xycutBlocks(x.boxes, x.min_gap)).toEqual(x.blocks);
    // gutter cuts of the recognized lines (OCR pages: one recognize, one gutter_cuts)
    const det = steps<{ boxes: number[][] }>(c.page, 'detect');
    const rec = steps<{ lines: { text: string; conf: number; tokens: AnyToken[] }[] }>(
      c.page,
      'recognize',
    );
    const cuts = steps<{ cuts: number[][] }>(c.page, 'gutter_cuts');
    if (steps(c.page, 'turn').length && cuts.length === 1 && rec.length === 1)
      expect(
        asm.gutterCuts(
          det[det.length - 1]!.boxes,
          rec[0]!.lines.map((l) => [l.text, l.conf, l.tokens] as AnyRecLine),
        ),
      ).toEqual(cuts[0]!.cuts);
  });
});

describe('assemble: OCR pages', () => {
  const cases = pages.filter(
    (c) => steps(c.page, 'turn').length && steps(c.page, 'recognize').length === 1 && c.page.final,
  );
  it('has pages to test', () => expect(cases.length).toBeGreaterThan(30));
  it.each(cases.map((c) => [name(c), c] as const))('%s: final page', (_, c) =>
    checkFinal(c, c.page.final as unknown as FinalPage, c.config.includes('furniture')),
  );
  // (auto-furniture pages are text-layer pages: e2e.test.ts)
});

async function checkFinal(c: PageCase, final: FinalPage, furniture: boolean): Promise<void> {
  const dets = steps<{ shape: [number, number]; boxes: number[][] }>(c.page, 'detect');
  const det = dets[dets.length - 1]!;
  const recog = steps<{ lines: { text: string; conf: number; tokens: AnyToken[] }[] }>(
    c.page,
    'recognize',
  )[0]!;
  const ros = steps<OrderStep>(c.page, 'reading_order');
  const asmStep = steps<{
    vertical: boolean;
    page_rtl: boolean;
    pictures: number[][] | null;
    note: string;
  }>(c.page, 'assemble')[0]!;
  const turn = steps<{ k: number; skew: number }>(c.page, 'turn')[0]!;
  const asm = new Assembler(vocab, furniture);
  const rec: AnyRecLine[] = recog.lines.map((l) => [l.text, l.conf, l.tokens]);
  const wh: [number, number] = [det.shape[1], det.shape[0]];
  let k = 0;
  const page = await asm.assemble(
    wh,
    det.boxes,
    rec,
    {},
    async (b, texts, w) => {
      const ro = ros[k++]!;
      expect(b.map((x) => Array.from(x as ArrayLike<number>))).toEqual(ro.boxes);
      expect(texts).toEqual(ro.texts);
      expect(w).toEqual(ro.wh);
      return recorded(c, ro);
    },
    { vertical: asmStep.vertical, pictures: asmStep.pictures },
  );
  expect(k).toBe(ros.length);
  expect(asm.pageRtl).toBe(asmStep.page_rtl);
  expect(page.note).toBe(asmStep.note);
  const vertical = asmStep.vertical;
  const skew = turn.skew;
  if (skew) {
    for (const l of page.lines) l.box = unrotateBox(l.box, skew, wh);
    for (const b of page.blocks) b.bbox = unrotateBox(b.bbox, skew, wh) as Block['bbox'];
  }
  if (vertical) {
    const W = wh[1];
    const back = (b: number[]) => [W - b[3]!, b[0]!, W - b[1]!, b[2]!];
    for (const l of page.lines) l.box = back(l.box);
    for (const b of page.blocks) b.bbox = back(b.bbox) as Block['bbox'];
  }
  expect(page.lines).toEqual(final.lines);
  expect(page.blocks).toEqual(final.blocks);
  expect(page.markdown).toEqual(final.markdown);
  // blockLines (the engine contract's lineIdx): each block is its lines, in reading order
  expect((page.blockLines ?? []).length).toBe(page.blocks.length);
  page.blocks.forEach((b, i) =>
    expect(page.blockLines![i]!.map((j) => page.lines[j]!.text).join('\n')).toBe(b.text),
  );
  expect(final.note.endsWith(page.note) || final.note.includes(`; ${page.note}`)).toBe(true);
  expect(final.rotation).toBe(vertical ? 0 : 90 * turn.k);
  expect(final.vertical).toBe(vertical);
  expect(final.skew).toBe(pyRoundTo(skew, 2));
}

describe('table heads (behind the tableHeads flag; indra-ocr never enables it)', () => {
  // Generated with the pinned indra_ocr.layout_post on a synthetic 3x3 table.
  const d = JSON.parse(
    readFileSync(new URL('./data/table-heads.json', import.meta.url), 'utf8'),
  ) as Record<string, unknown> & {
    boxes: number[][];
    texts: string[];
    tab: number[];
    bad_tab: number[];
  };
  const n = d.boxes.length;
  const split = (v: number[]) =>
    [0, 1, 2].map((k) => Float32Array.from(v.slice(k * n * n, (k + 1) * n * n)));
  it('headsPlausible, tableHtmlHeads and tableHtml match Python', () => {
    expect(headsPlausible(d.boxes, split(d.tab))).toBe(d.plausible);
    expect(headsPlausible(d.boxes, split(d.bad_tab))).toBe(d.bad_plausible);
    expect(tableHtmlHeads(d.boxes, d.texts, split(d.tab))).toBe(d.heads);
    expect(tableHtml(d.boxes, d.texts)).toBe(d.geom);
  });
});
