// Records the page results the format tests read (test/data/*.json): the
// browser's engine adapter (IndraEngine) on a few fixtures, run in Node on the
// same onnxruntime-web and PDFium WASM builds. format.test.ts checks that each
// recorded page still equals the golden page from the Python reference.
//   node --experimental-transform-types --no-warnings \
//     --import ./tools/node-ts/register.mjs packages/formats/test/make-results.ts

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { DEFAULT_OPTIONS, type EngineOptions, type PageResult } from '@ocr-lab/engine-api';
import { fixtureBytes, fixtures, modelBytes, REPO } from '@ocr-lab/golden';
import type { OcrMeta, OcrSession } from '@ocr-lab/indra-ts';
import { configureOrt, ort, Session } from '@ocr-lab/ort';
import { Pdfium } from '@ocr-lab/pdfium';
import { IndraEngine } from '../../../apps/web/src/runtime/indra-engine';
import { RESULT_CASES } from './cases';

const require = createRequire(join(REPO, 'apps/web/package.json'));
const fromOrt = createRequire(require.resolve('@ocr-lab/ort'));
const fromPdfium = createRequire(require.resolve('@ocr-lab/pdfium'));

configureOrt({
  wasmBinary: readFileSync(fromOrt.resolve('onnxruntime-web/ort-wasm-simd-threaded.wasm')),
  numThreads: 1,
});
const pdfium = await Pdfium.load(readFileSync(fromPdfium.resolve('@embedpdf/pdfium/pdfium.wasm')));
const session = async (name: string): Promise<OcrSession> => {
  const s = await Session.create(name, modelBytes(name));
  return {
    outputNames: s.outputNames,
    run: (feeds) =>
      s.run(
        Object.fromEntries(
          Object.entries(feeds).map(([k, t]) => [k, new ort.Tensor(t.type, t.data, t.dims)]),
        ),
      ),
  };
};
const meta = JSON.parse(new TextDecoder().decode(modelBytes('meta.json'))) as OcrMeta;

const out = join(REPO, 'packages/formats/test/data');
mkdirSync(out, { recursive: true });
for (const [fixture, config] of RESULT_CASES) {
  const options: EngineOptions = {
    ...DEFAULT_OPTIONS,
    mode: config.startsWith('ocr') ? 'ocr' : 'auto',
    furniture: config.endsWith('-furniture'),
  };
  const engine = await IndraEngine.create({ pdfium, session, meta }, options);
  const fx = fixtures().find((f) => f.name === fixture)!;
  const n = engine.open(pdfium, fixtureBytes(fixture), fx.password ?? null);
  const pages: PageResult[] = [];
  for (let i = 0; i < n; i++) {
    const r = await engine.process(i, () => {});
    // Timings vary run to run: keep their keys, not their values.
    r.timings = Object.fromEntries(Object.keys(r.timings).map((k) => [k, 0]));
    pages.push(r);
  }
  engine.close();
  writeFileSync(join(out, `${fixture}.${config}.json`), JSON.stringify({ options, pages }) + '\n');
  console.log(`${fixture}/${config}: ${n} page(s)`);
}
