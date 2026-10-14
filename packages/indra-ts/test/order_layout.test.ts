// order_post + layout_post + OrtOCR.assemble against the golden data. These are
// pure functions, so they must be exact: every reading_order step's features and
// order from its recorded boxes, texts and order-model outputs, then whole pages
// (line splits, gutter cuts, reading order, lines, blocks, markdown) from the
// recorded detector boxes and recognized lines or text-layer tokens.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { goldenPages, loadArray, modelBytes, sha256, type ArrayRef } from '@ocr-lab/golden';
import {
  Assembler,
  headsPlausible,
  tableHtml,
  tableHtmlHeads,
  decodeBlocksOrder,
  lineFeatures,
  orderXycut,
  pdfOrderCoherent,
  pyRoundTo,
  unrotateBox,
  Vocab,
  type AnyRecLine,
  type AnyToken,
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

describe('assemble', () => {
  // Math (S9) rewrites lines after recognition: its pages are checked in S9.
  const cases = pages.filter(
    (c) => !c.config.includes('math') && steps(c.page, 'reading_order').length === 1,
  );
  it.each(cases.map((c) => [name(c), c] as const))('%s: final page', (_, c) =>
    checkFinal(c, c.page.final as unknown as FinalPage, c.config.includes('furniture')),
  );
  // auto-furniture is recorded at level "final": replay the auto steps with furniture on.
  const furniture = cases.flatMap((c) =>
    c.config === 'auto'
      ? goldenPages(c.fixture, 'auto-furniture')
          .filter((_, i) => i === c.index)
          .map((p) => [`${c.fixture}/auto-furniture/p${c.index}`, c, p.final] as const)
      : [],
  );
  it('has auto-furniture pages', () => expect(furniture.length).toBeGreaterThan(2));
  it.each(furniture)('%s: final page', (_, c, final) =>
    checkFinal(c, final as unknown as FinalPage, true),
  );
});

async function checkFinal(c: PageCase, final: FinalPage, furniture: boolean): Promise<void> {
  const det = steps<{ shape: [number, number]; boxes: number[][] }>(c.page, 'detect')[0]!;
  const recog = steps<{ lines: { text: string; conf: number; tokens: AnyToken[] }[] }>(
    c.page,
    'recognize',
  )[0];
  const ro = steps<OrderStep>(c.page, 'reading_order')[0]!;
  const runs = steps<{ tokens: AnyToken[][] }>(c.page, 'assign_runs')[0];
  const asm = new Assembler(vocab, furniture);
  let boxes: Box[] = det.boxes;
  let rec: AnyRecLine[];
  if (runs) {
    // Text layer: tokens per detected line; empty lines OCR'd when recognize ran.
    const r: (AnyRecLine | null)[] = runs.tokens.map((tk) => {
      const text = tk.length ? asm.decodeTokens(tk) : '';
      return text ? [text, 1.0, tk] : null;
    });
    const empty = r.flatMap((x, i) => (x ? [] : [i]));
    recog?.lines.forEach((l, k) => {
      if (l.text.trim()) r[empty[k]!] = [l.text, l.conf, l.tokens];
    });
    const keep = r.flatMap((x, i) => (x ? [i] : []));
    boxes = keep.map((i) => det.boxes[i]!);
    rec = keep.map((i) => r[i]!);
  } else {
    rec = recog!.lines.map((l) => [l.text, l.conf, l.tokens]);
  }
  const cuts = steps<{ cuts: number[][] }>(c.page, 'gutter_cuts')[0];
  if (cuts) expect(asm.gutterCuts(boxes, rec)).toEqual(cuts.cuts);
  const wh: [number, number] = [det.shape[1], det.shape[0]];
  const page = await asm.assemble(
    wh,
    boxes,
    rec,
    {},
    async (b, texts, w) => {
      expect(b.map((x) => Array.from(x as ArrayLike<number>))).toEqual(ro.boxes);
      expect(texts).toEqual(ro.texts);
      expect(w).toEqual(ro.wh);
      return recorded(c, ro);
    },
    { contentOrder: !!runs, pdfOrderCoherent },
  );
  const up = steps<{ k: number; skew: number }>(c.page, 'upright')[0];
  const skew = up?.skew ?? 0;
  if (skew) {
    for (const l of page.lines) l.box = unrotateBox(l.box, skew, wh);
    for (const b of page.blocks) b.bbox = unrotateBox(b.bbox, skew, wh) as typeof b.bbox;
  }
  expect(page.lines).toEqual(final.lines);
  expect(page.blocks).toEqual(final.blocks);
  expect(page.markdown).toEqual(final.markdown);
  // blockLines (the engine contract's lineIdx): each block is its lines, in reading order
  expect((page.blockLines ?? []).length).toBe(page.blocks.length);
  page.blocks.forEach((b, k) =>
    expect(page.blockLines![k]!.map((i) => page.lines[i]!.text).join('\n')).toBe(b.text),
  );
  expect(final.note.endsWith(page.note) || final.note.includes(`; ${page.note}`)).toBe(true);
  expect(final.rotation).toBe(90 * (up?.k ?? 0));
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
