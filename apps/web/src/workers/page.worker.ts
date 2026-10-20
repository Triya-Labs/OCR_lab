// Page worker: runs Indra OCR (packages/indra-ts through IndraEngine) on the
// pages the pool gives it. PDFium, ONNX Runtime and the models come from the
// verified packs; each worker holds its own copy of the open document and one
// session per model (architecture §5). Cancellation is a SharedArrayBuffer flag
// the pool sets (read as the page enters each stage), or a message when the page
// is not cross-origin isolated.

import { wasmMemoryBytes } from './wasm-memory'; // first: tracks the WASM memories below
import * as Comlink from 'comlink';
import type { EngineOptions, PageProgress, PageResult } from '@ocr-lab/engine-api';
import { NgramLM, type MathMeta, type OcrMeta, type OcrSession } from '@ocr-lab/indra-ts';
import { configureOrt, ort, ortThreads, Session } from '@ocr-lab/ort';
import { Pdfium } from '@ocr-lab/pdfium';
import { createWorker, OEM, type Worker as TessWorker } from 'tesseract.js';
import { IndraEngine } from '../runtime/indra-engine';
import { fromTesseractJs, TesseractEngine } from '../runtime/tesseract-engine';
import {
  fetchBytes,
  modelUrl,
  RUNTIME_ORT,
  RUNTIME_PDFIUM,
  runtimeFileUrl,
  RUNTIME_TESSERACT,
  runtimeUrl,
} from '../runtime/pack-files';

export interface PageWorkerInit {
  /** Intra-op threads for ONNX Runtime (needs cross-origin isolation for > 1). */
  threads: number;
  /** Int32Array(1) over this: 1 = cancel the running page. */
  cancelFlag: SharedArrayBuffer | null;
}

export interface PageWorkerApi {
  init(cfg: PageWorkerInit): Promise<{ ms: number; threads: number }>;
  open(bytes: Uint8Array, password: string | null, options: EngineOptions): Promise<number>;
  process(index: number, onProgress: (p: PageProgress) => void): Promise<PageResult>;
  /** Message-based cancel (when there is no shared flag). */
  cancel(): void;
  /** WebAssembly linear memory this worker holds (PDFium + ONNX Runtime), in bytes. */
  memory(): number;
}

let pdfium: Pdfium | null = null;
let flag: Int32Array | null = null;
let cancelled = false;
let meta: OcrMeta | null = null;
const sessions = new Map<string, Promise<OcrSession>>();
/** Parsed language models (lm.npz, lm_<group>.npz), kept across engines like the sessions. */
const lms = new Map<string, Promise<NgramLM>>();
let engine: IndraEngine | TesseractEngine | null = null;
let tess: Promise<TessWorker> | null = null;

/**
 * One Tesseract worker per page worker (tesseract.js runs it as a nested worker),
 * every file from the Tesseract runtime pack: nothing comes from a CDN.
 */
function tesseract(): Promise<TessWorker> {
  const abs = (name: string) =>
    new URL(runtimeFileUrl(RUNTIME_TESSERACT, name), self.location.origin).href;
  tess ??= createWorker('eng', OEM.LSTM_ONLY, {
    workerPath: abs('worker.min.js'),
    corePath: abs('tesseract-core-simd-lstm.wasm.js'),
    langPath: abs('eng.traineddata.gz').replace(/\/eng\.traineddata\.gz$/, ''),
    gzip: true,
    cacheMethod: 'none',
    workerBlobURL: false,
  });
  return tess;
}
let engineKey = '';

function session(name: string): Promise<OcrSession> {
  let s = sessions.get(name);
  if (!s) {
    s = (async () => {
      const sess = await Session.create(name, await fetchBytes(modelUrl(name)));
      return {
        outputNames: sess.outputNames,
        run: (feeds, fetches) =>
          sess.run(
            Object.fromEntries(
              Object.entries(feeds).map(([k, t]) => [k, new ort.Tensor(t.type, t.data, t.dims)]),
            ),
            fetches,
          ),
      } satisfies OcrSession;
    })();
    sessions.set(name, s);
  }
  return s;
}

const packFile = (name: string) => fetchBytes(modelUrl(name));

function lm(name: string): Promise<NgramLM> {
  let m = lms.get(name);
  if (!m) {
    m = packFile(name).then((b) => NgramLM.fromNpz(b));
    m.catch(() => lms.delete(name));
    lms.set(name, m);
  }
  return m;
}

/** meta.json of the core pack (Indra only: Tesseract runs without the Indra packs). */
async function indraMeta(): Promise<OcrMeta> {
  meta ??= JSON.parse(new TextDecoder().decode(await fetchBytes(modelUrl('meta.json')))) as OcrMeta;
  return meta;
}

const mathMeta = async () =>
  JSON.parse(new TextDecoder().decode(await fetchBytes(modelUrl('math_meta.json')))) as MathMeta;

const api: PageWorkerApi = {
  async init(cfg) {
    const t0 = performance.now();
    flag = cfg.cancelFlag ? new Int32Array(cfg.cancelFlag) : null;
    pdfium ??= await Pdfium.load(await fetchBytes(runtimeUrl(RUNTIME_PDFIUM)));
    configureOrt({
      wasmBinary: await fetchBytes(runtimeUrl(RUNTIME_ORT)),
      numThreads: cfg.threads,
    });
    return { ms: performance.now() - t0, threads: ortThreads() };
  },

  async open(bytes, password, options) {
    if (!pdfium) throw new Error('page worker not initialized');
    // The engine depends on the model options; sessions are shared between engines.
    const key = JSON.stringify(options);
    if (!engine || key !== engineKey) {
      engine?.close();
      engine =
        options.engine === 'tesseract'
          ? new TesseractEngine(fromTesseractJs(await tesseract()), options)
          : await IndraEngine.create(
              { pdfium, session, meta: await indraMeta(), mathMeta, file: packFile, lm },
              options,
            );
      engineKey = key;
    }
    return engine.open(pdfium, bytes, password);
  },

  async process(index, onProgress) {
    if (!engine) throw new Error('no document open');
    cancelled = false;
    return engine.process(
      index,
      onProgress,
      () => cancelled || (!!flag && Atomics.load(flag, 0) === 1),
    );
  },

  cancel() {
    cancelled = true;
  },

  memory() {
    return wasmMemoryBytes();
  },
};

// For tests and diagnostics (Playwright reads it through worker.evaluate). ONNX
// Runtime's thread workers load this bundle too and share its memory: only an
// initialized page worker reports.
(self as unknown as { __wasmMemoryBytes: () => number }).__wasmMemoryBytes = () =>
  pdfium ? wasmMemoryBytes() : 0;

Comlink.expose(api);
