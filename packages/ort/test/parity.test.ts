// Replays every ONNX call recorded in the golden data (inputs and outputs stored)
// through onnxruntime-web's WASM EP and compares with native onnxruntime.
// Needs the models: `pnpm models`.

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  GOLDEN,
  loadArray,
  modelBytes,
  readJson,
  type ArrayRef,
  type GoldenPage,
} from '@ocr-lab/golden';
import { configureOrt, ort, Session } from '../src';

const require = createRequire(import.meta.url);

interface RecordedRun {
  dir: string;
  where: string;
  inputs: Record<string, ArrayRef>;
  outputs: Record<string, ArrayRef>;
}

const MODEL_FILES: Record<string, string> = {
  det: 'det.onnx',
  rec: 'rec.onnx',
  rec_cjk: 'rec_cjk.onnx',
  script: 'script.onnx',
  order: 'order.onnx',
  orient: 'orient.onnx',
  mathcls: 'mathcls.onnx',
  math_enc: 'math_enc.onnx',
  math_dec_init: 'math_dec_init.onnx',
};

function recordedRuns(): Map<string, RecordedRun[]> {
  const byModel = new Map<string, RecordedRun[]>();
  for (const fixture of readdirSync(GOLDEN)) {
    if (fixture.startsWith('_') || !statSync(join(GOLDEN, fixture)).isDirectory()) continue;
    for (const config of readdirSync(join(GOLDEN, fixture))) {
      const dir = join(GOLDEN, fixture, config);
      for (const f of readdirSync(dir).filter((x) => x.startsWith('page-'))) {
        const page = readJson<GoldenPage>(join(dir, f));
        for (const s of page.steps ?? []) {
          if (!s.step.startsWith('run:')) continue;
          const run = s as unknown as {
            inputs: Record<string, ArrayRef>;
            outputs: Record<string, ArrayRef>;
          };
          const refs = [...Object.values(run.inputs), ...Object.values(run.outputs)];
          if (!refs.every((r) => r.file)) continue;
          const model = s.step.slice(4);
          if (!MODEL_FILES[model]) continue;
          const list = byModel.get(model) ?? [];
          list.push({
            dir,
            where: `${fixture}/${config}/${f}`,
            inputs: run.inputs,
            outputs: run.outputs,
          });
          byModel.set(model, list);
        }
      }
    }
  }
  return byModel;
}

function toTensor(dir: string, ref: ArrayRef): ort.Tensor {
  const a = loadArray(dir, ref);
  const type = a.dtype === 'bool' ? 'bool' : (a.dtype as 'float32' | 'int64');
  return new ort.Tensor(type, a.data as never, a.shape);
}

const runs = recordedRuns();

beforeAll(() => {
  configureOrt({
    wasmBinary: readFileSync(require.resolve('onnxruntime-web/ort-wasm-simd-threaded.wasm')),
  });
});

describe('onnxruntime-web matches native onnxruntime on recorded calls', () => {
  it('found recorded calls for the core models', () => {
    for (const m of ['det', 'rec', 'order', 'orient', 'script', 'rec_cjk'])
      expect(runs.get(m)?.length ?? 0).toBeGreaterThan(0);
  });

  for (const [model, list] of runs) {
    it(`${model}: ${list.length} calls`, async () => {
      const sess = await Session.create(model, modelBytes(MODEL_FILES[model]!));
      let worst = 0;
      let intMismatch = 0;
      let intTotal = 0;
      for (const r of list) {
        const feeds = Object.fromEntries(
          Object.entries(r.inputs).map(([k, ref]) => [k, toTensor(r.dir, ref)]),
        );
        const out = await sess.run(feeds);
        for (const [name, ref] of Object.entries(r.outputs)) {
          const want = loadArray(r.dir, ref);
          const got = out[name]!;
          expect(got.dims, `${r.where} ${name}`).toEqual(want.shape);
          if (want.data instanceof BigInt64Array) {
            const g = got.data as BigInt64Array;
            for (let i = 0; i < want.data.length; i++) {
              intTotal++;
              if (g[i] !== want.data[i]) intMismatch++;
            }
          } else {
            const w = want.data as Float32Array;
            const g = got.data as Float32Array;
            for (let i = 0; i < w.length; i++) {
              const d = Math.abs(g[i]! - w[i]!) / Math.max(1, Math.abs(w[i]!));
              if (d > worst) worst = d;
            }
          }
        }
      }
      await sess.release();
      console.log(
        `${model}: ${list.length} calls, worst relative diff ${worst.toExponential(2)}, int64 mismatches ${intMismatch}/${intTotal}`,
      );
      expect(worst).toBeLessThan(1e-3);
      expect(intMismatch).toBeLessThanOrEqual(Math.ceil(intTotal * 1e-4));
    }, 300_000);
  }
});
