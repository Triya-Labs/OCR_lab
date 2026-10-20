# Indra OCR in the browser: research findings (Stage 0)

**Verdict: feasible, and already proven for the hard parts.** All 11 Indra ONNX
models run in `onnxruntime-web` (WASM) with outputs that match native ONNX
Runtime (0 of 8,525 recognized token ids differ). PDFium compiled to WASM
renders pages pixel-identically to `pypdfium2`, the engine the Python package
uses, and returns the same text layer. The model is not the hard part. The real
work is porting about 2,300 lines of numpy/OpenCV glue (detection decoding,
line cropping, reading order, layout/markdown assembly, text-layer checks) from
Python to TypeScript.

Everything below was measured in this repo's cloud container (4 vCPU x86,
Node 22, Python 3.13). To reproduce: `lab/spikes/00-feasibility/run.sh`.

---

## 1. What Indra OCR actually is (from the source, not the marketing)

> Written for indra-ocr 0.3.1 + models v3.1 (S0). The lab now runs indra-ocr
> 1.1.2 + models v1.1.0: see [06-indra-1.1-upgrade.md](06-indra-1.1-upgrade.md)
> for what changed (four recognizers, language models, RTL and vertical pages).

Package `indra-ocr==0.3.1` (Apache-2.0), models `datalab-to/indra-ocr` tag
`v3.1` (HF commit `d7c839c8`, modified OpenRAIL-M). Python dependencies:
`numpy`, `opencv-python-headless`, `onnxruntime`, `pypdfium2`. There is no
PyTorch at inference time.

It is not one model. It is a **pipeline of small models plus a lot of
deterministic post-processing**:

| Stage | Model | Size | Params | Input | Output | Runs |
|---|---|---|---|---|---|---|
| Orientation | `orient.onnx` | 0.37 MB | 0.09 M | `[B,1,768,768]` ink map | `[B,4]` quarter-turn probs | OCR pages only |
| Line detection | `det.onnx` | 0.39 MB | 0.09 M | `[1,1,H,W]` ink map, long side 1024 (adaptive ≤2048), multiple of 32 | `[1,3,H/2,W/2]` core logit + top/bottom distance | every page |
| Script router | `script.onnx` | 0.19 MB | 0.05 M | `[B,1,32,W]` line crops + `widths` | `[B]` P(hanzi) | OCR'd lines, if CJK pack present |
| Recognizer (Latin, Cyrillic, Greek, Devanagari, Bengali) | `rec.onnx` | 4.98 MB | 1.24 M | `[B,1,32,W]` + `widths` | CTC greedy `ids`, `conf`, `lengths` (argmax **inside** the graph) | OCR'd lines |
| Recognizer (Chinese + Latin) | `rec_cjk.onnx` | 9.26 MB | 2.31 M | same | same | lines routed as hanzi |
| Reading order + layout | `order.onnx` | 2.97 MB | 0.73 M | `[1,N,16]` line features + mask | pairwise order `[N,N]`, block class `[N,10]`, same-block `[N,N]`, table heads `[3,N,N]` | every page |
| Math classifier | `mathcls.onnx` | 0.19 MB | 0.05 M | `[B,1,32,W]` | `[B]` | `--math` only |
| Math encoder | `math_enc.onnx` | 9.89 MB | 2.46 M | `[B,1,64,W]` | memory, mask | `--math` only |
| Math decoder init / step | `math_dec_*.onnx` | 9.8 MB | 2.4 M | KV-cached attention decoder, ≤320 tokens | logits `[B,652]` | `--math` only |
| | `meta.json` | 0.14 MB | | vocabularies, `det_long_side=1024`, `rec_height=32` | | |

- Core set (det, rec, order, orient, meta): **8.7 MB**. With CJK: **18.1 MB**
  (this is the "18 MB" in the announcement). Math adds **19.9 MB**.
- `mask.onnx` (CenterMask) is supported by the code but **not shipped** in v3.1.
- Every graph is **opset 17, FP32, standard ONNX ops** (Conv, HardSwish,
  LayerNormalization, MatMul, Softmax, Resize, DepthToSpace, ArgMax, …). There
  are no custom ops and no contrib-domain ops.

### Per-page flow (`mode="auto"`, the default)

