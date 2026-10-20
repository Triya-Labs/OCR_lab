# Benchmarks

`pnpm bench --config <ocr|auto|...>` writes `<config>-node-wasm1.json`;
`tools/reference/.venv/bin/python -I lab/bench/python_ref.py --mode <ocr|auto>`
writes `<mode>-python-native.json` (same pages, same machine).

## S4: OCR path, Node + onnxruntime-web (WASM, 1 thread)

`pnpm bench` (`packages/indra-ts/parity/bench.ts`) runs `mode=ocr` over the 27
fixture pages with the core models: one warm-up per document, then 3 runs; per
page the median of each stage. `lab/bench/python_ref.py` times the pinned Python
indra-ocr 0.3.1 (native onnxruntime 1.30.0, 1 thread) on the same pages and the
same machine. Raw data: `ocr-node-wasm1.json`, `ocr-python-native.json`.

Machine: cloud sandbox VM, Intel Xeon @ 2.80 GHz (4 vCPU, AVX-512), Node
22.22.0, onnxruntime-web 1.30.0 SIMD (single-threaded), Python 3.13.16. Both
outputs are the same pages (the parity run scores every page 1.0).

Columns are indra-ocr's own timing keys (ms): `upright` is `orient_ms`
(orientation model + deskew), `order` is the assembly (splits, reading order,
markdown).

| page | render | upright | det | rec | order | **total TS** | total Python | ratio |
|---|--:|--:|--:|--:|--:|--:|--:|--:|
| digital-article/p0 | 9 | 680 | 290 | 683 | 9 | **1672** | 454 | 3.7x |
| digital-two-column/p0 | 8 | 634 | 276 | 787 | 14 | **1719** | 563 | 3.1x |
| digital-two-column/p1 | 5 | 671 | 281 | 347 | 6 | **1311** | 325 | 4.0x |
| digital-tables/p0 | 6 | 676 | 312 | 317 | 10 | **1320** | 267 | 4.9x |
| digital-rotated/p0 | 4 | 640 | 259 | 214 | 3 | **1121** | 221 | 5.1x |
| digital-rotated/p1 | 3 | 674 | 267 | 116 | 2 | **1062** | 183 | 5.8x |
| digital-rotated/p2 | 2 | 141 | 274 | 0 | 0 | **418** | 113 | 3.7x |
| digital-cropbox/p0 | 3 | 685 | 298 | 125 | 3 | **1113** | 186 | 6.0x |
| digital-multiscript/p0 | 5 | 676 | 289 | 135 | 4 | **1109** | 192 | 5.8x |
| scan-article/p0 | 81 | 665 | 281 | 722 | 8 | **1756** | 487 | 3.6x |
| scan-rot180/p0 | 80 | 680 | 277 | 681 | 7 | **1725** | 476 | 3.6x |
| scan-rot90/p0 | 80 | 682 | 277 | 320 | 10 | **1368** | 306 | 4.5x |
| scan-skew/p0 | 82 | 785 | 277 | 718 | 9 | **1872** | 481 | 3.9x |
| scan-tiny-text/p0 | 129 | 667 | 1032 | 1465 | 6 | **3299** | 1124 | 2.9x |
| scan-multiscript/p0 | 78 | 653 | 268 | 111 | 3 | **1113** | 211 | 5.3x |
| scan-chinese/p0 | 79 | 661 | 274 | 129 | 3 | **1147** | 231 | 5.0x |
| ocr-layer/p0 | 83 | 678 | 274 | 741 | 8 | **1783** | 463 | 3.9x |
| broken-font-map/p0 | 86 | 662 | 281 | 704 | 7 | **1740** | 470 | 3.7x |
| hybrid-image-text/p0 | 14 | 680 | 281 | 286 | 4 | **1265** | 267 | 4.7x |
| blank-and-image/p0 | 2 | 148 | 267 | 0 | 0 | **417** | 128 | 3.3x |
| blank-and-image/p1 | 21 | 653 | 277 | 0 | 0 | **951** | 157 | 6.1x |
| form/p0 | 3 | 151 | 271 | 39 | 2 | **466** | 152 | 3.1x |
| huge-page/p0 | 107 | 1975 | 1023 | 69 | 2 | **3176** | 444 | 7.2x |
| math/p0 | 4 | 657 | 272 | 100 | 3 | **1037** | 172 | 6.0x |
| multipage-mixed/p0 | 9 | 726 | 287 | 792 | 7 | **1821** | 403 | 4.5x |
| multipage-mixed/p1 | 83 | 695 | 286 | 897 | 14 | **1976** | 531 | 3.7x |
| multipage-mixed/p2 | 6 | 697 | 289 | 323 | 11 | **1326** | 245 | 5.4x |
| **all 27 pages** | 1071 | 17992 | 9042 | 10821 | 156 | **39082** | 9253 | 4.2x |

