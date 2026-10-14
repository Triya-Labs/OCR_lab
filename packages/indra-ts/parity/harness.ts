// Node harness for the end-to-end parity runs: converts each fixture with the
// TypeScript Converter (document.ts) on packages/pdfium and onnxruntime-web
// (WASM, single-threaded), and writes documents and pages in the golden format
// (tools/reference/README.md), so tools/reference/compare.py or score.ts can
// score them. Every golden config is covered (the math ones since S9).

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureBytes, fixtures, modelBytes } from '@ocr-lab/golden';
import { configureOrt, ort, Session } from '@ocr-lab/ort';
import { Pdfium } from '@ocr-lab/pdfium';
import {
  Converter,
  InputError,
  MATH_FILES,
  MathReader,
  OrtOCR,
  pageText,
  Vocab,
  type InTensor,
  type MathMeta,
  type Mode,
  type OcrMeta,
  type OcrSession,
  type Page,
} from '../src';

const require = createRequire(import.meta.url);
const fromPdfium = createRequire(require.resolve('@ocr-lab/pdfium'));
const fromOrt = createRequire(require.resolve('@ocr-lab/ort'));

export interface Config {
  models: 'core' | 'cjk' | 'math';
  mode: Mode;
  furniture?: boolean;
  no_password?: boolean;
}

/** The configs this harness runs: tools/reference/make_golden.py CONFIGS. */
export const CONFIGS: Record<string, Config> = {
  auto: { models: 'core', mode: 'auto' },
  ocr: { models: 'core', mode: 'ocr' },
  text: { models: 'core', mode: 'text' },
  'auto-furniture': { models: 'core', mode: 'auto', furniture: true },
  'auto-cjk': { models: 'cjk', mode: 'auto' },
  'ocr-cjk': { models: 'cjk', mode: 'ocr' },
  'auto-nopass': { models: 'core', mode: 'auto', no_password: true },
  'auto-math': { models: 'math', mode: 'auto' },
  'ocr-math': { models: 'math', mode: 'ocr' },
};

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

let ortWasm: Uint8Array | undefined;

/** An OrtOCR for a model set, like indra_ocr.load(threads=1). */
export async function loadOcr(models: Config['models'], furniture = false): Promise<OrtOCR> {
  ortWasm ??= readFileSync(fromOrt.resolve('onnxruntime-web/ort-wasm-simd-threaded.wasm'));
  configureOrt({ wasmBinary: ortWasm, numThreads: 1 });
  const meta = JSON.parse(new TextDecoder().decode(modelBytes('meta.json'))) as OcrMeta;
  const cjk = models === 'cjk';
  const [det, rec, order, orient, script, recCjk] = await Promise.all(
    ['det.onnx', 'rec.onnx', 'order.onnx', 'orient.onnx', 'script.onnx', 'rec_cjk.onnx'].map(
      (n, i) => (i < 4 || cjk ? session(n).then(adapt) : Promise.resolve(null)),
    ),
  );
  return new OrtOCR(
    { det: det!, rec: rec!, order, orient, script, recCjk },
    meta,
    {
      vocab: Vocab.fromJson(meta.vocab),
      vocabCjk: cjk && meta.vocab_cjk ? Vocab.fromJson(meta.vocab_cjk) : null,
    },
    { furniture, math: models === 'math' ? await loadMath() : null },
  );
}

/** The math reader (the math pack: mathcls, math_enc, math_dec_init, math_dec_step, math_meta.json). */
export async function loadMath(): Promise<MathReader> {
  const [cls, enc, init, step] = await Promise.all(MATH_FILES.map((n) => session(n).then(adapt)));
  const meta = JSON.parse(new TextDecoder().decode(modelBytes('math_meta.json'))) as MathMeta;
  return new MathReader({ cls: cls!, enc: enc!, init: init!, step: step! }, meta);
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

export interface DocResult {
  document: Record<string, unknown>;
  pages: FinalPage[];
  /** Per page: indra-ocr's timings (render_ms, text_ms, orient_ms, ...) and the OrtOCR stage deltas (ms). */
  timings: Record<string, number>[];
  stages: Record<string, number>[];
}

/** One fixture under a config (Converter.convert, like make_golden.run_one). */
export async function runFixture(fixture: string, config: string, ocr: OrtOCR): Promise<DocResult> {
  const fx = fixtures().find((f) => f.name === fixture)!;
  const cfg = CONFIGS[config]!;
  const password = cfg.no_password ? null : (fx.password ?? null);
  const document: Record<string, unknown> = {
    fixture,
    config,
    options: { ...cfg },
    password,
    pdf_sha256: fx.sha256,
  };
  const conv = new Converter(ocr, { mode: cfg.mode });
  const pages: FinalPage[] = [];
  const timings: Record<string, number>[] = [];
  const stages: Record<string, number>[] = [];
  let before = { ...ocr.stageMs };
  try {
    for await (const [i, page] of conv.convert(await loadPdfium(), fixtureBytes(fixture), {
      name: fx.file,
      password,
    })) {
      pages.push(finalPage(i, page));
      timings.push({ ...page.timings });
      const st: Record<string, number> = {};
      for (const [k, v] of Object.entries(ocr.stageMs)) st[k] = v - (before[k] ?? 0);
      stages.push(st);
      before = { ...ocr.stageMs };
    }
  } catch (e) {
    if (!(e instanceof InputError)) throw e;
    document.error = { type: 'InputError', message: e.message };
  }
  document.pages = pages.length;
  return { document, pages, timings, stages };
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