```
PDF page ──pdfium──► text layer + 72-dpi render ──trust checks──┐
                                                                 │
   trusted (digital PDF)                       not trusted (scan / OCR layer / broken font map)
   ─────────────────────                       ──────────────────────────────────────────────────
   render 200 dpi                              render 200 dpi
   det.onnx → line boxes                       orient.onnx (turn ≥0.95 prob) → rot90
   assign each layer char to a line box        deskew (±5°, projection-profile search)
   OCR only lines with no chars (images)       det.onnx (+ second pass at higher res if text is tiny)
                                               crop lines (32 px high) → script.onnx → rec / rec_cjk
                                               CTC decode, drop lines < 0.5 conf
   └───────────────────────────────┬───────────────────────────────┘
                                   ▼
            split lines at wide gaps / column gutters
            order.onnx → reading order + block classes + same-block clustering
            table lines re-split into cells → order.onnx again
            PDF content order kept when coherent (text pages)
            blocks → Markdown (## headings, lists, HTML tables, de-hyphenation, CJK joins)
```

Post-processing needs only these OpenCV functions: `resize` (INTER_AREA /
INTER_LINEAR), `connectedComponentsWithStats`, `warpAffine` +
`getRotationMatrix2D`, and `imreadmulti` (images only). Everything else is
numpy. That set is small enough to hand-port to TypeScript; we do not need
opencv.js (~8–10 MB).

## 2. Spike results

### 2.1 Model parity: onnxruntime-web 1.30.0 (WASM EP) vs native onnxruntime 1.31.0

The exact tensors the Python pipeline fed each model on one OCR'd page (page 1
of an arXiv paper, `mode=ocr`, 69 lines in 8 recognizer batches) were replayed
through onnxruntime-web under Node.

| Model | Max abs diff vs native | Int64 token-id mismatches |
|---|---|---|
| orient | 3e-9 | — |
| det | 8.8e-5 | — |
| script | 9e-8 | — |
| rec | 2.6e-5 | **0 / 8,525** |
| order | 1.3e-5 | — |
| rec_cjk, mathcls, math_enc, math_dec_init, math_dec_step | load and run (synthetic inputs) | — |

### 2.2 Speed: models only, one fully OCR'd page (warm, medians)

| | orient | det | script | rec | order | **sum** |
|---|---|---|---|---|---|---|
| Native ORT, 1 thread | 15 | 59 | 13 | 358 | 2 | **447 ms** |
| Native ORT, 4 threads | 3 | 20 | 14 | 135 | 2 | **173 ms** |
| **WASM, 1 thread** | 48 | 143 | 83 | 902 | 9 | **1,184 ms** |
| **WASM, 4 threads** | 18 | 97 | 65 | 343 | 8 | **530 ms** |
| WASM, 4 concurrent single-thread workers (per page, each) | 46–83 | 149–203 | 168–226 | 1,245–1,386 | — | ≈1.75 s ⇒ **~2.3 pages/s** |

- (A second run gave WASM 4 threads 642 ms and native 4 threads 193 ms: expect ±20% between runs on shared vCPUs.)
- WASM is about **2.6–3.3× slower than native**, which is the usual range for
  SIMD-128 without FMA/AVX. It is still 3–5× faster than Tesseract-native per
  Indra's own benchmark table.
- The recognizer dominates (76% of model time). Batch width matters: one batch
  of 17 lines × 944 px cost more than all other batches together.
- `script.onnx` is disproportionately slow in WASM (83 ms vs 13 native). Skip it
  when the CJK pack is not installed, which the Python code already does when
  `rec_cjk.onnx` is absent.
- Page-parallel workers beat one multi-threaded session for throughput by about
  20% here, but give worse single-page latency. Both need to be configurable
  (§ architecture).

Reference pipeline end to end (Python, native, 1 thread, 6 pages):
**auto mode 140 ms/page** (text layer used, OCR only inside images); **OCR mode
770 ms/page**. Expected browser equivalents are ~0.3 s/page (digital) and
~1.3 s/page (scanned) on one worker, before optimization.

### 2.3 int8 quantization of the recognizer

