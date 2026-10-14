// Vite plugin: serve the static (runtime) packs at /runtime/<prefix>/<file>
// straight from node_modules in dev, and emit them into dist/ at build time.
// Their bytes are pinned in packages/packs/src/packs.json (a test checks them).
import { createReadStream, readFileSync } from 'node:fs';
import type { Plugin } from 'vite';
import { staticPackFiles } from '@ocr-lab/packs/runtime-sources';

const TYPES: [string, string][] = [
  ['.wasm', 'application/wasm'],
  ['.js', 'text/javascript'],
];

export function runtimePacks(): Plugin {
  const files = staticPackFiles();
  return {
    name: 'ocr-lab-runtime-packs',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const f = files.find((x) => x.url === req.url?.split('?')[0]);
        if (!f) return next();
        res.setHeader(
          'Content-Type',
          TYPES.find(([ext]) => f.url.endsWith(ext))?.[1] ?? 'application/octet-stream',
        );
        res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
        res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
        res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
        createReadStream(f.src).pipe(res);
      });
    },
    generateBundle(_, bundle) {
      // onnxruntime-web and @embedpdf/pdfium reference their .wasm via new URL(..., import.meta.url),
      // so Vite emits copies under assets/. The app never fetches those (it hands the verified
      // runtime-pack bytes to both runtimes), so drop them: 19 MB less to deploy.
      for (const name of Object.keys(bundle))
        if (name.startsWith('assets/') && name.endsWith('.wasm')) delete bundle[name];
      for (const f of files)
        this.emitFile({ type: 'asset', fileName: f.url.slice(1), source: readFileSync(f.src) });
    },
  };
}
