// lm.ts against indra-ocr 1.1.2 (make-vectors.py): NgramLM.fromNpz on the
// pinned lm.npz files, logp / logp_keys / max_logp, and beam_search on recorded
// recognizer outputs (ids and emit steps exact).

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { REPO } from '@ocr-lab/golden';
import { beamSearch, NgramLM } from '../src';
import { vectorBytes, vectors } from './vectors';

const MODELS = join(REPO, '.cache/models');
const FILES = { base: 'lm.npz', cjk: 'lm_cjk.npz', world: 'lm_world.npz' } as const;
type Name = keyof typeof FILES;
const lms = new Map<Name, NgramLM>();
const load = (n: Name) => {
  if (!lms.has(n))
    lms.set(n, NgramLM.fromNpz(new Uint8Array(readFileSync(join(MODELS, FILES[n])))));
  return lms.get(n)!;
};

interface LmVec {
  order: number;
  bits: number;
  vocab_size: number;
  max_logp: number;
  keys: string[];
  logp_keys: number[];
  logp: [number[], number, number][];
}
const lmv = vectors<Record<Name, LmVec>>('v11-lm.json.gz');

describe.each(Object.keys(FILES) as Name[])('NgramLM %s', (name) => {
  const v = lmv[name];
  it('reads lm.npz: order, bits, vocab size, sorted unique key tables', () => {
    const lm = load(name);
    expect([lm.order, lm.bits, lm.vocabSize]).toEqual([v.order, v.bits, v.vocab_size]);
    expect(lm.tablesSorted()).toBe(true);
  });
  it('maxLogp, logpKeys and logp match Python exactly', () => {
    const lm = load(name);
    expect(lm.maxLogp).toBe(v.max_logp);
    expect(lm.logpKeys(v.keys.map(BigInt))).toEqual(v.logp_keys);
    expect(v.logp.map(([h, t]) => lm.logp(h, t))).toEqual(v.logp.map((x) => x[2]));
  });
});

interface BeamCase {
  fixture: string;
  lm: Name;
  alpha: number;
  beta: number;
  T: number;
  K: number;
  offset: number;
  conf: number;
  greedy: number[];
  ids: number[];
  steps: number[];
}

describe('beamSearch', () => {
  const { cases } = vectors<{ cases: BeamCase[] }>('v11-beam.json.gz');
  const bin = vectorBytes('v11-beam.bin.gz');
  const buf = bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength);
  it('has lines for every LM', () => {
    for (const n of Object.keys(FILES))
      expect(cases.filter((c) => c.lm === n).length).toBeGreaterThan(10);
  });
  it('ids and steps match Python on every recorded line', () => {
    const bad: string[] = [];
    let changed = 0;
    let ms = 0;
    for (const c of cases) {
      const { T, K } = c;
      const blank = new Float32Array(buf, c.offset, T);
      const topv = new Float32Array(buf, c.offset + 4 * T, T * K);
      const topi = new Int32Array(buf, c.offset + 4 * T + 4 * T * K, T * K);
      const t0 = performance.now();
      const [ids, steps] = beamSearch({ blank, topv, topi, k: K, T }, load(c.lm), {
        alpha: c.alpha,
        beta: c.beta,
        beam: 8,
        candFloor: 3e-3,
      });
      ms += performance.now() - t0;
      if (JSON.stringify([ids, steps]) !== JSON.stringify([c.ids, c.steps]))
        bad.push(`${c.fixture} ${c.lm} T=${T}`);
      if (JSON.stringify(c.ids) !== JSON.stringify(c.greedy)) changed++;
    }
    console.log(
      `beam search: ${cases.length} lines, ${changed} differ from greedy, ${ms.toFixed(0)} ms`,
    );
    expect(bad).toEqual([]);
    expect(changed).toBeGreaterThan(5);
  });
});
