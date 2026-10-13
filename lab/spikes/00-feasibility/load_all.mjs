// Stage 0 spike: see README.md in this folder.
// Load every Indra model in onnxruntime-web and run one synthetic batch, to prove op coverage.
import { createRequire } from 'node:module';
const require = createRequire(process.argv[2] + '/');
const ort = require('onnxruntime-web');
ort.env.wasm.numThreads = 1;
const md = process.argv[3];
const f32 = (shape, v = 0.1) => new ort.Tensor('float32', new Float32Array(shape.reduce((a, b) => a * b)).fill(v), shape);
const i64 = (arr, shape) => new ort.Tensor('int64', BigInt64Array.from(arr.map(BigInt)), shape);
const lineFeeds = h => ({ x: f32([2, 1, h, 256]), widths: i64([256, 200], [2]) });
for (const [m, feeds] of [
  ['rec_cjk', lineFeeds(32)], ['mathcls', lineFeeds(32)],
  ['math_enc', lineFeeds(64)],
]) {
  const s = await ort.InferenceSession.create(`${md}/${m}.onnx`);
  const t = performance.now(); const o = await s.run(feeds);
  console.log(m, 'ok', (performance.now() - t).toFixed(0) + 'ms', Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v.dims])));
  if (m === 'math_enc') {
    const init = await ort.InferenceSession.create(`${md}/math_dec_init.onnx`);
    const io = await init.run(Object.fromEntries(init.inputNames.map(n => [n, o[n]])));
    console.log('math_dec_init ok', Object.fromEntries(Object.entries(io).map(([k, v]) => [k, v.dims])));
    const step = await ort.InferenceSession.create(`${md}/math_dec_step.onnx`);
    const T = o.memory.dims[1];
    const feed = { token: i64([1, 1], [2]), pos: new ort.Tensor('int64', BigInt64Array.from([0n]), []),
      self_k: f32([3, 2, 8, 0, 24]), self_v: f32([3, 2, 8, 0, 24]), cross_k: io.cross_k, cross_v: io.cross_v, mask: o.mask };
    const so = await step.run(Object.fromEntries(step.inputNames.map(n => [n, feed[n]])));
    console.log('math_dec_step ok', Object.fromEntries(Object.entries(so).map(([k, v]) => [k, v.dims])), 'T', T);
  }
}
