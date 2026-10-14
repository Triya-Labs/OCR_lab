// Node harness for the end-to-end parity runs (S4: mode=ocr): renders each
// fixture page with packages/pdfium, runs the TypeScript pipeline on
// onnxruntime-web (WASM, single-threaded) and writes pages in the golden format
// (tools/reference/README.md), so tools/reference/compare.py or score.ts can score them.
//
// The OCR-mode page driver below mirrors indra_ocr.document.Converter.pdf_page
// for mode="ocr" only; S5 replaces it with the ported document.ts.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureBytes, fixtures, modelBytes } from '@ocr-lab/golden';
import { configureOrt, ort, Session } from '@ocr-lab/ort';
import { Pdfium } from '@ocr-lab/pdfium';
import {
  OrtOCR,
  pageText,
  Vocab,
  type InTensor,
  type OcrMeta,
  type OcrSession,
  type Page,
} from '../src';

const require = createRequire(import.meta.url);
const fromPdfium = createRequire(require.resolve('@ocr-lab/pdfium'));
const fromOrt = createRequire(require.resolve('@ocr-lab/ort'));

/** The configs this harness runs (tools/reference/make_golden.py CONFIGS, OCR mode). */
export const OCR_CONFIGS: Record<string, { models: 'core' | 'cjk'; mode: 'ocr' }> = {
  ocr: { models: 'core', mode: 'ocr' },
  'ocr-cjk': { models: 'cjk', mode: 'ocr' },
};

const DPI = 200.0;
const MAX_PAGE_PIXELS = 100e6;

let pdfium: Promise<Pdfium> | undefined;
export function loadPdfium(): Promise<Pdfium> {
  pdfium ??= Pdfium.load(readFileSync(fromPdfium.resolve('@embedpdf/pdfium/pdfium.wasm')));
  return pdfium;
}

function adapt(s: Session): OcrSession {
  return {
    outputNames: s.outputNames,
    run: (feeds: Record<string, InTensor>) =>
      s.run(
        Object.fromEntries(
          Object.entries(feeds).map(([k, t]) => [k, new ort.Tensor(t.type, t.data, t.dims)]),
        ),
      ),
  };
}

const sessions = new Map<string, Promise<Session>>();
function session(name: string): Promise<Session> {
  let s = sessions.get(name);
  if (!s) {
    s = Session.create(name, modelBytes(name));
    sessions.set(name, s);
  }
  return s;
}

/** An OrtOCR for a model set, like indra_ocr.load(threads=1). */
let ortWasm: Uint8Array | undefined;

export async function loadOcr(models: 'core' | 'cjk'): Promise<OrtOCR> {
  ortWasm ??= readFileSync(fromOrt.resolve('onnxruntime-web/ort-wasm-simd-threaded.wasm'));
  configureOrt({ wasmBinary: ortWasm, numThreads: 1 });
  const meta = JSON.parse(new TextDecoder().decode(modelBytes('meta.json'))) as OcrMeta;
  const cjk = models === 'cjk';
  const [det, rec, order, orient, script, recCjk] = await Promise.all(
    ['det.onnx', 'rec.onnx', 'order.onnx', 'orient.onnx', 'script.onnx', 'rec_cjk.onnx'].map(
      (n, i) => (i < 4 || cjk ? session(n).then(adapt) : Promise.resolve(null)),
    ),
  );
  return new OrtOCR({ det: det!, rec: rec!, order, orient, script, recCjk }, meta, {
    vocab: Vocab.fromJson(meta.vocab),
    vocabCjk: cjk && meta.vocab_cjk ? Vocab.fromJson(meta.vocab_cjk) : null,
  });
}

/** A page as `indra-ocr --format json` writes it (minus file and timing values), like make_golden.final_page. */
export interface FinalPage {
  page: number;
  source: string;
  rotation: number;
  skew: number;
  note: string;
  lines: { box: number[]; text: string; conf: number }[];
  markdown: string | null;
  blocks: { label: string; bbox: number[]; text: string }[];
  text: string;
  timing_keys: string[];
}

export function finalPage(i: number, p: Page): FinalPage {
  return {
    page: i,
    source: p.source,
    rotation: p.rotation,
    skew: p.skew,
    note: p.note,
    lines: p.lines,
    markdown: p.markdown,
    blocks: p.blocks,
    text: pageText(p),
    timing_keys: Object.keys(p.timings).sort(),
  };
}

const errorPage = (e: unknown): Page => ({
  lines: [],
  timings: { total_ms: 0 },
  markdown: '',
  source: 'error',
  note: `${e instanceof Error ? e.name : 'Error'}: ${e instanceof Error ? e.message : String(e)}`,
  blocks: [],
  rotation: 0,
  skew: 0,
});

/** Converter.page_scale: the set dpi, lowered for pages past MAX_PAGE_PIXELS. */
export function pageScale(w: number, h: number): number {
  return Math.min(DPI / 72.0, (MAX_PAGE_PIXELS / Math.max(w * h, 1.0)) ** 0.5);
}

export interface DocResult {
  document: Record<string, unknown>;
  pages: FinalPage[];
  /** ms per page: render + the pipeline stages (OrtOCR.stageMs deltas). */
  stages: Record<string, number>[];
}

/** One fixture in mode=ocr (Converter.convert -> pdf_page, mode="ocr"). */
export async function ocrFixture(fixture: string, config: string, ocr: OrtOCR): Promise<DocResult> {
  const fx = fixtures().find((f) => f.name === fixture)!;
  const password = fx.password ?? null;
  const document: Record<string, unknown> = {
    fixture,
    config,
    options: OCR_CONFIGS[config],
    password,
    pdf_sha256: fx.sha256,
  };
  const pages: FinalPage[] = [];
  const stages: Record<string, number>[] = [];
  const doc = (await loadPdfium()).open(fixtureBytes(fixture), password);
  try {
    for (let i = 0; i < doc.pageCount; i++) {
      const before = { ...ocr.stageMs };
      const t: Record<string, number> = {};
      let out: Page;
      try {
        const page = doc.page(i);
        try {
          const [w, h] = page.size();
          let t0 = performance.now();
          const gray = page.renderGray(pageScale(w, h));
          t.render_ms = performance.now() - t0;
          out = await ocr.ocr(gray, true);
          out.timings = { ...t, ...out.timings };
          delete out.timings.total_ms;
          out.timings.total_ms = Object.values(out.timings).reduce((a, b) => a + b, 0);
          out.note = `mode=ocr; ${out.note}`;
        } finally {
          page.close();
        }
      } catch (e) {
        out = errorPage(e);
      }
      pages.push(finalPage(i, out));
      const st: Record<string, number> = { render: t.render_ms ?? 0 };
      for (const [k, v] of Object.entries(ocr.stageMs)) st[k] = v - (before[k] ?? 0);
      stages.push(st);
    }
  } finally {
    doc.close();
  }
  document.pages = pages.length;
  return { document, pages, stages };
}

/** Write `<out>/<fixture>/<config>/{document.json,page-<i>.json}` ({"final": ...} pages). */
export function writeResult(out: string, fixture: string, config: string, r: DocResult): void {
  const dir = join(out, fixture, config);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'document.json'), JSON.stringify(r.document, null, 1) + '\n');
  r.pages.forEach((p, i) =>
    writeFileSync(join(dir, `page-${i}.json`), JSON.stringify({ final: p }) + '\n'),
  );
}

/** The fixtures that have golden data for a config. */
export function fixturesFor(config: string): string[] {
  return fixtures()
    .filter((f) => f.configs.includes(config))
    .map((f) => f.name);
}