### Where the TypeScript time goes

| stage | ms, all pages | ms/page | share |
|---|--:|--:|--:|
| `skew_estimate` | 14554 | 539 | 37% |
| `rec_run` | 10420 | 386 | 27% |
| `det_run` | 4751 | 176 | 12% |
| `det_pre` | 2247 | 83 | 6% |
| `det_post` | 2044 | 76 | 5% |
| `orient_pre` | 1799 | 67 | 5% |
| `orient_run` | 1477 | 55 | 4% |
| `render` | 1071 | 40 | 3% |
| `rec_crop` | 381 | 14 | 1% |
| `assemble` | 156 | 6 | 0% |
| `skew_rotate` | 139 | 5 | 0% |
| `order_run` (in `assemble`) | 99 | 3.6 | |
| `rot90` | 22 | 1 | 0% |
| `rec_post` | 20 | 1 | 0% |
| `order_decode` (in `assemble`) | 11 | 0.4 | |
| `order_feats` (in `assemble`) | 5 | 0.2 | |

### Reading

- **4.2x the native Python time overall** (39.1 s vs 9.3 s for 27 pages). The
  median scanned page takes 1.74 s (Python 0.47 s): over the 1.5 s budget of
  architecture §10 by about 0.25 s.
- **Deskew estimation is 37% of it** (539 ms/page; Python’s whole `orient_ms`, model included, is ~45 ms): 32
  float32 bilinear warps of the 800 px thumbnail plus pairwise row sums, in
  scalar JS (~25 ns per pixel) against OpenCV's 16-lane AVX-512 kernel. It has to
  stay bit-exact (the angle decides the deskew), so the fix is a WASM SIMD
  kernel with the same per-lane arithmetic, not a different algorithm. That
  alone would bring the scanned median under budget. Buffer reuse made no
  measurable difference; the arithmetic is the cost.
- **Model runs** (`rec_run` 386 ms/page, `det_run` 176, `orient_run` 55) are
  onnxruntime-web's WASM kernels on one thread. Threads (cross-origin isolated,
  already on) and the S6 worker pool (pages in parallel) are the levers here;
  WebGPU and int8 models are S9 experiments.
- **Pre/post-processing in JS** (`det_pre` 83, `det_post` 76, `orient_pre` 67
  ms/page): INTER_AREA resizes of the full page (three per page: detector,
  orientation, deskew thumbnails), numpy's float32 exp for the detector map and
  connected components. Candidates for the same WASM treatment, or for sharing
  one downscale.
- Reading order and markdown (`assemble`, 6 ms/page) are negligible.
- Under Vitest the same code is slower (module transform; see port map §7):
  benchmark with `pnpm bench`, which runs the TypeScript directly in Node.

## S5: auto mode (text layer where sound, OCR elsewhere)

Same setup, `mode=auto` over the 28 pages that have an `auto` golden config
(`pnpm bench --config auto`, `python_ref.py --mode auto`). Raw data:
`auto-node-wasm1.json`, `auto-python-native.json`. `text` is the text-layer
read and its checks (72-dpi render, ink check); pages without `upright` time
were read from their text layer.

