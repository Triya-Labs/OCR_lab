import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Pdfium } from '../src';

const require = createRequire(import.meta.url);
let instance: Promise<Pdfium> | undefined;

/** One PDFium per test worker, from the same pdfium.wasm the app serves. */
export function loadPdfium(): Promise<Pdfium> {
  instance ??= Pdfium.load(readFileSync(require.resolve('@embedpdf/pdfium/pdfium.wasm')));
  return instance;
}
