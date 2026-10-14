# Handoff: what is left (S9 devices, S10 evaluation)

S9 delivered the math pack (port, parity, the Math option), a faster deskew
search, opt-in diagnostics and the six experiments with result notes
(lab/bench/README.md, S9). What is left needs real devices or a long build; this
sandbox has one Chromium, no GPU and a 4-vCPU VM. In order:

## 1. Budgets on real desktops (architecture §10)

Budget: scanned page ≤ 1.5 s, digital page ≤ 0.4 s on a 4-core laptop.

1. Deploy the branch to the preview (Workers Builds; 05-deployment.md).
2. On a 4-core laptop in Chrome, Edge, Firefox and Safari: open
   `/?workers=1&threads=1`, install the packs, run `multipage-mixed.pdf` and
   `scan-article.pdf`, and read each page's time from the Timings tab (or Copy
   diagnostics → `lastRun.pages[].timings.total_ms`). Then the default pool
   shape (no query) for pages/s.
3. Record one row per browser in `lab/bench/devices.md` (the checklist there
   also covers S7/S8 by hand).
4. If the scanned page is still over budget, the remaining CPU levers, in
   order: `det_pre`/`orient_pre` (three INTER_AREA downscales of the full page:
   share one), then `rec_run` threads (`threads=2` per worker on 2-worker
   devices).

## 2. WebGPU on real GPUs (experiment 1, second half)

Coverage and agreement are known (every operator runs; outputs differ from WASM
in the low bits). Still to measure:

1. Add a runtime pack for `ort-wasm-simd-threaded.asyncify.{mjs,wasm}`
   (onnxruntime-web 1.30.0; +27 MB, pinned by sha256 like the others) and load
   `ort.webgpu.min.mjs` when the pack is installed and `navigator.gpu` has an
   adapter.
2. A `?ep=webgpu` switch in `runtime/ocr.ts` → `Session.create(..., {
   executionProviders: ['webgpu'] })` for det, orient, rec (keep order and math
   on WASM: tiny, and order logits decide reading order).
3. On a desktop GPU: the S6 benchmark (`BENCH=1 ... e2e/bench.spec.ts` with the
   switch) and the browser parity run on the fixtures. Ship it only as an option
   unless every page still passes the parity gates.

## 3. Reduced-operator onnxruntime-web build (experiment 2)

1. emsdk as onnxruntime 1.30.0's `cmake/deps.txt` pins it.
2. `./build.sh --build_wasm --enable_wasm_simd --enable_wasm_threads
   --minimal_build --include_ops_by_config
   lab/spikes/s9-ort-format/required_operators.config --skip_tests`
   (ORT-format models only: convert with `lab/spikes/s9-ort-format`).
3. Compare the WASM size (today 14 MB) and the parity run; it needs `.ort`
   packs, hosted on R2 without a Hugging Face origin (edge/ pull-through needs a
   second origin or a seeded bucket).

## 4. Mobile (after desktops)

Budgets ≤ 4 s / ≤ 1 s; memory caps per `navigator.deviceMemory` (the pool's
~280 MB per worker guard); iOS Safari specifics (no SharedArrayBuffer without
COOP/COEP on every response, storage eviction). The devices.md checklist on
Android Chrome and iOS Safari.

# S10: what is left

S10 delivered Tesseract as a second engine, the Compare tab and the benchmark
runner (lab/bench/README.md, S10). Next, in order:

## 5. A public benchmark subset (`pnpm bench:engines --dir`)

1. Pick a set whose license allows local evaluation (OmniParseBench's text/OCR
   part, FUNSD, or a few public-domain scanned books); keep it out of the repo
   (add the folder to `.gitignore`).
2. Convert each document to `<name>.pdf` and its ground truth to `<name>.txt`,
   pages separated by `\f` (a small script per dataset under `lab/spikes/`).
3. `pnpm bench:engines --dir <folder> --out lab/bench/s10-<set>.json`, then a
   table in lab/bench/README.md. Score layout too if the set has it (the JSON
   block tree's boxes against its regions).

## 6. Tesseract on turned pages

The LSTM-only core has no orientation detection (turned scans come out as
garbage). Options: run Indra's `orient.onnx` first and turn the render before
Tesseract (lab-only, uses the core pack), or add `osd.traineddata` and the
legacy core to the pack and call `worker.detect()`. Measure on scan-rot90/180.

## 7. The next engine: PP-OCRv5 mobile (see the plan's S10 Candidates)

1. Convert det + rec to ONNX with a pinned paddle2onnx in a scratch venv;
   record the sha256 and host them as an R2 pack with their own upstream.
2. Port its pre/post-processing (DB detection, CTC decoding with its
   dictionary) as `runtime/ppocr-engine.ts` behind `EngineOptions.engine`.
3. Parity against PaddleOCR's own Python output on the fixtures (a small
   golden set like tools/reference), then `pnpm bench:engines`.