| page | render | text | upright | det | rec | order | **total TS** | total Python | ratio |
|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| digital-article/p0 | 13 | 18 | 0 | 297 | 0 | 8 | **335** | 117 | 2.9x |
| digital-two-column/p0 | 8 | 13 | 0 | 277 | 0 | 10 | **308** | 117 | 2.6x |
| digital-two-column/p1 | 5 | 5 | 0 | 334 | 0 | 7 | **351** | 108 | 3.2x |
| digital-tables/p0 | 6 | 5 | 0 | 324 | 0 | 11 | **346** | 108 | 3.2x |
| digital-rotated/p0 | 4 | 3 | 700 | 261 | 247 | 4 | **1219** | 287 | 4.2x |
| digital-rotated/p1 | 4 | 3 | 0 | 376 | 0 | 3 | **386** | 93 | 4.1x |
| digital-rotated/p2 | 2 | 2 | 195 | 267 | 0 | 0 | **466** | 93 | 5.0x |
| digital-cropbox/p0 | 2 | 3 | 0 | 312 | 0 | 2 | **319** | 93 | 3.4x |
| digital-multiscript/p0 | 5 | 5 | 0 | 292 | 0 | 4 | **305** | 95 | 3.2x |
| scan-article/p0 | 79 | 28 | 652 | 307 | 713 | 6 | **1785** | 512 | 3.5x |
| scan-rot180/p0 | 82 | 30 | 686 | 280 | 717 | 8 | **1803** | 490 | 3.7x |
| scan-rot90/p0 | 89 | 30 | 905 | 366 | 404 | 10 | **1803** | 316 | 5.7x |
| scan-skew/p0 | 92 | 40 | 853 | 283 | 775 | 6 | **2048** | 484 | 4.2x |
| scan-tiny-text/p0 | 108 | 70 | 729 | 1117 | 1675 | 5 | **3704** | 1180 | 3.1x |
| scan-multiscript/p0 | 79 | 27 | 774 | 293 | 117 | 2 | **1293** | 237 | 5.5x |
| scan-chinese/p0 | 85 | 28 | 660 | 283 | 119 | 3 | **1178** | 319 | 3.7x |
| ocr-layer/p0 | 100 | 28 | 679 | 282 | 889 | 6 | **1983** | 489 | 4.1x |
| broken-font-map/p0 | 106 | 36 | 662 | 328 | 759 | 6 | **1896** | 562 | 3.4x |
| hybrid-image-text/p0 | 13 | 7 | 0 | 264 | 35 | 3 | **323** | 152 | 2.1x |
| blank-and-image/p0 | 2 | 0 | 138 | 253 | 0 | 0 | **393** | 120 | 3.3x |
| blank-and-image/p1 | 21 | 6 | 625 | 258 | 0 | 0 | **909** | 149 | 6.1x |
| encrypted/p0 | 8 | 11 | 0 | 269 | 0 | 5 | **294** | 115 | 2.6x |
| form/p0 | 3 | 2 | 0 | 256 | 0 | 2 | **262** | 80 | 3.3x |
| huge-page/p0 | 178 | 14 | 0 | 1326 | 0 | 2 | **1521** | 229 | 6.7x |
| math/p0 | 3 | 3 | 0 | 305 | 0 | 3 | **314** | 87 | 3.6x |
| multipage-mixed/p0 | 8 | 11 | 0 | 271 | 0 | 6 | **296** | 95 | 3.1x |
| multipage-mixed/p1 | 103 | 29 | 692 | 272 | 887 | 9 | **1992** | 574 | 3.5x |
| multipage-mixed/p2 | 5 | 5 | 0 | 303 | 0 | 9 | **323** | 91 | 3.5x |
| **all 28 pages** | 1212 | 461 | 8949 | 10054 | 7336 | 142 | **28155** | 7395 | 3.8x |

### Reading

