// Node-only (build time and tests): the static (runtime) pack files and where
// each comes from in node_modules. Plain JS so vite.config.ts can load it.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const manifest = JSON.parse(readFileSync(new URL('./src/packs.json', import.meta.url), 'utf8'));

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
  'runtime-tesseract@7.0.0/eng.traineddata.gz': {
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

/** Every static pack file: its URL path (/runtime/<prefix>/<name>) and source path. */
export function staticPackFiles() {
  return manifest.packs
    .filter((p) => p.origin === 'static')
    .flatMap((p) =>
      p.files.map((f) => ({
        url: `/runtime/${p.prefix}/${f.name}`,
        src: runtimeSource(p.id, f.name),
      })),
    );
}
