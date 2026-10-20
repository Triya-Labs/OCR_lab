# OCR_lab: notes for Claude Code sessions

This lab runs small OCR models fully in the browser, as an offline PWA hosted on
Cloudflare (Workers static assets + R2). The current track is Indra OCR 1.1
(indra-ocr 1.1.2, models v1.1.0). Read `docs/indra-pwa/` before changing
anything: 00 research, 01 architecture, 02 staged plan (S1–S11), 03 output
formats, 04 Python→TS port map, 05 deployment, 06 the 1.1 upgrade.

## Layout
- `apps/web`: the PWA (Vite + React + TS). `src/sw.ts` is the service worker
  (precached shell; it only reads the packs cache).
- `packages/packs`: pack manifest (`src/packs.json`: model packs from R2, runtime
  packs from static assets, all pinned by sha256) and the browser installer
  (`migratePacks` moves or drops files of old pack versions). Indra packs:
  core (required: det, rec, order, orient, script, lm.npz), and the optional
  script packs cjk, rtl, world, plus math.
- `packages/pdfium`, `packages/ort`: PDFium WASM and onnxruntime-web wrappers,
  verified against pypdfium2 and native ORT.
- `packages/indra-ts`: the TypeScript port of indra-ocr (DOM-free; `src` is
  type-checked without the DOM lib). `imgops.ts` is bit-exact with OpenCV 5.0.0;
  `pymath.ts`/`pystr.ts` reproduce numpy and Python semantics (float32 pairwise
  sums, numpy's SIMD exp/log, glibc's float64 exp/log as `pyExp`/`pyLog`, str
  predicates, round); `unicode15.ts` is generated (Python 3.13's bidi classes,
  combining marks, East Asian wide, unassigned set). `pipeline.ts` is `OrtOCR`
  on an injected session interface (script routing to the base, cjk, rtl and
  world recognizers; vertical and right-to-left pages); `lm.ts` is the n-gram
  LM (`NgramLM.fromNpz`) and the CTC beam search for unsure lines; `rtl.ts`
  turns visual order into logical order; `math.ts` is the `MathReader`
  (math pack: classifier, encoder, KV-cache decoder); `document.ts` is the `Converter`
  (auto | ocr | text) on a structural PDF interface (`packages/pdfium` fits it).
  `parity/` is the Node harness: end-to-end runs, the TS port of `compare.py`,
  the benchmark.
- `packages/engine-api`: the engine contract (architecture §4) and the
  page-worker pool (`PagePool`: queue, streaming, cancel, recycling; `poolPlan`
  sizing). DOM-free, tested with fake workers.
- `packages/formats`: the output formats (03-output-formats), pure functions of
  the run's page results (`ExportDoc`). `datalab.ts`: markdown (+paginate),
  HTML, JSON block tree and chunks in marker's shapes (checked against
  `tools/fixtures/datalab-samples`); `office.ts` (lazy chunk): DOCX, XLSX, CSV,
  ZIP as hand-written OOXML on fflate; `searchable.ts` + `glyphless.ts`: the
  invisible text layer through PDFium, in a per-document glyph-less font (any
  script). Tests read page results recorded on fixtures (`test/data`, rewrite
  with `test/make-results.ts` and check against golden).
- `packages/golden`: test-only access to fixtures and golden data.
- `apps/web/src/workers`: `page.worker.ts` (Indra OCR per page through
  `runtime/indra-engine.ts`, or Tesseract through `runtime/tesseract-engine.ts`
  when `EngineOptions.engine` is `'tesseract'`; its files are the optional
  `runtime-tesseract@7.0.0` pack) and `viewer.worker.ts` (render, model checks);
  `runtime/ocr.ts` is the tab's pool: one single-threaded worker per core by
  default; Settings (`settings.ts`, localStorage) or `?workers=N&threads=M`
  override it.
