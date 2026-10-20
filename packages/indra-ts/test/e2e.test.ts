// End to end, every golden config (core: auto, ocr, text, furniture, a locked PDF;
// scripts: auto, ocr; math: auto, ocr): each fixture converted by the TypeScript Converter on packages/pdfium
// and onnxruntime-web (WASM), scored against the golden pages with score.ts (the
// port of tools/reference/compare.py). Beyond the gates, line boxes, texts,
// blocks, markdown, notes and sources must be identical; OCR confidences may
// differ in the last digit (onnxruntime-web vs native float outputs).
// The candidate tree goes to .work/parity-test for compare.py.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { GOLDEN, REPO } from '@ocr-lab/golden';
import { CONFIGS, fixturesFor, loadOcr, runFixture, writeResult } from '../parity/harness';
import { compare, degrade, formatRows, loadTree, type Row, type Tree } from '../parity/score';

const OUT = join(REPO, '.work/parity-test');

describe('score.ts reproduces compare.py', () => {
  const py = JSON.parse(
    readFileSync(new URL('./data/compare-degraded.json', import.meta.url), 'utf8'),
  ) as Record<'degraded' | 'auto_vs_ocr', { ok: boolean; rows: Row[] }>;
  const golden = loadTree(GOLDEN);
  it('golden passes against itself', () => expect(compare(golden, golden).ok).toBe(true));
  it('a degraded copy scores as in Python', () => {
    const r = compare(golden, degrade(golden));
    expect(r.ok).toBe(py.degraded.ok);
    expect(r.rows).toEqual(py.degraded.rows);
  });
  it('auto pages scored against ocr pages (real text and markdown differences) as in Python', () => {
    const pick = (suffix: string, as: string): Tree =>
      Object.fromEntries(
        Object.entries(golden)
          .filter(([k]) => k.endsWith(suffix))
          .map(([k, v]) => [k.slice(0, -suffix.length) + as, v]),
      );
    const r = compare(pick('/ocr', '/ocr'), pick('/auto', '/ocr'));
    expect(r.ok).toBe(py.auto_vs_ocr.ok);
    expect(r.rows).toEqual(py.auto_vs_ocr.rows);
  });
});

describe.each(Object.keys(CONFIGS))('%s: end to end', (config) => {
  it('every page passes the parity gates, with identical lines, blocks and markdown', async () => {
    const ocr = await loadOcr(CONFIGS[config]!.models, CONFIGS[config]!.furniture);
    for (const fx of fixturesFor(config))
      writeResult(OUT, fx, config, await runFixture(fx, config, ocr));
    const golden = loadTree(GOLDEN, [config]);
    const cand = loadTree(OUT, [config]);
    const { rows, ok } = compare(golden, cand);
    if (!ok) console.log(formatRows(rows));
    expect(rows.filter((r) => !r.pass).map((r) => `${r.key} p${r.page}`)).toEqual([]);
    expect(rows.length).toBeGreaterThan(0);
    for (const [key, g] of Object.entries(golden)) {
      for (const [i, gp] of g.pages) {
        const cp = cand[key]!.pages.get(i)! as typeof gp & Record<string, unknown>;
        const gpx = gp as typeof gp & Record<string, unknown>;
        const where = `${key} p${i}`;
        expect(
          cp.lines.map((l) => [l.box, l.text]),
          where,
        ).toEqual(gp.lines.map((l) => [l.box, l.text]));
        cp.lines.forEach((l, k) =>
          expect(Math.abs(l.conf! - gp.lines[k]!.conf!), where).toBeLessThanOrEqual(1e-4 + 1e-12),
        );
        for (const f of [
          'blocks',
          'markdown',
          'skew',
          'rotation',
          'vertical',
          'source',
          'note',
          'timing_keys',
        ])
          expect(cp[f], `${where} ${f}`).toEqual(gpx[f]);
      }
    }
  }, 600_000);
});
