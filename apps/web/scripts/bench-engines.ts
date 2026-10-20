// The engine benchmark (S10): every engine of the lab on the same pages, in
// Node on the browser builds (onnxruntime-web and PDFium WASM, tesseract.js 7),
// scored against ground truth with engine-api's metrics (CER and WER in reading
// order, word F1 in any order).
//
//   pnpm bench:engines [--out lab/bench/s10-engines.json] [--dir <folder>]
//
// Ground truth for the fixtures: the text layer of the digital PDF each page
// was made from (the scans are rasters of the digital fixtures; see
// tools/fixtures/make_fixtures.py). --dir adds local documents: <name>.pdf with
// <name>.txt beside it (its pages separated by a form feed, \f), e.g. a subset
// of a public benchmark converted to PDF. Nothing leaves the machine.

import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { createWorker, OEM } from 'tesseract.js';
import {
  cer,
  DEFAULT_OPTIONS,
  SCRIPT_GROUPS,
  pageText,
  wer,
  wordF1,
  type EngineOptions,
  type PageResult,
} from '@ocr-lab/engine-api';
import { fixtureBytes, modelBytes, REPO } from '@ocr-lab/golden';
import type { MathMeta, OcrMeta, OcrSession } from '@ocr-lab/indra-ts';
import { configureOrt, ort, Session } from '@ocr-lab/ort';
import { Pdfium, type PdfDocument } from '@ocr-lab/pdfium';
import { IndraEngine } from '../src/runtime/indra-engine';
import { fromTesseractJs, TesseractEngine } from '../src/runtime/tesseract-engine';

const { values } = parseArgs({
  options: {
    out: { type: 'string', default: resolve(REPO, 'lab/bench/s10-engines.json') },
    dir: { type: 'string' },
  },
});

const require = createRequire(import.meta.url);
const fromOrt = createRequire(require.resolve('@ocr-lab/ort'));
const fromPdfium = createRequire(require.resolve('@ocr-lab/pdfium'));
configureOrt({
  wasmBinary: readFileSync(fromOrt.resolve('onnxruntime-web/ort-wasm-simd-threaded.wasm')),
  numThreads: 1,
});
const pdfium = await Pdfium.load(readFileSync(fromPdfium.resolve('@embedpdf/pdfium/pdfium.wasm')));

/** A page and its ground truth. */
interface Case {
  name: string;
  bytes: Uint8Array;
  page: number;
  truth: string;
}

/** The text layer of a page (PDFium's characters; layout whitespace is normalized when scoring). */
function textLayer(doc: PdfDocument, i: number): string {
  const page = doc.page(i);
  const tp = page.textPage();
  try {
    let s = '';
    for (let k = 0; k < tp.count(); k++) s += String.fromCodePoint(tp.unicode(k));
    return s;
  } finally {
    page.close();
  }
}

function truthOf(fixture: string, page: number): string {
  const doc = pdfium.open(fixtureBytes(fixture));
  try {
    return textLayer(doc, page);
  } finally {
    doc.close();
  }
}

// [fixture, page, ground-truth fixture, its page]
const FIXTURE_CASES: [string, number, string, number][] = [
  ['digital-article', 0, 'digital-article', 0],
  ['digital-two-column', 0, 'digital-two-column', 0],
  ['digital-two-column', 1, 'digital-two-column', 1],
  ['digital-tables', 0, 'digital-tables', 0],
  ['multipage-mixed', 0, 'multipage-mixed', 0],
  ['multipage-mixed', 2, 'multipage-mixed', 2],
  ['scan-article', 0, 'digital-article', 0],
  ['scan-rot180', 0, 'digital-article', 0],
  ['scan-skew', 0, 'digital-article', 0],
  ['ocr-layer', 0, 'digital-article', 0],
  ['broken-font-map', 0, 'digital-article', 0],
  ['scan-rot90', 0, 'digital-tables', 0],
  ['multipage-mixed', 1, 'digital-two-column', 0],
];

const cases: Case[] = FIXTURE_CASES.map(([fx, page, gt, gtPage]) => ({
  name: `${fx}/p${page}`,
  bytes: fixtureBytes(fx),
  page,
  truth: truthOf(gt, gtPage),
}));
if (values.dir)
  for (const f of readdirSync(values.dir)
    .filter((n) => n.toLowerCase().endsWith('.pdf'))
    .sort()) {
    const stem = f.replace(/\.pdf$/i, '');
    const truth = readFileSync(join(values.dir, `${stem}.txt`), 'utf8').split('\f');
    truth.forEach((t, page) =>
      cases.push({
        name: `${stem}/p${page}`,
        bytes: new Uint8Array(readFileSync(join(values.dir!, f))),
        page,
        truth: t,
      }),
    );
  }

