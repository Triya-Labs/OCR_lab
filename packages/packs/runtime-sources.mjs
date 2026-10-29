// Node-only (tests): where each runtime pack file is in node_modules. The app
// imports these packages' JavaScript, so the WASM it downloads from R2 must be
// the exact bytes of the pinned dependency (packages/packs/test/runtime.test.ts).
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));

const SOURCES = {
  'runtime-ort@1.30.0/ort-wasm-simd-threaded.wasm': {
    from: 'packages/ort/package.json',
    specifier: 'onnxruntime-web/ort-wasm-simd-threaded.wasm',
  },
  'runtime-pdfium@2.15.1/pdfium.wasm': {
    from: 'packages/pdfium/package.json',
    specifier: '@embedpdf/pdfium/pdfium.wasm',
  },
  'runtime-tesseract@7.0.0/worker.min.js': {
    from: 'apps/web/package.json',
    specifier: 'tesseract.js/dist/worker.min.js',
  },
  'runtime-tesseract@7.0.0/tesseract-core-simd-lstm.wasm.js': {
    from: 'apps/web/package.json',
    specifier: 'tesseract.js-core/tesseract-core-simd-lstm.wasm.js',
  },
  'tess-eng@4.0.0/eng.traineddata.gz': {
    from: 'apps/web/package.json',
    specifier: '@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz',
  },
};

/** Absolute path of a static pack file inside node_modules. */
export function runtimeSource(packId, file) {
  const s = SOURCES[`${packId}/${file}`];
  if (!s) throw new Error(`no source for runtime file ${packId}/${file}`);
  return createRequire(root + s.from).resolve(s.specifier);
}

/** The pack files that come from a dependency of the app (their pack id and name). */
export const RUNTIME_FILES = Object.keys(SOURCES).map((k) => k.split('/'));