- `apps/web/src/ui`: the S7 UI. `PageView.tsx` draws the page as Indra read it
  (turned by `rotation`) with SVG overlays in render pixels; `ResultsPane.tsx`
  holds the tabs; `markdown.ts` is the preview renderer (OCR text is untrusted:
  everything is escaped except allowlisted table markup). `sw.ts` also answers
  the share target (`POST /share`); `history.ts` is the opt-in IndexedDB
  history (results only, never the PDF). The native outputs (markdown, text,
  Indra JSONL) are in `packages/engine-api/src/outputs.ts`; `src/export.ts` is
  the Export menu (every format as a local blob; the searchable PDF is made in
  the viewer worker); `ui/CompareView.tsx` is the Compare tab (both engines on
  one PDF; metrics in `packages/engine-api/src/score.ts`); `src/diagnostics.ts` is the opt-in "Copy diagnostics"
  report (Settings; no document content).
- `edge/`: the Cloudflare Worker. `/packs/*` comes from R2 and is pulled through
  from the pinned Hugging Face commit on a miss. `wrangler.jsonc` is at the repo
  root (Workers Builds deploys from there).
- `tools/node-ts`: a resolve hook so Node 22 runs the workspace TypeScript
  directly (`--experimental-transform-types`), for `pnpm parity` / `pnpm bench`.
- `tools/fixtures`: synthetic test PDFs (committed; deterministic generator).
- `tools/reference`: the pinned Python indra-ocr oracle. `golden/` holds per-stage
  records the TS port is tested against; `compare.py` holds the parity gates.
  Read its README before porting anything.
- `lab/spikes`: research evidence. Throwaway scripts, not product code
  (`s9-*`: the S9 experiments; results in `lab/bench/README.md`).
- `lab/bench`: recorded benchmarks (`README.md` has the numbers).

## Commands
- `pnpm install`, `pnpm dev` (Vite), `pnpm preview` (build + wrangler dev with
  local R2)
- `pnpm models` (fetch model files for Node tests), `pnpm typecheck`,
  `pnpm test` (Vitest), `pnpm e2e` (build + Playwright against
  wrangler dev; `E2E_NETWORK=1` also tests pulling models from Hugging Face)
- `pnpm parity` (every golden config, math included, on every fixture, written to
  `.work/parity` and scored against the golden pages; `--only a,b`,
  `--configs auto,ocr`), `pnpm bench [--config auto]` (per-stage timing, Node +
  onnxruntime-web WASM, 1 thread → `lab/bench/`), `pnpm bench:engines` (Indra
  and Tesseract scored against ground truth; `--dir` for local PDF + .txt pairs)
- e2e: `e2e/seed-r2.mjs` seeds local R2 from `.cache/models` before
  `wrangler dev`, so OCR tests need no network; `BENCH=1 pnpm exec playwright
  test e2e/bench.spec.ts` is the browser benchmark (after `pnpm build`)
- `pnpm format` before committing (CI runs `format:check`)
- Reference oracle (Python): see `tools/reference/README.md` (`make_golden.py`,
  `--check`, `coverage.py --assert`, `compare.py`)

## Rules
- Pin exact dependency versions. Model files are pinned by HF commit + sha256 in
  `packages/packs/src/manifest.ts`; never point at a branch or tag.
- User documents never leave the device: no uploads, no analytics.
- Shared PDFs are answered by the service worker; the edge `/share` route only
  redirects and must never read the body.
- Keep `edge/src/headers.ts` and `apps/web/public/_headers` in sync (a test
  enforces it). COOP/COEP must stay on, since WASM threads need them.
- Ported Indra code must match the pinned Python package (golden-fixture parity
  tests, port map §4). Reproduce numpy's dtypes and scalar promotion exactly
  (port map §2 and §7): float32 where numpy computes in float32, numpy's own
  float32 exp/log, pairwise sums; `Math.fround` is aliased per module, since
  imported helpers in per-pixel loops are slow under Vitest. The model license notice and use restrictions stay on the
  About page.
- In this sandbox, Playwright uses the pre-installed Chromium (pinned
  `@playwright/test` 1.56.1 matches it); do not run `playwright install` here.