- **Text-layer pages meet the 400 ms digital-page budget** (architecture §10):
  median 321 ms over the 14 pages read from their text layer (Python 102 ms).
  The detector is almost all of it (~280 ms: `det_run` plus the full-page
  INTER_AREA resize and decoding); reading and checking the text layer takes
  ~5–15 ms. `huge-page` (100 MP, read from its text layer) is the exception at
  1.5 s, the resize of the 100 MP render being most of its detector time.
- OCR pages in auto mode cost what they cost in ocr mode (median 1.79 s, Python
  0.40 s), plus the ~30 ms text-layer check that rejected their layer.
- Overall 28.2 s for 28 pages, 3.8x the native Python time (7.4 s).


## S6: the page-worker pool in the browser

`BENCH=1 pnpm exec playwright test e2e/bench.spec.ts` (after `pnpm build`)
runs the 30-page pool test document (`e2e/long-doc.ts`: 24 text-layer pages and
6 scanned/hybrid ones, a slow scan first) in auto mode, in the sandbox's
Chromium (Playwright 1.56.1), under five pool shapes set with
`?workers=N&threads=M`. Wall time is the median of two warm runs; the cold run
also creates the workers and loads the sessions. Raw data: `s6-browser.json`.
Same 4-vCPU VM as above.

| workers × ORT threads | wall (warm) | pages/s | text-layer page (median) | OCR page (median) | cold run |
|---|--:|--:|--:|--:|--:|
| 1 × 1 | 17.2 s | 1.7 | 279 ms | 2.30 s | 16.9 s |
| 1 × 2 | 13.4 s | 2.2 | 227 ms | 1.75 s | 14.7 s |
| 2 × 1 | 9.9 s | 3.0 | 306 ms | 2.34 s | 9.5 s |
| **2 × 2 (architecture §5 default here)** | **8.7 s** | **3.4** | 258 ms | 2.08 s | 10.2 s |
| 4 × 1 | 5.0 s | 6.0 | 345 ms | 2.71 s | 8.6 s |

### Reading

- **The browser matches Node.** One worker with one thread takes 17.2 s against
  16.0 s for the same pages in Node (`auto-node-wasm1.json`): page workers,
  Comlink and the packs add about 7%.
- **Pages in parallel beat threads per page**, as the S0 research found: 4
  single-threaded workers finish in 5.0 s, 1.75x the default 2 × 2 shape (and
  as fast as single-threaded native Python, 5.0 s for these 30 pages), while a
  second ORT thread speeds one page up by only ~25%. Per-page latency grows
  with contention (OCR page 2.7 s at 4 × 1).
- **S7 follow-up, more shapes** (same document, same VM, after `pnpm build`
  with `BENCH_SHAPES`): 3 × 1 7.5 s (4.0 pages/s), **4 × 1 5.3 s (5.6
  pages/s)**, 5 × 1 6.0 s (5.0), 4 × 2 6.5 s (4.6). One single-threaded worker
  per core is the fastest shape, and since S7 it is the default (speed first,
  memory accepted).
- **Memory decides the shape.** A page worker holds ~120 MB of WASM memory
  after its first page and up to ~280 MB after a 30-page document: it grows to
  what its largest page needed (e2e/pool.spec.ts measures it; recycling after 40
  pages bounds it). The §5 memory guard assumes
  120 MB per worker, so 4 workers can mean over 1 GB. Raising the default to
  `workers = clamp(hc, 1, 4)` with one thread each is the throughput win; it
  needs the guard updated to the measured size first (S9, or S7 with the UI's
  pool settings).

## S9: deskew search, and the performance experiments

Same 4-vCPU VM type, but slower on the day than in S4 (model runs took ~45%
longer for the same code), so only same-day, back-to-back numbers are compared.

### Deskew search: 22% faster, bit for bit (shipped)

`estimateSkew` warps the 800 px ink thumbnail ~31 times and sums its rows.
Two changes keep every float operation as it was:
`warpAffineF32Constant` takes a fast path when all four taps are inside the
image (most pixels), and `pairwiseSumF32` keeps its eight float32 accumulators
in locals instead of allocating a `Float32Array` per block.
`pnpm bench --config ocr`, before and after, back to back (raw data
`s9-ocr-before-node-wasm1.json`, `s9-ocr-node-wasm1.json`):

