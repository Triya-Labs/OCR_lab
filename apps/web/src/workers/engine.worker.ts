// Engine worker: PDFium and ONNX Runtime from the verified runtime packs (served
// from the packs cache by the service worker, so it works offline). S3 scope:
// open and render PDFs, and prove every installed model loads and runs. The OCR
// pipeline itself (packages/indra-ts) plugs in here from S4 on.

import * as Comlink from 'comlink';
import { PACKS, packFileUrl } from '@ocr-lab/packs';
import { Pdfium, PdfiumError, type PdfDocument } from '@ocr-lab/pdfium';
import { configureOrt, ort, ortThreads, Session } from '@ocr-lab/ort';
import type {
  EngineApi,
  EngineInfo,
  ModelCheck,
  OpenResult,
  RenderedPage,
} from '../runtime/engine-api';

let pdfium: Pdfium | null = null;
let doc: PdfDocument | null = null;

function runtimeUrl(packId: string): string {
  const pack = PACKS.find((p) => p.id === packId);
  if (!pack) throw new Error(`unknown pack ${packId}`);
  return packFileUrl(pack, pack.files[0]!);
}

function modelUrl(name: string): string {
  for (const p of PACKS)
    for (const f of p.files) if (f.name === name && p.origin === 'r2') return packFileUrl(p, f);
  throw new Error(`unknown model ${name}`);
}

async function bytes(url: string): Promise<Uint8Array> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return new Uint8Array(await res.arrayBuffer());
}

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
    default:
      return line(32); // rec, rec_cjk, script, mathcls
  }
}

const api: EngineApi = {
  async init(): Promise<EngineInfo> {
    let t = performance.now();
    pdfium ??= await Pdfium.load(await bytes(runtimeUrl('runtime-pdfium@2.15.1')));
    const pdfiumMs = performance.now() - t;
    t = performance.now();
    configureOrt({ wasmBinary: await bytes(runtimeUrl('runtime-ort@1.30.0')), numThreads: 1 });
    return {
      pdfiumMs,
      ortMs: performance.now() - t,
      ortThreads: ortThreads(),
      crossOriginIsolated: self.crossOriginIsolated,
    };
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
};

Comlink.expose(api);