// The engines.
const session = async (name: string): Promise<OcrSession> => {
  const s = await Session.create(name, modelBytes(name));
  return {
    outputNames: s.outputNames,
    run: (feeds, fetches) =>
      s.run(
        Object.fromEntries(
          Object.entries(feeds).map(([k, t]) => [k, new ort.Tensor(t.type, t.data, t.dims)]),
        ),
        fetches,
      ),
  };
};
const meta = JSON.parse(new TextDecoder().decode(modelBytes('meta.json'))) as OcrMeta;
const mathMeta = async () =>
  JSON.parse(new TextDecoder().decode(modelBytes('math_meta.json'))) as MathMeta;
const file = async (name: string) => modelBytes(name);
// Indra as indra-ocr's default download runs it: every script recognizer loaded.
const INDRA = { ...DEFAULT_OPTIONS, scripts: [...SCRIPT_GROUPS] };
const langPath = dirname(
  require.resolve('@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz'),
);
const tess = await createWorker('eng', OEM.LSTM_ONLY, {
  langPath,
  cacheMethod: 'none',
  gzip: true,
});

interface Engine {
  open(p: Pdfium, bytes: Uint8Array, password: string | null): number;
  process(i: number, onProgress: () => void): Promise<PageResult>;
  close(): void;
}
const ENGINES: { id: string; make: () => Promise<Engine> }[] = [
  {
    id: 'indra (auto)',
    make: () =>
      IndraEngine.create({ pdfium, session, meta, mathMeta, file }, { ...INDRA, mode: 'auto' }),
  },
  {
    id: 'indra (ocr)',
    make: () =>
      IndraEngine.create({ pdfium, session, meta, mathMeta, file }, { ...INDRA, mode: 'ocr' }),
  },
  {
    id: 'tesseract',
    make: async () =>
      new TesseractEngine(fromTesseractJs(tess), {
        ...DEFAULT_OPTIONS,
        engine: 'tesseract',
      } as EngineOptions),
  },
];

interface Row {
  case: string;
  engine: string;
  source: string;
  cer: number;
  wer: number;
  wordF1: number;
  ms: number;
}
const rows: Row[] = [];
for (const e of ENGINES) {
  const engine = await e.make();
  for (const c of cases) {
    engine.open(pdfium, c.bytes, null);
    await engine.process(c.page, () => {}); // warm-up (sessions, first-page allocations)
    const t0 = performance.now();
    const r = await engine.process(c.page, () => {});
    const ms = performance.now() - t0;
    const text = pageText(r);
    rows.push({
      case: c.name,
      engine: e.id,
      source: r.source,
      cer: cer(c.truth, text),
      wer: wer(c.truth, text),
      wordF1: wordF1(c.truth, text),
      ms,
    });
    process.stdout.write('.');
  }
  engine.close();
}
await tess.terminate();

const pct = (v: number) => (100 * v).toFixed(1);
const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2]! : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2;
};
console.log('\n\n| page | engine | source | CER % | WER % | word F1 | ms |');
console.log('|---|---|---|--:|--:|--:|--:|');
for (const r of rows)
  console.log(
    `| ${r.case} | ${r.engine} | ${r.source} | ${pct(r.cer)} | ${pct(r.wer)} | ${r.wordF1.toFixed(3)} | ${Math.round(r.ms)} |`,
  );
console.log('\n| engine | median CER % | mean CER % | median WER % | mean word F1 | median ms |');
console.log('|---|--:|--:|--:|--:|--:|');
for (const e of ENGINES) {
  const rs = rows.filter((r) => r.engine === e.id);
  console.log(
    `| ${e.id} | ${pct(median(rs.map((r) => r.cer)))} | ${pct(rs.reduce((s, r) => s + r.cer, 0) / rs.length)} | ${pct(median(rs.map((r) => r.wer)))} | ${(rs.reduce((s, r) => s + r.wordF1, 0) / rs.length).toFixed(3)} | ${Math.round(median(rs.map((r) => r.ms)))} |`,
  );
}
writeFileSync(
  values.out!,
  JSON.stringify(
    {
      generator: 'apps/web/scripts/bench-engines.ts',
      date: new Date().toISOString().slice(0, 10),
      runtime: `node ${process.version}, onnxruntime-web 1.30.0 (wasm, 1 thread), tesseract.js 7.0.0`,
      cases: cases.map((c) => basename(c.name)),
      rows,
    },
    null,
    1,
  ) + '\n',
);
console.log(`\nwrote ${values.out}`);
