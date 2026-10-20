// OrtOCR.recognize's script routing (indra-ocr 1.1.2 pipeline.recognize /
// line_groups) on fake sessions: sure lines go to their group's recognizer,
// unsure ones are read by base as well (the higher confidence wins, base on a
// tie), a group without its recognizer falls back to base, a vertical page goes
// to rec_cjk, rec.onnx reads the tall window; and the lab-only unroutedGroups.

import { describe, expect, it } from 'vitest';
import {
  cropLines,
  OrtOCR,
  Vocab,
  type InTensor,
  type OcrMeta,
  type OcrSession,
  type OutTensor,
} from '../src';

const W = 900;
const H = 400;
const gray = { width: W, height: H, data: new Uint8Array(W * H).fill(255) };
// six lines of distinct widths (each crop width identifies its line)
const boxes = [0, 1, 2, 3, 4, 5].map((i) => {
  const x0 = 20;
  const y0 = 20 + 60 * i;
  const x1 = x0 + 120 + 97 * i;
  for (let y = y0 + 5; y < y0 + 15; y++)
    for (let x = x0 + 4; x < x1 - 4; x += 3) gray.data[y * W + x] = 0;
  return [x0, y0, x1, y0 + 20, 1];
});
const c1 = cropLines(gray, boxes, 32);
const c3 = cropLines(gray, boxes, 32, { window: 3 });
const lineOf = (crops: { width: number }[], w: number) => crops.findIndex((c) => c.width === w);

const vocab = new Vocab(['a', 'b', 'c']);
const groupVocab = new Vocab(['x', 'y', 'ש', 'ל']);
const GROUPS = ['base', 'cjk', 'rtl', 'world'];

/** script.onnx: per line, the group probabilities. */
function scriptSession(p: number[][]): OcrSession & { calls: number } {
  const s = {
    calls: 0,
    outputNames: ['p'],
    async run(feeds: Record<string, InTensor>) {
      s.calls++;
      const ws = Array.from(feeds.widths!.data as BigInt64Array, Number);
      const out = new Float32Array(ws.length * 4);
      ws.forEach((w, k) => out.set(p[lineOf(c1, w)]!, 4 * k));
      return { p: { data: out, dims: [ws.length, 4] } as OutTensor };
    },
  };
  return s;
}

/** A recognizer reading every line as `ids[line]` with confidence `conf[line]`. */
function recSession(
  crops: { width: number }[],
  ids: number[][],
  conf: number[],
  name: string,
  log: string[],
): OcrSession {
  return {
    outputNames: ['ids', 'conf', 'lengths', 'blank', 'topv', 'topi'],
    async run(feeds: Record<string, InTensor>, fetches?: readonly string[]) {
      const ws = Array.from(feeds.widths!.data as BigInt64Array, Number);
      const lines = ws.map((w) => lineOf(crops, w));
      expect(lines.every((j) => j >= 0)).toBe(true);
      log.push(`${name}:${lines.join(',')}`);
      expect(feeds.x!.dims[2]).toBe(crops === c3 ? 96 : 32);
      expect(fetches).toEqual(['ids', 'conf', 'lengths']);
      const T = 8;
      const out = new BigInt64Array(ws.length * T);
      const pm = new Float32Array(ws.length * T);
      const len = new BigInt64Array(ws.length);
      lines.forEach((j, k) => {
        ids[j]!.forEach((id, t) => {
          out[k * T + 2 * t] = BigInt(id);
          pm[k * T + 2 * t] = conf[j]!;
        });
        len[k] = BigInt(T);
      });
      return {
        ids: { data: out, dims: [ws.length, T] },
        conf: { data: pm, dims: [ws.length, T] },
        lengths: { data: len, dims: [ws.length] },
      } as Record<string, OutTensor>;
    },
  };
}

const meta = {
  det_long_side: 1024,
  rec_height: 32,
  rec_window: 3,
  vocab: '',
  script_groups: GROUPS,
  vocab_world: '',
  vocab_rtl: '',
  vocab_cjk: '',
} as unknown as OcrMeta;

