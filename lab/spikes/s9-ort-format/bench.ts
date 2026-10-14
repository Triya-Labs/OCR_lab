// .onnx vs .ort (ORT format, optimization style Fixed): session creation time
// and outputs in onnxruntime-web 1.30.0 (WASM, 1 thread) on random inputs of
// each model's shapes. Usage (repo root):
//   node --experimental-transform-types --no-warnings --import ./tools/node-ts/register.mjs \
//     lab/spikes/s9-ort-format/bench.ts <dir with .onnx> <dir with .ort>
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { configureOrt, ort } from '../../../packages/ort/src/index';

const [onnxDir, ortDir] = process.argv.slice(2) as [string, string];
const wasm = readFileSync(
  new URL('../../../packages/ort/node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm', import.meta.url),
);
configureOrt({ wasmBinary: wasm, numThreads: 1 });

const f = (dims: number[], seed = 1) => {
  let s = seed;
  const n = dims.reduce((a, b) => a * b, 1);
  const d = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    d[i] = (s % 1000) / 1000;
  }
  return new ort.Tensor('float32', d, dims);
};
const i64 = (v: number[], dims = [v.length]) => new ort.Tensor('int64', BigInt64Array.from(v.map(BigInt)), dims);
const FEEDS: Record<string, () => Record<string, ort.Tensor>> = {
  'det': () => ({ x: f([1, 1, 1024, 800]) }),
  'orient': () => ({ x: f([1, 1, 768, 768]) }),
  'rec': () => ({ x: f([4, 1, 32, 512]), widths: i64([512, 480, 300, 256]) }),
  'rec_cjk': () => ({ x: f([4, 1, 32, 512]), widths: i64([512, 480, 300, 256]) }),
  'script': () => ({ x: f([4, 1, 32, 512]), widths: i64([512, 480, 300, 256]) }),
  'mathcls': () => ({ x: f([4, 1, 32, 512]), widths: i64([512, 480, 300, 256]) }),
  'order': () => ({ feats: f([1, 40, 16]), mask: new ort.Tensor('bool', new Uint8Array(40).fill(1), [1, 40]) }),
  'math_enc': () => ({ x: f([2, 1, 64, 512]), widths: i64([512, 400]) }),
};

const rows: string[] = [];
for (const name of Object.keys(FEEDS)) {
  const times: Record<string, number> = {};
  const outs: Record<string, Record<string, ort.Tensor>> = {};
  // Alternate which format goes first, so warm-up does not favour one.
  const order = Object.keys(FEEDS).indexOf(name) % 2 ? (['ort', 'onnx'] as const) : (['onnx', 'ort'] as const);
  for (const ext of order) {
    const bytes = readFileSync(join(ext === 'onnx' ? onnxDir : ortDir, `${name}.${ext}`));
    // median of 3 creations
    const t: number[] = [];
    let sess!: ort.InferenceSession;
    for (let k = 0; k < 3; k++) {
      const t0 = performance.now();
      sess = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
      t.push(performance.now() - t0);
      if (k < 2) await sess.release();
    }
    times[ext] = t.sort((a, b) => a - b)[1]!;
    const feeds = FEEDS[name]!();
    const used = Object.fromEntries(sess.inputNames.map((n) => [n, feeds[n]!]));
    let t0 = performance.now();
    outs[ext] = (await sess.run(used)) as Record<string, ort.Tensor>;
    times[`${ext}_run`] = performance.now() - t0;
    t0 = performance.now();
    await sess.run(used);
    times[`${ext}_warm`] = performance.now() - t0;
    await sess.release();
  }
  let same = true;
  for (const k of Object.keys(outs.onnx!)) {
    const a = outs.onnx![k]!.data as ArrayLike<number>;
    const b = outs.ort![k]!.data as ArrayLike<number>;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i] && !(Number.isNaN(a[i]) && Number.isNaN(b[i]))) same = false;
  }
  rows.push(
    `| ${name} | ${times.onnx!.toFixed(0)} | ${times.ort!.toFixed(0)} | ${times.onnx_run!.toFixed(0)} / ${times.onnx_warm!.toFixed(0)} | ${times.ort_run!.toFixed(0)} / ${times.ort_warm!.toFixed(0)} | ${same ? 'identical' : 'DIFFER'} |`,
  );
}
console.log('| model | create .onnx (ms) | create .ort (ms) | run .onnx: first / warm | run .ort: first / warm | outputs |');
console.log('|---|--:|--:|--:|--:|---|');
console.log(rows.join('\n'));
