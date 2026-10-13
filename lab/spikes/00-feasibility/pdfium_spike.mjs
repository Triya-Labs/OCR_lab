// Render page 0 grayscale at 200 dpi and dump text-layer chars with PDFium WASM,
// for a diff against pypdfium2 (the engine Indra's Python pipeline uses).
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(process.argv[2] + '/');
const { init } = await import(require.resolve('@embedpdf/pdfium'));
const [, , , pdfPath, outDir] = process.argv;
const wasmBinary = fs.readFileSync(require.resolve('@embedpdf/pdfium/pdfium.wasm'));
const P = await init({ wasmBinary });
P.PDFiumExt_Init();
const m = P.pdfium;
const bytes = fs.readFileSync(pdfPath);
const buf = m.wasmExports.malloc(bytes.length);
m.HEAPU8.set(bytes, buf);
const t0 = performance.now();
const doc = P.FPDF_LoadMemDocument(buf, bytes.length, '');
const page = P.FPDF_LoadPage(doc, 0);
const W = P.FPDF_GetPageWidthF(page), H = P.FPDF_GetPageHeightF(page);
const k = 200 / 72, w = Math.round(W * k), h = Math.round(H * k);
const bmp = P.FPDFBitmap_CreateEx(w, h, 1 /* FPDFBitmap_Gray */, 0, 0);
P.FPDFBitmap_FillRect(bmp, 0, 0, w, h, 0xffffffff);
const tr0 = performance.now();
P.FPDF_RenderPageBitmap(bmp, page, 0, 0, w, h, 0, 0x01 /* FPDF_ANNOT */ | 0x08 /* FPDF_GRAYSCALE */);
const renderMs = performance.now() - tr0;
const stride = P.FPDFBitmap_GetStride(bmp), ptr = P.FPDFBitmap_GetBuffer(bmp);
const gray = new Uint8Array(w * h);
for (let y = 0; y < h; y++) gray.set(m.HEAPU8.subarray(ptr + y * stride, ptr + y * stride + w), y * w);
fs.writeFileSync(`${outDir}/wasm_page0_${w}x${h}.gray`, gray);
const tp = P.FPDFText_LoadPage(page);
const n = P.FPDFText_CountChars(tp);
const d = m.wasmExports.malloc(32);
const chars = [];
for (let i = 0; i < n; i++) {
  const u = P.FPDFText_GetUnicode(tp, i);
  P.FPDFText_GetCharBox(tp, i, d, d + 8, d + 16, d + 24);
  chars.push([u, P.FPDFText_GetCharAngle(tp, i), ...[0, 8, 16, 24].map(o => +m.getValue(d + o, 'double').toFixed(3))]);
}
fs.writeFileSync(`${outDir}/wasm_chars.json`, JSON.stringify(chars));
console.log({ pageW: W, pageH: H, w, h, renderMs: +renderMs.toFixed(1), totalMs: +(performance.now() - t0).toFixed(1), chars: n });
