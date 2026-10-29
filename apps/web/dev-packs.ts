// Vite plugin. Dev server: serve /packs/* (every pack file, as the edge Worker
// does from R2) from .cache/models, so `pnpm dev` runs OCR after `pnpm models`.
// Build: drop the .wasm copies Vite emits for onnxruntime-web and
// @embedpdf/pdfium (they reference their .wasm via new URL(..., import.meta.url));
// the app never fetches those, it hands the verified pack bytes to both runtimes.
import { createReadStream, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Plugin } from 'vite';

const ROOT = new URL('../..', import.meta.url).pathname;
const manifest = JSON.parse(readFileSync(join(ROOT, 'packages/packs/src/packs.json'), 'utf8')) as {
  packs: { prefix: string; files: { name: string }[] }[];
};

const TYPES: [string, string][] = [
  ['.wasm', 'application/wasm'],
  ['.js', 'text/javascript'],
  ['.json', 'application/json'],
];

export function devPacks(): Plugin {
  const files = new Map(
    manifest.packs.flatMap((p) =>
      p.files.map((f) => [`/packs/${p.prefix}/${f.name}`, join(ROOT, '.cache/models', f.name)]),
    ),
  );
  return {
    name: 'ocr-lab-dev-packs',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const src = files.get(req.url?.split('?')[0] ?? '');
        if (!src) return next();
        if (!existsSync(src)) {
          res.statusCode = 404;
          res.end('not in .cache/models: run `pnpm models`');
          return;
        }
        res.setHeader(
          'Content-Type',
          TYPES.find(([ext]) => src.endsWith(ext))?.[1] ?? 'application/octet-stream',
        );
        res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
        res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
        res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
        createReadStream(src).pipe(res);
      });
    },
    generateBundle(_, bundle) {
      for (const name of Object.keys(bundle))
        if (name.startsWith('assets/') && name.endsWith('.wasm')) delete bundle[name];
    },
  };
}
