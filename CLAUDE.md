# OCR_lab: notes for Claude Code sessions

This lab runs small OCR models fully in the browser, as an offline PWA hosted on
Cloudflare (Workers static assets + R2). The current track is Indra OCR 1.1
(indra-ocr 1.1.2, models v1.1.0). Since S12 it ships as **OCR Lab**, a free PDF
converter for non-technical users at www.ocr-lab.openengtools.com (part of
Open Engineering Tools); the repo is to be open-sourced. Read `docs/indra-pwa/`
before changing anything: 00 research, 01 architecture, 02 staged plan
(S1–S12), 03 output formats, 04 Python→TS port map, 05 deployment, 06 the 1.1
upgrade, 07 the product (flow, engines, downloads, settings, reporting).

## Layout
- `apps/web`: the PWA (Vite + React + TS). `src/sw.ts` is the service worker
  (precached shell; it only reads the packs cache).
- `packages/packs`: pack manifest (`src/packs.json`: every pack, runtimes
  included, served from R2 at `/packs/<prefix>/<file>`, pinned by sha256 and an
  immutable upstream: the HF commit or an exact npm version on jsDelivr) and the
  browser installer (`migratePacks` moves or drops files of old pack versions
  and old paths). Packs: runtimes (ORT, PDFium, Tesseract), Indra core (det,
  rec, order, orient, script, lm.npz) and the optional script packs cjk, rtl,
  world, plus math; Tesseract languages `tess-<lang>@4.0.0` (eng in the
  Tesseract starter set; hin, spa, fra, ara, chi_sim optional). Which packs an
  engine needs first is the app's choice (`apps/web/src/starter.ts`).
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
  when `EngineOptions.engine` is `'tesseract'`, in `EngineOptions.languages`;
  ONNX Runtime loads only for Indra) and `viewer.worker.ts` (render, searchable
  PDF; ORT only for the model check);
  `runtime/ocr.ts` is the tab's pool: one single-threaded worker per core by
  default; Settings (`settings.ts`, localStorage) or `?workers=N&threads=M`
  override it.
- `apps/web/src/ui`: the S12 UI (light by default; docs 07). `Landing.tsx` (no
  PDF open), `Header.tsx` (home link to openengtools.com, Report a problem),
  `Toolbar.tsx` (engine switch, Languages, Options, Convert, Download split
  button and Searchable PDF from `DownloadButton.tsx`), `ResultsPane.tsx` (tabs
  Document, Tables, Markdown, HTML, JSON tree `JsonTree.tsx`, Text; Lines and
  Timings in technical mode), `SettingsPanel.tsx` (plain-language sections,
  Advanced folded), `About.tsx` (license details folded). `PageView.tsx` draws
  the page as Indra read it (turned by `rotation`) with SVG overlays in render
  pixels; `markdown.ts` is the preview renderer (OCR text is untrusted:
  everything is escaped except allowlisted table markup; the HTML tab renders in
  a sandboxed iframe). `hooks/useStarter.ts` downloads the engine's starter set
  when a PDF is opened. `sw.ts` also answers the share target (`POST /share`);
  `history.ts` is the opt-in IndexedDB history (results only, never the PDF).
  The native outputs (markdown, text, Indra JSONL) are in
  `packages/engine-api/src/outputs.ts`; `src/export.ts` is the Download menu
  (every format as a local blob, one table as CSV/XLSX; the searchable PDF is
  made in the viewer worker). `src/report.ts` builds the prefilled GitHub issue
  ("Report a problem": opens a new tab; the user posts it) with
  `src/diagnostics.ts`'s report (no document content).
  `packages/engine-api/src/score.ts` (engine metrics) is lab tooling for
  `pnpm bench:engines`.
- `edge/`: the Cloudflare Worker. `/packs/*` comes from R2 only (a file missing
  from R2 is a 404; it never fetches from Hugging Face or npm): `pnpm r2:seed`
  (`tools/r2-seed.mjs`, via `tools/packs-cache.mjs`) uploads every manifest file
  once. `wrangler.jsonc` is at the repo root (Workers Builds deploys from there).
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
- `pnpm install`, `pnpm dev` (Vite; serves `/packs/*` from `.cache/models`),
  `pnpm preview` (build + wrangler dev with local R2; seed it with
  `node tools/r2-seed.mjs --local --persist-to .wrangler/state`)
- `pnpm models` (every pack file into `.cache/models`, sha256-checked),
  `pnpm r2:seed` (upload them to the real R2 bucket; `--dry-run`, `--site URL`,
  `--only ids`; the "Seed R2" workflow runs it with the repository secrets
  `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`, on demand and when
  `packs.json` changes), `pnpm typecheck`, `pnpm test` (Vitest), `pnpm e2e` (build +
  Playwright against wrangler dev)
- `pnpm parity` (every golden config, math included, on every fixture, written to
  `.work/parity` and scored against the golden pages; `--only a,b`,
  `--configs auto,ocr`), `pnpm bench [--config auto]` (per-stage timing, Node +
  onnxruntime-web WASM, 1 thread → `lab/bench/`), `pnpm bench:engines` (Indra
  and Tesseract scored against ground truth; `--dir` for local PDF + .txt pairs)
- e2e: `tools/r2-seed.mjs --local` seeds local R2 before `wrangler dev`
  (fetching what `.cache/models` lacks), so the tests themselves need no network;
  `e2e/helpers.ts` drives the UI (install from Settings, convert, options); `BENCH=1 pnpm exec playwright
  test e2e/bench.spec.ts` is the browser benchmark (after `pnpm build`)
- `pnpm format` before committing (CI runs `format:check`)
- Reference oracle (Python): see `tools/reference/README.md` (`make_golden.py`,
  `--check`, `coverage.py --assert`, `compare.py`)

## Rules
- Pin exact dependency versions. Model files are pinned by HF commit + sha256 in
  `packages/packs/src/manifest.ts`; never point at a branch or tag.
- User documents never leave the device: no uploads, no analytics. "Report a
  problem" only opens a prefilled GitHub issue for the user to post; it never
  carries document content.
- Shared PDFs are answered by the service worker; the edge `/share` route only
  redirects and must never read the body.
- Keep `edge/src/headers.ts` and `apps/web/public/_headers` in sync (a test
  enforces it). COOP/COEP must stay on, since WASM threads need them.
- Ported Indra code must match the pinned Python package (golden-fixture parity
  tests, port map §4). Reproduce numpy's dtypes and scalar promotion exactly
  (port map §2 and §7): float32 where numpy computes in float32, numpy's own
  float32 exp/log, pairwise sums; `Math.fround` is aliased per module, since
  imported helpers in per-pixel loops are slow under Vitest. The model license notice and use restrictions stay on the
  About page (under "Licence details"; the page itself stays simple).
- The app is a standalone page (COOP/COEP, `frame-ancestors 'none'`): never
  embed it in another site's iframe.
- In this sandbox, Playwright uses the pre-installed Chromium (pinned
  `@playwright/test` 1.56.1 matches it); do not run `playwright install` here.