| stage, ms over the 27 pages | before | after |
|---|--:|--:|
| `skew_estimate` | 18368 | **14377** (−22%) |
| `orient_ms` (orientation + deskew) | 23395 | 19445 (−17%) |
| model runs (`rec_run` + `det_run`, untouched: noise) | 22197 | 23432 |

The imgops golden tests and every end-to-end parity config (math included)
still pass. A WebAssembly version of the same loop was also tried
(`lab/spikes/s9-deskew-wasm`): bit-exact but only ~10% faster than the
JavaScript. The loop is latency-bound on float/double conversions (native
scalar C runs at 17 ns/pixel here, the JavaScript at ~20–25); OpenCV's speed
comes from 16-lane AVX-512 with fused multiply-adds, and WebAssembly has no
deterministic FMA, so exact SIMD lanes would need f64x2 arithmetic (≤ 2x). Not
shipped.

### 1. WebGPU EP (op coverage and agreement; speed needs a real GPU)

`lab/spikes/s9-webgpu`: onnxruntime-web 1.30.0's WebGPU bundle
(`ort.webgpu.min.mjs` + the 26.8 MB `asyncify` WASM build) in the sandbox's
Chromium on a software adapter (SwiftShader), each model run on WebGPU and on
WASM with the same random inputs:

