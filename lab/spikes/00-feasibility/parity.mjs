// Stage 0 spike: see README.md in this folder.
// Run the dumped Indra model inputs through onnxruntime-web (WASM backend) and
// compare against the native onnxruntime outputs + timings captured in Python.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(process.argv[2] + '/');
const ort = require('onnxruntime-web');
const [, , ortDir, modelDir, dumpDir, threadsArg] = process.argv;
ort.env.wasm.numThreads = Number(threadsArg || 1);
ort.env.logLevel = 'error';

function readNpy(file) {
  const buf = fs.readFileSync(file);
  const hlen = buf.readUInt16LE(8);
  const header = buf.subarray(10, 10 + hlen).toString('latin1');
  const descr = /'descr':\s*'([^']+)'/.exec(header)[1];
  const shape = /'shape':\s*\(([^)]*)\)/.exec(header)[1].split(',').map(s => s.trim()).filter(Boolean).map(Number);
  const raw = buf.subarray(10 + hlen);
  const ab = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
  const map = { '<f4': ['float32', Float32Array], '<i8': ['int64', BigInt64Array], '|b1': ['bool', Uint8Array] };
  const [type, Arr] = map[descr];
  return new ort.Tensor(type, type === 'bool' ? new Uint8Array(ab).map(v => v !== 0) : new Arr(ab), shape);
}
const median = a => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const files = fs.readdirSync(dumpDir);
const results = [];
for (const model of ['orient', 'det', 'script', 'rec', 'order']) {
  const t0 = performance.now();
  const sess = await ort.InferenceSession.create(path.join(modelDir, model + '.onnx'), {
    executionProviders: ['wasm'], graphOptimizationLevel: 'all', enableCpuMemArena: false,
  });
  const loadMs = performance.now() - t0;
  const calls = [...new Set(files.filter(f => f.startsWith(model + '_') && f.includes('_in_')).map(f => f.split('_')[1]))].sort((a, b) => a - b);
  let natTotal = 0, webTotal = 0, maxDiff = 0, idMismatch = 0, idTotal = 0;
  for (const c of calls) {
    const feeds = {};
    for (const f of files.filter(f => f.startsWith(`${model}_${c}_in_`))) feeds[f.slice(`${model}_${c}_in_`.length, -4)] = readNpy(path.join(dumpDir, f));
    await sess.run(feeds); // warm-up for this shape
    const times = [];
    let out;
    for (let r = 0; r < 3; r++) { const s = performance.now(); out = await sess.run(feeds); times.push(performance.now() - s); }
    webTotal += median(times);
    natTotal += JSON.parse(fs.readFileSync(path.join(dumpDir, `${model}_${c}_meta.json`))).ms;
    sess.outputNames.forEach((name, j) => {
      const ref = readNpy(path.join(dumpDir, `${model}_${c}_out_${j}.npy`)).data;
      const got = out[name].data;
      if (ref instanceof BigInt64Array) { for (let i = 0; i < ref.length; i++) { idTotal++; if (ref[i] !== got[i]) idMismatch++; } }
      else for (let i = 0; i < ref.length; i++) maxDiff = Math.max(maxDiff, Math.abs(ref[i] - got[i]));
    });
  }
  results.push({ model, calls: calls.length, loadMs: +loadMs.toFixed(0), nativeMs_firstRun: +natTotal.toFixed(1), wasmMs_warm: +webTotal.toFixed(1), maxAbsDiff: +maxDiff.toExponential(2), int64Mismatch: `${idMismatch}/${idTotal}` });
  await sess.release();
}
console.log(`threads=${ort.env.wasm.numThreads}`);
console.table(results);