Static QDQ int8 (per-channel, calibrated on the page's own line crops):
1.57 MB instead of 4.98 MB, and 99.89% character agreement with FP32. That figure
is optimistic because it uses calibration data.

| | FP32 | int8 |
|---|---|---|
| Native, 1 thread | 386 ms | **207 ms** (1.9× faster) |
| WASM, 1 thread | 902 ms | 834 ms (≈ same) |
| WASM, 4 threads | 343 ms | 604 ms (**slower**) |

**Decision:** ship FP32 to the browser. int8 helps native ORT but not the WASM
build. It stays a lab experiment for download size, and for WebGPU/WebNN later.

### 2.4 PDFium WASM (`@embedpdf/pdfium` 2.15.1) vs `pypdfium2` (PDFium 156.0.8076.0)

| Check | Result |
|---|---|
| Page 1 render, 200 dpi, grayscale (1700×2200) | **pixel-identical** (max diff 0) |
| Text page char count | 2,910 = 2,910 |
| Unicode per char | 2,910 / 2,910 identical |
| Char boxes | max diff 0.001 pt |
| Render time (WASM) | 26 ms |

Every pdfium function Indra's text-layer code calls is exported:
`FPDFText_*` (GetUnicode, GetCharAngle, GetCharBox), `FPDF_PageToDevice`,
`FPDFPage_CountObjects/GetObject`, `FPDFPageObj_GetType`,
`FPDFTextObj_GetTextRenderMode`, `FPDFFormObj_*`. The write-side APIs needed for a
**searchable-PDF export** are exported too (`FPDFPageObj_CreateTextObj`,
`FPDFText_SetText`, `FPDFTextObj_SetTextRenderMode`, `FPDFPage_GenerateContent`,
`FPDF_SaveAsCopy`).

Parity notes (confirmed in S2): Indra never initializes PDFium's form
environment, so AcroForm widgets are **not** drawn. Match that by rendering with
`FPDF_ANNOT | FPDF_GRAYSCALE` only, with no `FPDF_FFLDraw`. pypdfium2 sizes the
bitmap as `ceil(width_pt × scale)`. The render match also holds against PDFium
153.0.7999 (pypdfium2 5.13.0, the version pinned for the golden data).

### 2.5 Download sizes (gzip; brotli is ~10–15% smaller)

| Asset | Raw | Gzip | Notes |
|---|---|---|---|
| `ort-wasm-simd-threaded.wasm` (CPU) | 13.6 MB | 3.5 MB | under the 25 MiB static-asset file limit |
| `ort-wasm-simd-threaded.jsep.wasm` (WebGPU) | 27.0 MB | 6.4 MB | **over** the 25 MiB Workers/Pages file limit → must live in R2 |
| `pdfium.wasm` | 4.4 MB | 2.0 MB | |
| Core models (det, rec, order, orient, meta) | 8.7 MB | 7.9 MB | weights barely compress |
| CJK pack (script, rec_cjk) | 9.2 MB | 8.6 MB | optional |
| Math pack | 19.9 MB | ~18 MB | optional |
| **First "offline-ready" install (core)** | | **≈ 14 MB** | plus the app shell (< 1 MB) |

## 3. Licensing (blocking questions answered)

- **Code** (indra-ocr): Apache-2.0. Porting it to TS is allowed. Keep the
  copyright/NOTICE text and mark the files as modified.
- **Weights**: modified OpenRAIL-M. **Redistribution and hosting (our R2) is
  allowed** (§III.4) on these conditions:
  1. pass the paragraph-5 use restrictions on to users, in an enforceable form
     (the lab's terms page or about page must include them);
  2. ship a copy of the license and keep the attribution notices;
  3. give credit and a link to the original model (§7), without implying
     endorsement;
  4. mark any modified model files (e.g. a quantized `rec.int8.onnx`) as changed.
- Commercial restriction: free for personal/research use and for organizations
  under $20M revenue/funding. It cannot be used to compete with Datalab's API.
  **A lab/prototype is fine. If this ships inside a product, check the license
  first.**
- onnxruntime-web: MIT. `@embedpdf/pdfium`: MIT wrapper + PDFium Apache-2.0.

## 4. Feasibility risks still open (to settle during the build)

| Risk | Why it matters | Mitigation / test |
|---|---|---|
| Post-processing parity (Python → TS) | Banker's rounding (`round()`), `np.median` averaging, float32 vs float64, OpenCV INTER_AREA semantics, unstable argsort ties | Golden fixtures from the Python reference at **every stage**, not just the final markdown (Stage 2) |
| Mobile performance | Phones are 2–4× slower than this container | Budget: ≤ 4 s/scanned page on a mid-range phone. Measure on real devices (Stage 9) |
| iOS Safari | WASM memory limits, storage eviction for non-installed PWAs, threads only with cross-origin isolation | Single-thread fallback; `navigator.storage.persist()`; "install the app" prompt |
| WASM memory never shrinks | Huge scans (100 MP) → large buffers; rec batches of wide lines | Lower `MAX_PAGE_PIXELS` on low-memory devices; keep Indra's `max_area` batch cap; recycle workers after N pages |
| WebGPU | Unknown op coverage/perf for these small dynamic-shape graphs | Stage 9 experiment only; WASM stays the default |
| Upstream model updates | v3.1 → v4 may change I/O or meta | Pin HF revision + sha256 in a pack manifest. Re-run the parity suite before bumping |