// per line: [base, cjk, rtl, world] probabilities
const P = [
  [0.99, 0.0, 0.01, 0.0], // 0 base, sure
  [0.0, 0.0, 0.99, 0.01], // 1 rtl, sure: rtl only
  [0.3, 0.0, 0.0, 0.7], // 2 world, unsure: base and world; world more confident
  [0.4, 0.0, 0.0, 0.6], // 3 world, unsure: equal confidence -> base (strict >)
  [0.0, 0.98, 0.0, 0.02], // 4 cjk, sure, but no cjk recognizer -> base
  [0.1, 0.0, 0.0, 0.9], // 5 world, unsure (0.9 < 0.95): base more confident
];
const BASE_CONF = [0.9, 0.9, 0.6, 0.8, 0.95, 0.85];
const GROUP_CONF = [0.5, 0.97, 0.75, 0.8, 0.5, 0.7];

function make(
  groups: Record<string, OcrSession>,
  script: OcrSession | null,
  log: string[],
  scriptStats = true,
) {
  const base = recSession(
    c3,
    boxes.map(() => [1, 2]),
    BASE_CONF,
    'rec',
    log,
  );
  return new OrtOCR(
    { det: null as unknown as OcrSession, rec: base, script, groups },
    meta,
    { vocab, groups: { world: groupVocab, rtl: groupVocab, cjk: groupVocab } },
    { scriptStats },
  );
}

describe('recognize: script routing', () => {
  it('routes sure lines, reads unsure ones twice, falls back to base', async () => {
    const log: string[] = [];
    const g = (n: string) =>
      recSession(
        c1,
        boxes.map(() => [3, 4]),
        GROUP_CONF,
        n,
        log,
      );
    const ocr = make({ rtl: g('rtl'), world: g('world') }, scriptSession(P), log);
    expect([...ocr.groups.keys()]).toEqual(['world', 'rtl']); // meta.json's order
    const stats = {};
    const rec = await ocr.recognize(gray, boxes, { stats });
    const f = Math.fround;
    expect(rec.map((r) => [r[0], r[1]])).toEqual([
      ['ab', f(0.9)],
      ['של', f(0.97)], // rtl only (recognize keeps the recognizer's visual order; assemble flips)
      ['של', f(0.75)], // unsure: world is more confident than base
      ['ab', f(0.8)], // a tie: base read first and keeps it
      ['ab', f(0.95)], // cjk without its recognizer: base
      ['ab', f(0.85)], // unsure: base more confident
    ]);
    expect(rec[1]![2].map((t) => t[0])).toEqual(['ש', 'ל']); // group tokens are characters
    expect(typeof rec[0]![2][0]![0]).toBe('number');
    // base reads base + unsure lines (and the cjk one), each group its own lines
    const lines = (n: string) =>
      log
        .filter((l) => l.startsWith(n + ':'))
        .flatMap((l) => l.split(':')[1]!.split(',').map(Number))
        .sort();
    expect(lines('rec')).toEqual([0, 2, 3, 4, 5]);
    expect(lines('world')).toEqual([2, 3, 5]);
    expect(lines('rtl')).toEqual([1]);
    expect(stats).toEqual({ unroutedGroups: { cjk: 1 } });
  });

  it('a vertical page goes to rec_cjk only', async () => {
    const log: string[] = [];
    const cjk = recSession(
      c1,
      boxes.map(() => [1, 2]),
      GROUP_CONF,
      'cjk',
      log,
    );
    const script = scriptSession(P);
    const ocr = make({ cjk }, script, log);
    const rec = await ocr.recognize(gray, boxes, { vertical: true });
    expect(script.calls).toBe(0);
    expect(log.every((l) => l.startsWith('cjk:'))).toBe(true);
    expect(rec.map((r) => r[0])).toEqual(boxes.map(() => 'xy'));
  });

  it('without a group recognizer script.onnx only counts (lab extra), the reading is the same', async () => {
    const log: string[] = [];
    const script = scriptSession(P);
    const withStats = make({}, script, log);
    expect(withStats.script).toBe(null);
    const stats = {};
    const a = await withStats.recognize(gray, boxes, { stats });
    expect(script.calls).toBeGreaterThan(0);
    expect(stats).toEqual({ unroutedGroups: { rtl: 1, world: 3, cjk: 1 } });
    const b = await make({}, scriptSession(P), [], false).recognize(gray, boxes);
    expect(a).toEqual(b);
    expect(a.every((r) => r[0] === 'ab')).toBe(true);
  });
});
