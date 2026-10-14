// Recognizer batching for onnxruntime-web (WASM, 1 thread): the line crops of
// the scanned fixture pages, recognized with indra-ocr's batching
// (width_batches: max_batch 64, max_ratio 1.3, max_area 64*640) and with other
// settings. Reports the rec time and whether every line's outputs (ids,
// probabilities, lengths) are identical to the default batching.
//   node --experimental-transform-types --no-warnings --import ./tools/node-ts/register.mjs \
//     lab/spikes/s9-rec-batching/bench.ts
import { readFileSync } from 'node:fs';
import { fixtureBytes, modelBytes } from '../../../packages/golden/src/index';
import { configureOrt, ort, Session } from '../../../packages/ort/src/index';
import { Pdfium } from '../../../packages/pdfium/src/index';
import { cropLines, OrtOCR, padBatch, Vocab, widthBatches, type OcrMeta } from '../../../packages/indra-ts/src/index';

const wasm = readFileSync(new URL('../../../packages/ort/node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm', import.meta.url));
configureOrt({ wasmBinary: wasm, numThreads: 1 });
const pdfium = await Pdfium.load(readFileSync(new URL('../../../packages/pdfium/node_modules/@embedpdf/pdfium/dist/pdfium.wasm', import.meta.url)));
const adapt = (s: Session) => ({
  outputNames: s.outputNames,
  run: (feeds: Record<string, { type: 'float32' | 'int64' | 'bool'; data: never; dims: number[] }>) =>
    s.run(Object.fromEntries(Object.entries(feeds).map(([k, t]) => [k, new ort.Tensor(t.type, t.data, t.dims)]))),
});
const meta = JSON.parse(new TextDecoder().decode(modelBytes('meta.json'))) as OcrMeta;
const det = await Session.create('det.onnx', modelBytes('det.onnx'));
const rec = await Session.create('rec.onnx', modelBytes('rec.onnx'));
const ocr = new OrtOCR({ det: adapt(det) as never, rec: adapt(rec) as never }, meta, { vocab: Vocab.fromJson(meta.vocab) });

// Line crops of the scanned pages (upright already, so detection on the render is enough).
const crops = [];
for (const [fx, page] of [['scan-article', 0], ['scan-skew', 0], ['scan-tiny-text', 0], ['multipage-mixed', 1], ['ocr-layer', 0], ['scan-rot90', 0]] as const) {
  const doc = pdfium.open(fixtureBytes(fx));
  const gray = doc.page(page).renderGray(200 / 72);
  doc.close();
  const boxes = await ocr.detect(gray);
  crops.push(cropLines(gray, boxes, 32));
}

type Out = { ids: bigint[]; p: number[]; len: bigint }[];
async function recognize(lines: ReturnType<typeof cropLines>, batch: number, ratio: number, area: number): Promise<{ out: Out; ms: number; runs: number }> {
  const out: Out = new Array(lines.length);
  let ms = 0;
  let runs = 0;
  for (const idx of widthBatches(lines.map((c) => c.width), batch, ratio, 64, area)) {
    const b = padBatch(idx.map((j) => lines[j]!));
    const t0 = performance.now();
    const res = await rec.run({ x: new ort.Tensor('float32', b.data, b.dims), widths: new ort.Tensor('int64', BigInt64Array.from(b.widths.map(BigInt)), [b.widths.length]) });
    ms += performance.now() - t0;
    runs++;
    const [ids, pm, len] = rec.outputNames.map((n) => res[n]!);
    const T = ids!.dims[1]!;
    idx.forEach((j, k) => {
      const L = Number((len!.data as BigInt64Array)[k]);
      out[j] = {
        ids: Array.from((ids!.data as BigInt64Array).subarray(k * T, k * T + L)),
        p: Array.from((pm!.data as Float32Array).subarray(k * T, k * T + L)),
        len: (len!.data as BigInt64Array)[k]!,
      };
    });
  }
  return { out, ms, runs };
}

const SETTINGS: [string, number, number, number][] = [
  ['indra-ocr default (64, 1.3, 64*640)', 64, 1.3, 64 * 640],
  ['area x2 (64, 1.3, 128*640)', 64, 1.3, 128 * 640],
  ['area x4 (64, 1.3, 256*640)', 64, 1.3, 256 * 640],
  ['ratio 2 (64, 2.0, 64*640)', 64, 2.0, 64 * 640],
  ['ratio 2, area x4', 64, 2.0, 256 * 640],
  ['one line per run', 1, 1.3, 64 * 640],
  ['area /2 (64, 1.3, 32*640)', 64, 1.3, 32 * 640],
];
const base = await Promise.all([] as never[]);
void base;
const ref: Out[] = [];
for (const c of crops) ref.push((await recognize(c, 64, 1.3, 64 * 640)).out); // warm-up + reference
console.log(`${crops.reduce((n, c) => n + c.length, 0)} lines on ${crops.length} pages`);
console.log('| batching | rec ms (all pages) | runs | lines identical |');
console.log('|---|--:|--:|--:|');
for (const [name, b, r, a] of SETTINGS) {
  let ms = 0, runs = 0, same = 0, n = 0;
  for (let rep = 0; rep < 2; rep++) {
    let m = 0;
    for (let i = 0; i < crops.length; i++) {
      const res = await recognize(crops[i]!, b, r, a);
      m += res.ms;
      if (rep === 0) {
        runs += res.runs;
        res.out.forEach((o, j) => {
          n++;
          const g = ref[i]![j]!;
          if (o.len === g.len && o.ids.every((v, k) => v === g.ids[k]) && o.p.every((v, k) => v === g.p[k])) same++;
        });
      }
    }
    ms = rep === 0 ? m : Math.min(ms, m);
  }
  console.log(`| ${name} | ${ms.toFixed(0)} | ${runs} | ${same}/${n} |`);
}