| model | ops on CPU | integer outputs | max abs diff of float outputs |
|---|---|---|--:|
| det, orient, rec, rec_cjk, script, mathcls, math_enc | shape ops only (ORT's choice; "force CPU node count: 0") | equal | 2e-8 … 2e-4 |
| order | shape ops only | equal | 1.8e-3 (logits) |

- **Coverage is complete**: every operator of every model runs on the WebGPU EP.
- **Not bit-exact**: float outputs differ from WASM in the low bits (order
  logits by 1.8e-3), so the golden parity gates would need a run on real GPUs
  (texts and boxes may hold; exact confidences and near-tie orders may not).
- Speed on SwiftShader (seconds per model) says nothing about GPUs. Next step:
  the browser parity run (`e2e/ocr.spec.ts` style) and the S6 benchmark with
  `executionProviders: ['webgpu']` on a desktop with a GPU (devices.md), plus a
  runtime pack for the asyncify build (+27 MB, only for WebGPU users).

### 2. Reduced-operator ORT build (not built here)

The models use 53 distinct ONNX operators (`lab/spikes/s9-ort-format/
required_operators.config` is the build input). Building onnxruntime-web from
source with `--include_ops_by_config` needs emsdk and a multi-hour ORT build;
not done in this session. Expected gain: the 14 MB SIMD WASM shrinks (the
runtime pack download), not the speed.

### 3. ORT-format models (.ort): session creation 2x faster (not shipped)

`lab/spikes/s9-ort-format/bench.ts`, onnxruntime-web 1.30.0 in Node (WASM, 1
thread), median of 3 creations; outputs compared on the same inputs:

| model | create .onnx (ms) | create .ort (ms) | warm run .onnx / .ort (ms) | outputs |
|---|--:|--:|--:|---|
| det | 49 | 22 | 233 / 231 | identical |
| orient | 11 | 8 | 95 / 81 | identical |
| rec | 57 | 26 | 86 / 88 | identical |
| rec_cjk | 72 | 30 | 266 / 266 | identical |
| order | 68 | 33 | 8 / 7 | identical |
| math_enc | 117 | 53 | 80 / 87 | identical |

About 90 ms less per page worker at start (the core models), outputs identical,
runs equally fast, files ~3% larger. Shipping it means new packs not mirrored
from the pinned Hugging Face commit (the edge pulls packs through from HF), for
a cold-start gain only. Worth it together with the reduced-operator build, which
needs ORT-format models anyway.

### 4. Recognizer batching for WASM: keep indra-ocr's (no change)

`lab/spikes/s9-rec-batching/bench.ts`: the 260 line crops of six scanned pages.

| batching (lines, width ratio, columns) | rec ms | runs | lines identical to default |
|---|--:|--:|--:|
| indra-ocr default (64, 1.3, 64×640) | 6821 | 31 | 260/260 |
| area ×2 / ×4 | 6910 / 6891 | 31 | 260/260 |
| area ÷2 | 6734 | 33 | 260/260 |
| ratio 2.0 | 7800 | 19 | 247/260 |
| one line per run | 6175 | 260 | 167/260 |

The recognizer is not padding-invariant: changing which lines share a batch
changes their outputs, so any batching other than Python's breaks parity. The
settings that keep the batches as they are change nothing measurable.

### 5. Skip `script.onnx` on Latin pages (not worth it)

The script classifier runs only with the Chinese option, on the page's line
crops: ~8–12 ms per batch in the WebGPU spike's WASM column. Skipping it would
save that, and change results whenever it would have found Chinese.

### 6. int8 / fp16 variants: not pursued

Only worth it if WebGPU (or WebNN) makes them pay off, which needs the GPU
measurements of experiment 1 first.

## S10: engines side by side (Indra and Tesseract)

`pnpm bench:engines` (`apps/web/scripts/bench-engines.ts`) runs every engine of
the lab on 13 fixture pages in Node, on the browser builds (onnxruntime-web and
PDFium WASM, 1 thread; tesseract.js 7.0.0 with the English LSTM model), and
scores each page against **ground truth**: the text layer of the digital PDF the
page was made from (the scans are rasters of the digital fixtures). CER and WER
are edit distances in reading order (after normalizing whitespace), word F1
ignores order. One warm-up per page, then one timed run. Raw data:
`s10-engines.json`. `--dir <folder>` adds local `<name>.pdf` + `<name>.txt`
pairs (e.g. a converted subset of a public benchmark; nothing is uploaded).

| engine | median CER | mean CER | median WER | mean word F1 | median ms/page |
|---|--:|--:|--:|--:|--:|
| Indra (auto) | 0.9% | 2.4% | 1.5% | 1.000 | 1638 |
| Indra (ocr) | 0.9% | 1.6% | 1.5% | 1.000 | 2159 |
| Tesseract | 2.2% | 24.1% | 2.9% | 0.802 | 3536 |

Per page (CER % / word F1):

| page | Indra auto | Indra ocr | Tesseract |
|---|--:|--:|--:|
| digital-article | 0.1 / 1.000 (text layer) | 0.9 / 1.000 | 1.1 / 1.000 |
| digital-two-column p0 | 1.0 / 1.000 (text layer) | 1.7 / 1.000 | **31.8** / 0.998 |
| digital-two-column p1 | 0.5 / 1.000 (text layer) | 2.1 / 1.000 | 2.2 / 1.000 |
| digital-tables | **10.1** / 1.000 (text layer) | 2.7 / 1.000 | **33.7 / 0.642** |
| scan-article, scan-skew, ocr-layer | 0.9 / 1.000 | 0.9 / 1.000 | 1.1–1.2 / 1.000 |
| broken-font-map | 0.9 / 1.000 | 0.9 / 1.000 | 2.1 / 0.984 |
| scan-rot180 | 0.9 / 1.000 | 0.9 / 1.000 | **85.5 / 0.014** |
| scan-rot90 (tables, landscape) | 2.7 / 1.000 | 2.7 / 1.000 | **85.9 / 0.145** |
| multipage-mixed p1 (two-column scan) | 1.7 / 1.000 | 1.7 / 1.000 | **32.0** / 0.998 |

### Reading

- **Indra reads every word on every page** (word F1 1.000); its remaining CER
  is order, not recognition: on the tables page, auto mode follows the PDF's
  own content order (10% CER against the text layer's order, every word
  right), ocr mode its order model (2.7%).
- **Tesseract matches Indra on upright single-column pages** (~1% CER) and
  fails where Indra's layout and orientation models matter: turned pages (no
  orientation detection with the LSTM-only core: the 180° and 90° scans come
  out as garbage), two columns (read across the gutter: CER 32% with every word
  present) and tables (word F1 0.64).
