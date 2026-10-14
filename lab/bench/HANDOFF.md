# Handoff: what is left of S9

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
