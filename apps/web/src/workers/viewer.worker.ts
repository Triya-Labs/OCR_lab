// Viewer worker: PDFium (and ONNX Runtime for the model check, loaded then) from
// the verified runtime packs (served from the packs cache by the service worker,
// so it works offline). It opens and
// renders PDFs for display (pages and thumbnails stay responsive while OCR runs)
// and proves every installed model loads and runs. OCR itself runs in the
// page-worker pool (page.worker.ts, runtime/ocr.ts).

import * as Comlink from 'comlink';
import { Pdfium, PdfiumError, type PdfDocument } from '@ocr-lab/pdfium';
import { configureOrt, ort, Session } from '@ocr-lab/ort';
import { searchablePdf } from '@ocr-lab/formats/searchable';
import type {
  ViewerApi,
  EngineInfo,
  ModelCheck,
  OpenResult,
  RenderedPage,
} from '../runtime/viewer-api';
import {
  fetchBytes as bytes,
  modelUrl,
  RUNTIME_ORT,
  RUNTIME_PDFIUM,
  runtimeUrl,
} from '../runtime/pack-files';

let pdfium: Pdfium | null = null;
/** ONNX Runtime, only for the model check (it needs the Indra runtime pack). */
let ortReady: Promise<void> | null = null;
let doc: PdfDocument | null = null;

/** A small input per model, shaped as indra-ocr feeds it, to prove the session runs. */
function probeFeeds(model: string): Record<string, ort.Tensor> {
  const f = (dims: number[]) =>
    new ort.Tensor('float32', new Float32Array(dims.reduce((a, b) => a * b, 1)), dims);
  const line = (h: number) => ({
    x: f([2, 1, h, 64]),
    widths: new ort.Tensor('int64', BigInt64Array.from([64n, 48n]), [2]),
  });
  switch (model) {
    case 'det.onnx':
      return { x: f([1, 1, 64, 64]) };
    case 'orient.onnx':
      return { x: f([1, 1, 768, 768]) };
    case 'order.onnx':
      return {
        feats: f([1, 3, 16]),
        mask: new ort.Tensor('bool', Uint8Array.from([1, 1, 1]), [1, 3]),
      };
    case 'math_enc.onnx':
      return line(64);
    case 'rec.onnx':
      return line(96); // a tall window: the line and the page around it (meta.rec_window 3)
    default:
      return line(32); // rec_cjk, rec_rtl, rec_world, script, mathcls
  }
}

const api: ViewerApi = {
  async init(): Promise<EngineInfo> {
    const t = performance.now();
    pdfium ??= await Pdfium.load(await bytes(runtimeUrl(RUNTIME_PDFIUM)));
    return { pdfiumMs: performance.now() - t, crossOriginIsolated: self.crossOriginIsolated };
  },

  async open(data: Uint8Array, password?: string): Promise<OpenResult> {
    if (!pdfium) throw new Error('engine not initialized');
    doc?.close();
    doc = null;
    try {
      doc = pdfium.open(data, password);
    } catch (e) {
      if (e instanceof PdfiumError) return { ok: false, code: e.code, message: e.message };
      throw e;
    }
    const sizes: [number, number][] = [];
    for (let i = 0; i < doc.pageCount; i++) {
      const p = doc.page(i);
      sizes.push(p.size());
      p.close();
    }
    return { ok: true, pageCount: doc.pageCount, sizes };
  },

  async render(index: number, scale: number): Promise<RenderedPage> {
    if (!doc) throw new Error('no document open');
    const t = performance.now();
    const page = doc.page(index);
    try {
      const g = page.renderGray(scale);
      const rgba = new Uint8ClampedArray(g.width * g.height * 4);
      for (let i = 0, j = 0; i < g.data.length; i++, j += 4) {
        const v = g.data[i]!;
        rgba[j] = v;
        rgba[j + 1] = v;
        rgba[j + 2] = v;
        rgba[j + 3] = 255;
      }
      const out = { index, width: g.width, height: g.height, rgba, ms: performance.now() - t };
      return Comlink.transfer(out, [rgba.buffer]);
    } finally {
      page.close();
    }
  },

  async checkModels(files: string[]): Promise<ModelCheck[]> {
    await (ortReady ??= bytes(runtimeUrl(RUNTIME_ORT)).then((wasmBinary) =>
      configureOrt({ wasmBinary, numThreads: 1 }),
    ));
    const out: ModelCheck[] = [];
    for (const name of files) {
      const t0 = performance.now();
      try {
        const sess = await Session.create(name, await bytes(modelUrl(name)));
        const loadMs = performance.now() - t0;
        const t1 = performance.now();
        const res = await sess.run(probeFeeds(name));
        const runMs = performance.now() - t1;
        out.push({
          model: name,
          ok: true,
          loadMs,
          runMs,
          outputs: Object.entries(res)
            .map(([k, v]) => `${k}[${v.dims.join('x')}]`)
            .join(' '),
        });
        await sess.release();
      } catch (e) {
        out.push({
          model: name,
          ok: false,
          loadMs: performance.now() - t0,
          runMs: 0,
          outputs: '',
          error: String(e),
        });
      }
    }
    return out;
  },

  async searchablePdf(data, password, pages) {
    if (!pdfium) throw new Error('engine not initialized');
    const copy = pdfium.open(data, password);
    try {
      const out = searchablePdf(copy, pages);
      return Comlink.transfer(out, [out.pdf.buffer]);
    } finally {
      copy.close();
    }
  },
};

Comlink.expose(api);
