// Test helpers: golden steps per page and fixture renders (packages/pdfium, which
// is bit-identical to indra-ocr's pypdfium2 render).

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import {
  configDir,
  fixtureBytes,
  fixtures,
  goldenPages,
  sha256,
  type ArrayRef,
  type GoldenPage,
  type GoldenStep,
} from '@ocr-lab/golden';
import { Pdfium } from '@ocr-lab/pdfium';
import type { GrayU8 } from '../src';

const require = createRequire(import.meta.url);
// pnpm keeps each package's dependencies private: resolve through their owners.
const fromPdfium = createRequire(require.resolve('@ocr-lab/pdfium'));
const fromOrt = createRequire(require.resolve('@ocr-lab/ort'));
export const PDFIUM_WASM = fromPdfium.resolve('@embedpdf/pdfium/pdfium.wasm');
export const ORT_WASM = fromOrt.resolve('onnxruntime-web/ort-wasm-simd-threaded.wasm');
let pdfium: Promise<Pdfium> | undefined;

export function loadPdfium(): Promise<Pdfium> {
  pdfium ??= Pdfium.load(readFileSync(PDFIUM_WASM));
  return pdfium;
}

/** Render one fixture page at `scale` px/pt (uncached: pages are large). */
export async function renderPage(fixture: string, index: number, scale: number): Promise<GrayU8> {
  const p = await loadPdfium();
  const fx = fixtures().find((f) => f.name === fixture)!;
  const doc = p.open(fixtureBytes(fixture), fx.password ?? null);
  try {
    const page = doc.page(index);
    const g = page.renderGray(scale);
    page.close();
    return g;
  } finally {
    doc.close();
  }
}

export interface PageCase {
  fixture: string;
  config: string;
  index: number;
  dir: string;
  page: GoldenPage;
}

/** Every golden page with recorded steps (configs at level "full"). */
export function stepPages(filter?: (fixture: string, config: string) => boolean): PageCase[] {
  const out: PageCase[] = [];
  for (const fx of fixtures()) {
    for (const config of fx.configs) {
      if (filter && !filter(fx.name, config)) continue;
      goldenPages(fx.name, config).forEach((page, index) => {
        if (page.steps)
          out.push({ fixture: fx.name, config, index, dir: configDir(fx.name, config), page });
      });
    }
  }
  return out;
}

export function steps<T = Record<string, unknown>>(
  page: GoldenPage,
  name: string,
): (GoldenStep & T)[] {
  return (page.steps ?? []).filter((s) => s.step === name) as (GoldenStep & T)[];
}

export interface RunStep {
  inputs: Record<string, ArrayRef>;
  outputs: Record<string, ArrayRef>;
}

/** The page render OCR used: the last `render` step (auto mode renders a 72-dpi check first). */
export function ocrRender(page: GoldenPage): {
  scale: number;
  shape: [number, number];
  sha256: string;
} {
  const r = steps<{ scale: number; shape: [number, number]; sha256: string }>(page, 'render');
  return r[r.length - 1]!;
}

export function shaOf(a: ArrayBufferView): string {
  return sha256(a);
}