- **Speed**: Tesseract takes ~1.6x Indra's OCR time per page here (median
  3.5 s vs 2.2 s, both single-threaded WASM); Indra's text-layer pages (auto)
  take ~0.4 s.
- These are synthetic, clean pages: a sanity benchmark, not a ranking. A real
  comparison needs a public set (OmniParseBench, FUNSD, …) converted locally
  and run with `--dir` (lab/bench/HANDOFF.md).

## S11: Indra OCR 1.1 (indra-ocr 1.1.2, models v1.1.0)

`pnpm bench` and `python_ref.py` as in S4 (`mode=ocr`, core models, 1 thread,
same machine), now over 39 fixture pages (27 as before + 12 from the new
fixtures). Raw data: `s11-ocr-node-wasm1.json`, `s11-ocr-python-native.json`
(the S4 files stay as they were). Every page scores 1.0 in `pnpm parity`.

Median ms per page (render + upright + det + rec + order):

| | 0.3.1, 27 pages | 1.1.2, same 27 pages | 1.1.2, all 39 pages |
|---|--:|--:|--:|
| TypeScript (WASM) | 1320 | **1031** | 980 |
| Python (native) | 267 | 332 | 332 |
| upright, TS | 674 | **249** | 249 |
| rec, TS | 317 | 473 | 340 |

| page | upright | det | rec | **total TS** | total Python | ratio |
|---|--:|--:|--:|--:|--:|--:|
| digital-article/p0 | 276 | 273 | 1015 | **1580** | 649 | 2.4x |
| scan-article/p0 | 301 | 275 | 1151 | **1853** | 710 | 2.6x |
| scan-arabic/p0 (core: every line through the base LM) | 215 | 252 | 235 | **783** | 352 | 2.2x |
| scan-world/p0 | 225 | 267 | 222 | **798** | 288 | 2.8x |
| scan-vertical-ja/p0 | 464 | 306 | 386 | **1243** | 398 | 3.1x |
| scan-tilt30/p0 | 652 | 251 | 722 | **1711** | 548 | 3.1x |
| digital-sideways/p0 | 388 | 285 | 230 | **915** | 240 | 3.8x |
| huge-page/p0 | 249 | 1015 | 177 | **1555** | 414 | 3.8x |

TS stages over all 39 pages (ms): rec_run 17073, skew_estimate 7146, det_run
6999, det_post 2853, preview 2808, det_pre 2402, orient_run 2201, rec_crop 1599,
rec_script 1199, orient_pre 900, assemble 228, rec_lm 143.

### Reading

- **The browser pipeline got faster** (median 1.32 s → 1.03 s per OCR page on
  the same pages), while Python got slower (267 → 332 ms). The 1.1 deskew
  searches ±45° instead of ±5°, but on a uint8 thumbnail (half size for the
  coarse 2° pass) instead of 31 float32 warps: `upright` fell from 674 to
  249 ms. Pages turned a quarter turn measure the angle twice (~370 ms).
- **Recognition is ~1.5x heavier**: rec.onnx reads a 96 px tall window (the
  line and the page around it) instead of 32 px. It is now 45% of the TS time.
- **The language model is cheap**: beam search over every unsure line is 143 ms
  over 39 pages (~4 ms per line warm). Loading lm.npz + lm_cjk.npz +
  lm_world.npz takes ~1.3 s and ~107 MB of parsed tables per page worker
  (base 37.7, cjk 41.8, world 27.3 MB), outside the WASM heap.
- `rec_script` (script.onnx, ~30 ms per page) runs even with core only: it
  feeds the app's "install the pack" banner (`Page.unroutedGroups`).
- Browser pool (e2e): the largest page worker reached 310 MB of WASM memory
  over three documents; `WORKER_MB` in `poolPlan` is now 340.
