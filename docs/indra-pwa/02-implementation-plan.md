# Implementation plan: staged, one Claude Code session per stage

Each stage ends in a **mergeable, tested state** with a short demo. A stage
does not start until the previous one's acceptance criteria pass. Each stage
lists a **session prompt** to paste into a new Claude Code session. They refer
back to these docs, so context carries over between sessions.

Overview:

```
S0 Research & architecture ✅ (this)
S1 Scaffold: monorepo, PWA shell, Cloudflare Worker, packs, CI ✅ ───┐
S2 Reference oracle + fixtures (Python golden data) ✅ ───────────────┤
S3 Platform: pdfium wrapper, ORT runtime, runtime packs, imgops ✅ ──┤
S4 Port: OCR path (det → rec → order → layout → markdown) ◄─ biggest │
S5 Port: text-layer path + auto/ocr/text modes ───────────────────────┤
S6 Worker pool, scheduling, streaming, cancellation ──────────────────┤
S7 PWA UI: viewer, overlays, tabs, options, offline install ──────────┤  ← first usable prototype
S8 Output formats: md/html/json/chunks/jsonl/txt → searchable PDF/DOCX/CSV ✅
S9 Hardening & perf: devices, memory, math pack, WebGPU/int8 experiments (math ✅, experiments ✅, devices open)
S10 Lab expansion: engine adapters (tesseract.js …), benchmark & scoring (tesseract, compare, bench ✅)
S11 Indra OCR 1.1 ✅
S12 Product: OCR Lab on Open Engineering Tools (converter UI, everything in R2, Tesseract languages) ✅
```

The critical path is S1 → S3 → S4 → S5 → S6 → S7. That gives a
**working offline prototype at the end of S7**. S8–S10 make it complete.

---

## S1: Scaffold ✅ (done)

**Delivered**
- pnpm workspace (`apps/web`, `packages/packs`, `edge`); TypeScript strict,
  Prettier, Vitest; exact pinned versions (none newer than two weeks old).
- `apps/web`: Vite 8 + React 19 PWA (vite-plugin-pwa injectManifest).
  Precached shell; manifest with icons, `file_handlers` + `launchQueue` ("Open
  with OCR Lab" for PDFs on desktop); three-pane desktop-first layout; options
  bar; drag-drop; offline badge; update prompt; About/Licenses page with the
  model license's use restrictions (a license requirement).
- `packages/packs`: the pack manifest (Indra v3.1 core/CJK/math, pinned HF
  commit + sha256 + size) and the browser installer (streamed download with
  progress, size + sha256 verification, Cache Storage, resume, remove with
  shared-file safety, `storage.persist()`). Pulled forward from S3.
- `edge/` + root `wrangler.jsonc`: Worker with static assets, `/packs/*` from
  R2 with **pull-through from Hugging Face** (R2 verifies sha256 on write),
  Range/ETag/HEAD, an allowlist (404 for anything else), and
  COOP/COEP/CORP/CSP headers on everything.
- CI (GitHub Actions): format, typecheck, unit tests, build, Playwright.
  Deploys are by Cloudflare Workers Builds; see `05-deployment.md`.
- `CLAUDE.md`.

**Verified**
- 20 unit tests: manifest, installer integrity (corrupt, truncated, oversized,
  abort, resume), Worker routes (pull-through once, size/sha mismatch → 502,
  Range 206, 304, HEAD, 405, traversal 404), and the header sync check.
- 5 Playwright tests against `wrangler dev` (local R2): cross-origin isolated
  (SharedArrayBuffer available), manifest/404, offline reload, drag-drop
  with no upload, and (with network) **installing the core pack from Hugging
  Face → R2 → browser cache, then reading every model file with the network
  off**.
- `wrangler deploy --dry-run` validates the config and bindings.

**Deferred**: `share_target` (needs a SW POST handler, so it moves to S7).

## S2: Reference oracle + golden fixtures ✅ (done)

**Delivered**
- `tools/fixtures/make_fixtures.py`: **22 synthetic, license-free PDFs** (28
  pages), byte-for-byte deterministic. Digital article, two-column, tables
  (ruled, borderless, colspan), `/Rotate` and landscape pages, crop box,
  multi-script text layer (incl. RTL and CJK), scans (upright, 180°, 90°, 2.5°
  skew, tiny text, five OCR scripts, Chinese), OCR layer, broken font map,
  hybrid image text, blank page, encrypted, AcroForm, a page over
  `MAX_PAGE_PIXELS`, math, and a mixed multi-page file. The coverage table is in
  `tools/fixtures/README.md`.
- `tools/reference/` (pinned toolchain): `fetch_models.py` (reads the app's own
  `packs.json`, which is now the shared manifest, and checks sha256),
  `make_golden.py` (records every stage + ONNX call per page; 68
  fixture/config runs, 84 pages, ~15 MB), `coverage.py`, `compare.py` (parity
  gates).
- CI workflow `golden.yml`: when `tools/**` changes, it regenerates on a
  GitHub runner and scores against the committed golden data.

**Verified**
- Golden data reproduces **byte for byte** on the same machine
  (`make_golden.py --check`, 1,442 files).
- Every required pipeline branch is hit (`coverage.py --assert`, 21/21).
- The scorer passes golden against itself, fails a degraded copy, and tells
  reading-order changes apart from content changes.

**Found** (documented in the port map §5 and `tools/reference/README.md`): the
char-angle sign quirk on `/Rotate 90` pages, `table_heads` being off by default,
forms not drawn, and the `ceil` bitmap size.

## S3: Platform layer ✅ (done)

**Delivered**
- `packages/pdfium`: a typed, leak-safe wrapper over `@embedpdf/pdfium` 2.15.1.
  Covers open with typed errors (`password`/`format`/…), page size and
  rotation, grayscale render (pypdfium2 semantics: `ceil` size, `FPDF_ANNOT |
  FPDF_GRAYSCALE`, no form environment), text-page chars (code, angle, box),
  `pageToDevice`, the object walk with depth, and closing that cascades.
- `packages/ort`: onnxruntime-web 1.30.0 WASM setup from the verified
  `wasmBinary` (no URL resolution), sessions configured like Python (arena off,
  opt level all), input filtering, timing, tensor helpers.
- `packages/indra-ts` (started): `pymath.ts` (banker's rounding, numpy median,
  float32 FMA) and `imgops.ts` (resize AREA/LINEAR, warpAffine u8/f32,
  getRotationMatrix2D, rot90, connected components).
- `packages/golden`: test-only access to fixtures, golden pages and `.npy.gz`
  arrays. `pnpm models` fetches the model files (sha256-checked) for Node tests
  and CI.
- **Runtime packs** `runtime-ort@1.30.0` and `runtime-pdfium@2.15.1`: static
  assets under `/runtime/<prefix>/`, emitted from `node_modules` by a Vite plugin
  and pinned by sha256 in `packs.json` (a test fails if a dependency bump changes
  the bytes). The service worker serves them cache-first, like the models.
- App: an **engine worker** (Comlink) that loads PDFium and ORT from the packs.
  It opens PDFs (with a password prompt), renders pages and thumbnails, and has
  an **engine check** that loads and runs every installed model. "Make available
  offline" installs all required packs in one click.

**Verified**
- **PDFium WASM = pypdfium2, exactly**, on all 28 fixture pages: sizes, rotation,
  page-to-device affine, every char's code, angle and box, the object walk, and
  every render bit-identical (up to the 100 MP page).
- **onnxruntime-web = native onnxruntime** on all 213 recorded model calls:
  ≤ 1.7e-4 relative difference, **0 token-id mismatches in 37,630 recognizer
  positions**.
- **imgops = OpenCV 5.0.0, bit for bit**: 56 resize cases (incl. 40 line crops,
  both fast-area paths, area-mode emulation), 8 warps (uint8 replicate and
  float32 constant), 3 connected-component labelings with stats.
- Browser (Playwright, wrangler dev + local R2): runtime packs install, then
  PDFs render **offline**; password prompt; with network, every required pack
  installs and **every model loads and runs offline**.

**Found** (port map §6): PDFium 153 vs 156 order RTL text differently, so the
reference now pins pypdfium2 5.14.0 (PDFium 156, same as the WASM build).
OpenCV's IPP path is off for these resizes. Its uint8 linear resize rounds with
`((b0*(r0>>4))>>16 + (b1*(r1>>4))>>16 + 2)>>2`. Its warp uses FMA in both the
vector and the scalar tail.

## S4: Port the OCR path ✅ (done)

**Delivered** (`packages/indra-ts`, order per port map §4)
- `det_post.ts`, `rec_preproc.ts` (with `line_mask.crop_lines`, no mask model),
  `vocab.ts`, `order_post.ts`, `layout_post.ts` (table heads included),
  `pipeline.ts`: `OrtOCR` on an injected session interface (no onnxruntime
  dependency): orientation, deskew, upright, detect + adaptive pass, recognize
  with width batching + script routing + MIN_CONF, gutter cuts, splits, reading
  order, the table-heads re-split behind a flag that defaults to off (as in
  indra-ocr), assemble; the math reader is a hook (S9).
- `pymath.ts` gained numpy's float32 pairwise sums, mean/median, its SIMD
  float32 `exp`/`log` and an exact float32 FMA; `pystr.ts` has Python `str`
  semantics, `round(x, n)` and `html.escape`.
- `packages/indra-ts/parity`: the Node harness (renders with `packages/pdfium`,
  runs on onnxruntime-web, writes the golden layout), `score.ts` (a port of
  `compare.py`), `pnpm parity` and `pnpm bench`, run directly by Node 22
  (`tools/node-ts`).

**Verified**
- Every stage bit-exact against the golden steps: detector inputs and boxes
  (scores included), crops and recognizer batches (script, rec, rec_cjk), 690
  recognized lines from recorded outputs, orientation inputs, every deskew angle
  and upright page (the 100 MP page included), order-model features and every
  recorded order, and 61 whole pages assembled from recorded lines (OCR, text
  layer, hybrid, tables, rotation, skew, CJK, furniture).
- **End to end, mode=ocr, all 28 pages (ocr + ocr-cjk): 1.0 on every gate**
  (`compare.py` and `score.ts` agree). Boxes, texts, blocks and markdown are
  identical to the Python output; 5 confidences differ by 1e-4 (rounding of
  onnxruntime-web's last float bits). `pnpm test` gates it (`test/e2e.test.ts`).
- Benchmark recorded in `lab/bench/README.md`: 39 s for the 27 pages on one
  WASM thread, 4.2x native Python; median scanned page 1.74 s.

**Found** (port map §7): numpy's float32 `exp`/`log` are its own SIMD kernels
(not correctly rounded), so they are ported; float32 sums are pairwise from the
identity; NEP 50 weak scalars apply to comparisons too; `np.arange` fills with
`(start + step) - start`; glibc's `expf`/`log1pf` are not correctly rounded
either (the port's `logaddexp` is, and no order changes). The scanned-page
budget (1.5 s, architecture §10) is missed by ~0.25 s: deskew estimation is 37%
of the time and needs a WASM SIMD kernel (S9, or S6 if the budget gates it).

**Session prompt**: the full, self-contained one is in
[next-session-S4.md](next-session-S4.md). Short form:
> Read `docs/indra-pwa/04-python-to-ts-port-map.md` (§5–§6 first), `tools/reference/README.md`, then the other docs. Do Stage S4: port the OCR path of indra-ocr 0.3.1 to `packages/indra-ts` in the order given in §4 of the port map, gating each module on its golden-fixture tests, then the end-to-end parity gates. Keep the code DOM-free. Record a benchmark in `lab/bench/`. If the stage is too big for one session, stop after `order_post`/`layout_post` with all tests green and write a handoff note in `lab/bench/HANDOFF.md`.

---

## S5: Port the text-layer path (digital PDFs) + modes ✅ (done)

**Deliverables**: `textlayer.ts`, `document.ts` (`Converter` with
`auto|ocr|text`, `pdfOrder`, `imageOcr`, page scale cap, error pages,
password, `maxPages`/page range).

**Acceptance**: parity gates on all fixtures in `mode=auto` and `mode=text`.
`source` and the trust verdict (`note`) match golden exactly.

**Delivered**
- `textlayer.ts`: runs, the trust verdict and reasons, `pdf_order_coherent`;
  `document.ts`: `readable`, `right_to_left`, `assign_runs`, the `Converter`
  (page scale cap, auto/ocr/text, the broken-font-map turn rule, hybrid OCR of
  empty lines, content order, error pages, `InputError` for locked or broken
  PDFs, `maxPages`, image pages), with the math reader on the S9 hook. Both sit
  on structural interfaces that `packages/pdfium` satisfies.
- `src/unicode15.ts`, generated by `tools/reference/unicode_tables.py` (CI
  checks it): Python 3.13's bidi classes and unassigned code points.
- The parity harness runs every non-math golden config through the
  `Converter`; `pnpm bench --config auto`.

**Verified**
- Every golden `textlayer` step (28 pages: verdict, reason, stats, every run
  and character box) and every `assign_runs` step (tokens, lost chars) is
  exact; the whole-page assembly test uses the real `pdf_order_coherent` and
  reproduces every `order=pdf` / `order=model` decision.
- **End to end, all 83 rows of auto, ocr, text, auto-furniture, auto-cjk,
  ocr-cjk and auto-nopass pass with every score 1.0** (`compare.py` and
  `score.ts` agree): sources, notes, boxes, texts, blocks and markdown are
  identical; OCR confidences differ by 1e-4 on 9 pages (onnxruntime-web).
  `pnpm test` gates it (572 tests).
- Benchmark (`lab/bench/README.md`): text-layer pages median 321 ms, inside the
  400 ms digital-page budget.

**Found** (port map §8): no new numerics were needed beyond S4's; Node's
Unicode 16 tables differ from Python's 15.1, hence the generated tables.

**Session prompt** (used): [next-session-S5.md](next-session-S5.md). Short form:
> Read the docs. Do Stage S5: port `textlayer.py` and `document.py` to TS on top of `packages/pdfium`, then pass the parity gates for `mode=auto` and `mode=text` on every fixture, with `source`/`note` matching exactly.

---

## S6: Worker runtime (pool, scheduling, streaming) ✅ (done)

**Deliverables**
- `page.worker.ts` (implements the engine contract for Indra), `viewer.worker.ts`.
- Pool: sizing policy (architecture §5), page queue, per-page progress events
  (stage-level), cancellation (AbortSignal → terminate worker if a stage
  hangs), worker recycling after N pages, error isolation.
- `DocumentResult` assembly with streaming updates.

**Acceptance**: Playwright: a 30-page fixture processes with pages arriving
out of order but displayed in order. Cancel works mid-run. The heap stays bounded
across 3 consecutive documents.

**Delivered**
- `packages/engine-api` (DOM-free): the engine contract of architecture §4
  (`EngineOptions`, `PageResult` with `lineIdx`, stage progress, error pages,
  `DocumentResult`), the §5 sizing policy (`poolPlan`) and `PagePool`: a page
  queue shared by N workers, results streamed out of order with the in-order
  frontier, cooperative cancellation (a SharedArrayBuffer flag read at every
  stage) with a grace period before a worker is terminated, recycling after N
  pages across documents, error isolation (a crashed worker gives an error page
  and is replaced).
- `apps/web`: `IndraEngine` (Indra behind the contract, environment-agnostic,
  also tested in Node), `page.worker.ts` (PDFium, ONNX Runtime and the models
  from the packs; WASM memory accounting), the tab's pool (`runtime/ocr.ts`),
  the former engine worker as `viewer.worker.ts`, Run/Cancel, and results
  streamed into the results pane in document order (Preview, Markdown,
  Timings). `?workers=N&threads=M` overrides the pool shape for the lab.
- `indra-ts`: stage hook (progress and cancellation), `Converter`
  `maxPagePixels`, block-to-line indices. `packages/pdfium`: `merge`.
- e2e: local R2 is seeded from `.cache/models`, so the browser OCR tests run
  without network (CI included); the 30-page document is built at test time
  from fixture pages.

**Verified** (Playwright, Chromium)
- 30 pages: results arrive out of order, are shown in order, and **all 30
  equal the golden markdown**; cancel stops mid-run and the next run completes;
  the page workers' WASM memory stays flat over 3 consecutive documents.
- Browser parity: auto (text layer, hybrid, scans), ocr (deskew, quarter
  turns, tables) and the CJK pack produce the golden markdown.
- Benchmark (`lab/bench/README.md`): 2 × 2 (the §5 default on 4 cores) runs
  the 30 pages in 8.7 s; 4 × 1 in 5.0 s, as fast as single-threaded native
  Python; one worker matches Node within 7%.

**Found**: page-parallel workers beat ORT threads (1.75x on 4 cores), but a
worker holds up to ~280 MB of WASM memory after 30 pages, not the 120 MB the §5
guard assumes. S7 updated the guard (280 MB per worker, half the device memory)
and made one single-threaded worker per core the default. ONNX Runtime's thread workers load the page worker's
own bundle (harmless; they are told apart for memory accounting).

**Session prompt** (used): [next-session-S6.md](next-session-S6.md). Short form:
> Read the docs. Do Stage S6: implement the page and viewer workers and the pool/scheduler in `apps/web/src/runtime` per architecture §5, with Comlink RPC, streaming per-page results, cancellation and recycling, plus the Playwright tests listed.

---

## S7: PWA UI (first usable offline prototype) ✅ (done)

**Deliverables**
- Open PDF (picker, drag-drop, file handler, share target), password prompt.
- First-run "Make available offline" with pack sizes/progress; settings: packs
  installed, storage used, remove/redownload, persistence status.
- Options bar (mode, dpi, CJK, math (disabled until S9), furniture, PDF order,
  image OCR, page range); Run/Cancel; status bar (pages/s, ETA, pool config).
- Viewer: thumbnails with per-page state, zoomable page, overlays (blocks +
  labels, lines, reading-order arrows, low-confidence highlight), block ⇄
  output cross-highlighting.
- Result tabs: Preview (rendered markdown, sanitized), Markdown, JSON (Indra
  JSONL for now), Text, Lines (with conf), Timings.
- History (IndexedDB, opt-in), About/Licenses page (OpenRAIL-M notice and use
  restrictions, attribution).

**Acceptance**: on the preview deployment, a cold visit followed by installing
packs, going offline (DevTools) and reloading lets you process a fixture PDF
end to end. Verified on Chrome desktop + Android Chrome + iOS Safari (manual
checklist in `lab/bench/devices.md`).

**Delivered**
- Pool default, speed first (the user's call after the S6 measurements): one
  single-threaded worker per core (max 8), the memory guard at ~280 MB per
  worker within half the reported device memory. Settings can fix the shape
  (workers, threads per worker), saved in the browser and applied at the next
  run; `?workers=N&threads=M` still wins for the lab.
- Options bar: mode, dpi, Chinese, math (disabled until S9), headers/footers,
  PDF order, image OCR, page range (`1-3, 5`); Run/Cancel. Status bar: pages
  done, pages/s, ETA, pool shape.
- Viewer: page navigation, zoom, the page drawn as Indra read it (turned by its
  rotation) with SVG overlays in render pixels: blocks with labels in Indra's
  viewer colours, lines, reading order, low-confidence lines (conf < 0.8);
  thumbnails with each page's state; a page badge (source, turn, deskew, time).
- Block ⇄ output cross-highlighting: the port gains a lab-only per-block
  markdown (the parts `pageMarkdown` joins; the page markdown is unchanged), so
  a block on the page and its output select each other; the Lines tab selects a
  line's block.
- Result tabs: Preview (own renderer: everything escaped except allowlisted
  table markup), Markdown, JSON (Indra JSONL, field for field), Text, Lines
  (with conf), Timings (with means); copy and local download. HTML and Chunks
  wait for S8.
- Open PDF: picker, drag and drop, file handler, and the **share target**: the
  service worker answers `POST /share`, hands the PDF to the page through a
  same-origin cache and redirects; without a service worker the edge only
  redirects (it never reads the body).
- Settings: packs (install, resume, remove), storage used, persistence (with
  "Ask again"), engine check, pool shape, history.
- History (opt-in, IndexedDB): results and options only, never the PDF; show,
  delete, clear; a saved run is drawn on its PDF once that PDF is open.
- Phone layout: one scrolling column, compact status bar.

**Verified** (Playwright, Chromium)
- The acceptance flow (`e2e/offline-flow.spec.ts`): cold visit, install the
  packs, go offline, reload, open and read `multipage-mixed.pdf`: every page's
  markdown equals the Python reference, overlays drawn.
- `viewer.spec.ts`: `scan-rot90` drawn turned with its blocks; block ⇄ output
  highlighting both ways; overlay toggles; Lines; a page range runs only its
  pages, and their Indra JSONL and text match the golden pages.
- `share-history.spec.ts`: a multipart POST to `/share` is answered by the
  service worker and opens the PDF; history off by default, stored runs hold no
  PDF bytes, show and clear work. `shell.spec.ts`: the edge `/share` fallback.
- Unit: the markdown renderer against injection, the page range parser, the
  native outputs, the pool fixes.

**Found**: a pool bug from S6: a worker that finished opening the document
after the others had drained the queue processed page `undefined` and counted
it as done (seen as "2/1 pages"); fixed, and a run no longer starts more
workers than it has pages. With one worker per core a worker reads only ~7 of
the 30 pages per document and may first meet its largest page in a later run,
so the S6 memory test now bounds each worker (~280 MB guard + 15%) rather than
comparing totals between documents (seen: 655, 889, 894 MB over 3 documents on
4 workers, largest worker 277 MB). The plain-text output follows the Python CLI (pages
joined by a blank line), not the `\f` the format doc first said.

**Not done here**: the real-device checklist (`lab/bench/devices.md`) needs
devices; there are no deploy credentials in this environment, so the preview
deployment is left to Workers Builds.

**Session prompt** (used): [next-session-S7.md](next-session-S7.md). Short form:
> Read the docs. Do Stage S7: build the UI described in architecture §8 on top of the S6 runtime, including the offline install flow and the About/Licenses page required by the model license. Add Playwright tests for the offline flow. Deploy to the preview environment if credentials exist.

---

## S8: Output formats ✅ (done)

**S8a** (Datalab parity): markdown (+paginate), html (+block ids), json block
tree, chunks, Indra JSONL, txt, ZIP. Snapshot tests on fixtures. Field names
are checked against a committed real Datalab sample.
**S8b** (documents): searchable PDF via PDFium (Latin with a standard font, then
a Noto subset for other scripts), DOCX (lazy `docx` chunk), CSV/XLSX per table.

**Acceptance**: every format opens in its target app (searchable PDF: text
selectable/searchable in Chrome's and Acrobat's viewers, and `pdftotext`
recovers the text). Exports work offline.

**Delivered**
- `packages/formats` (DOM-free): every exporter as a pure function of the run's
  page results (`ExportDoc`). Datalab formats in marker's shapes
  (`datalab.ts`): markdown with marker's paginate delimiter, standalone HTML
  (one div per page, optional block ids), the JSON block tree (marker's keys and
  order, ids, PDF-point boxes, section hierarchy across pages, table of
  contents, page stats; Line children with confidence as an option), chunks.
- The real sample: `tools/fixtures/datalab-samples/marker-json-shape.json`, the
  text-free shape of marker's own committed JSON example, with its generator.
- Office formats written in the lab (`office.ts`) on fflate 0.8.3 (MIT, no
  dependencies): DOCX (headings, paragraphs, lists, tables with spans, a page
  break between PDF pages), XLSX (a sheet per table, merges, numbers that round
  trip), CSV per table, and the ZIP of everything. The `docx` library (five
  runtime dependencies on caret ranges) and SheetJS (not on npm) were not needed.
- Searchable PDF (`searchable.ts`, `glyphless.ts`): invisible text per OCR line
  on `ocr`/`hybrid` pages, in a font generated per document (one empty glyph per
  character used, loaded by PDFium as a CID font with a ToUnicode map), so every
  script is searchable without shipping a font; S8b's Noto subset is not needed.
  Hybrid pages get only the lines their text layer lacks. The PDFium wrapper
  gains `loadFont`, `addText`, `generateContent`, `save`, `deviceToPageMatrix`,
  `boundedText`.
- UI: the Export menu (every format; items say why they are unavailable), the
  HTML and Chunks tabs, the JSON tab's switch (Indra JSONL | Datalab block
  tree). Office formats load as a lazy ~20 kB chunk, precached by the service
  worker; the searchable PDF is made in the viewer worker on its own copy of the
  PDF.

**Verified**
- Unit (`packages/formats/test`): page results recorded from the engine adapter
  on nine fixtures (`make-results.ts`), each still equal to the golden pages;
  JSON/chunk keys, ids and per-type HTML against the marker sample; markdown
  equal to `indra-ocr --format md`; hierarchy across pages; injection escaped;
  file snapshots of every Datalab format on `multipage-mixed`; well-formed
  OOXML; a reproducible ZIP. **LibreOffice** reads the DOCX text and every XLSX
  sheet back (skipped where `soffice` is missing). Searchable PDF on every
  recorded fixture (turned 90°/180°, deskewed, /Rotate, crop box, hybrid, five
  scripts): PDFium reads every OCR line back from inside its box, the page
  renders byte for byte as before, text pages are untouched; **pdftotext**
  recovers every line (skipped where missing).
- e2e (`export.spec.ts`): with the network off, every format downloads from the
  Export menu and holds what the run read (markdown equal to the Python
  reference; the searchable PDF's OCR page read back by PDFium in Node).

**Found**: marker's leaf blocks have `children: null` (so Line children became
an option, off by default), chunks carry no markdown field, and the hierarchy is
keyed by heading level (Indra's `##` is level 2). PDFium drops a line-end hyphen
when extracting text (a soft break), so the tests compare without it. An
encrypted PDF saves with its encryption (same password).

**Not done here**: Acrobat (manual, `lab/bench/devices.md`); Chrome's viewer is
PDFium, whose extraction the tests check. The chunk token-budget merge (a lab
extra, off by default).

**Session prompt** (used): [next-session-S8.md](next-session-S8.md). Short form:
> Read `docs/indra-pwa/03-output-formats.md` and the others. Do Stage S8a (then S8b if time allows): implement `packages/formats` exporters as pure functions of `DocumentResult`, wire them into the Export menu and result tabs, with snapshot tests on the fixtures.

---

## S9: Hardening & performance (in part ✅; device work open)

- **Desktop first** (decided): Chrome/Edge/Firefox/Safari on Windows, macOS
  and Linux, with budgets of scanned page ≤ 1.5 s and digital page ≤ 0.4 s on a
  4-core laptop. Mobile (≤ 4 s / ≤ 1 s, memory caps per `deviceMemory`, iOS
  specifics) comes after.
- **Math pack**: port `math.py` (KV-cache decode loop, early stop) + UI toggle.
- Experiments, each with a result note in `lab/bench/`:
  1. WebGPU EP (jsep build from R2) for det/orient/rec; op coverage + speed.
  2. ORT **reduced-operator build** (only the ~45 ops used) → wasm size.
  3. `.ort` format models (faster session create).
  4. Recognizer batching tuning for WASM (`max_area`, `max_ratio`).
  5. Skip `script.onnx` when the page's detected layer/vocab says Latin.
  6. int8/fp16 variants (only if WebGPU/WebNN make them pay off).
- Error telemetry: none by default (privacy). An opt-in "copy diagnostics"
  button.

**Delivered**
- `math.ts` (`MathReader`, `detokenize`): the port of `math.py` with numpy's
  float32 softmax and float64 means (`pymath`: `pairwiseSumF64`, `meanF64`). The
  parity harness runs `auto-math` and `ocr-math`.
- The Math option in the app: `IndraEngine` builds the reader from the math pack
  (four models + `math_meta.json`); the checkbox works once the pack is
  installed; e2e seeds the math pack into local R2.
- The deskew search 22% faster, bit for bit (a fast path in the float32 warp,
  allocation-free pairwise sums): `skew_estimate` 18.4 s → 14.4 s over the 27
  benchmark pages, back to back on the same VM.
- Opt-in "Copy diagnostics" in Settings: app, device, packs, pool shape and the
  last run's per-page facts; no file name, text or images; nothing sent.
- Experiments 1–6 with result notes (lab/bench/README.md, S9; scripts in
  lab/spikes/s9-*).

**Verified**
- Math: both math configs pass every parity gate with identical lines and
  markdown; stage tests match the golden flags, readings (text exact, confidence
  within 1e-5) and decoder step counts (106); the float64 mean equals numpy bit
  for bit. In the browser (`e2e/math.spec.ts`), the math fixture's markdown
  equals the Python reference.
- The faster deskew: the imgops golden tests and all end-to-end parity configs.
- Diagnostics: unit and e2e tests check the report holds no document content.

**Found**
- The math encoder's `mask` output is float32, not bool: it goes to the decoder
  with the type the graph gives it.
- The deskew loop is latency-bound: native scalar C runs at 17 ns/pixel on this
  VM, the JavaScript at ~20–25. Exact SIMD would need f64x2 lanes (WebAssembly
  has no deterministic FMA): ≤ 2x, not done.
- WebGPU EP covers every operator of every model (software adapter), but its
  outputs differ from WASM in the low bits (order logits by 1.8e-3).
- `.ort` models halve session creation with identical outputs; the recognizer
  is not padding-invariant, so only indra-ocr's batching keeps parity.

**Not done here** (see lab/bench/HANDOFF.md): measuring WebGPU and the
budgets on real desktops and browsers (Firefox/Safari are not in this sandbox),
the reduced-operator ORT build (needs emsdk and a long ORT build), mobile.

**Session prompt** (used): [next-session-S9.md](next-session-S9.md).

## S10: Lab expansion (in part ✅)

- Second engine adapter: **tesseract.js** (the user already validated it). Same
  `PageResult` schema (lines only; no blocks).
- Compare view: two engines side by side on the same page; diff of text.
- Benchmark runner: a fixture set + an optional OmniParseBench subset (local
  files only; respect each dataset's license); export results JSON → scored by
  `tools/reference/compare.py` / `omni_parse_bench` offline.
- Candidate next models to evaluate, using the same contract: PP-OCRv5 mobile
  (ONNX), Surya (if ONNX exports exist), docTR (ONNX).

**Delivered**
- **Tesseract** (`apps/web/src/runtime/tesseract-engine.ts`): tesseract.js
  7.0.0 behind the engine contract. Pages are rendered with PDFium at Indra's
  render scale and passed as binary PGM; Tesseract's lines (boxes, confidences)
  and paragraphs (one Text block each, so every export works) make the
  `PageResult`. `EngineOptions.engine` (`'indra' | 'tesseract'`, default Indra)
  picks the engine in the page worker (Tesseract runs as a nested worker).
  Its files are the optional static pack `runtime-tesseract@7.0.0` (worker,
  SIMD LSTM core, English model; pinned by sha256, served from the site, never
  a CDN). Options bar: an Engine selector.
- **Compare tab**: the last finished run of each engine on the PDF shown,
  page by page: CER / WER / word F1 between the two texts, line counts, times
  and a word diff. Metrics in `packages/engine-api/src/score.ts`.
- **Benchmark runner** (`pnpm bench:engines`): Indra (auto, ocr) and Tesseract
  on 13 fixture pages, scored against ground truth (the digital source PDFs'
  text layers); `--dir` adds local PDF + text pairs. Results in
  lab/bench/README.md (S10).

**Verified**: the adapter on tesseract.js in Node (no network);
`e2e/tesseract.spec.ts`: Tesseract reads a scan offline with only its pack and
the runtimes installed, and the Compare tab scores both engines on one PDF;
metric unit tests.

**Found**: Tesseract matches Indra on upright single-column pages and fails on
turned pages (the LSTM-only core has no orientation detection), two columns
and tables; Indra reads every word of the fixture set. tesseract.js takes
encoded image bytes, so the adapter writes PGM, which Leptonica reads
natively. Pack files that are scripts must be cached as JavaScript with
COEP/CORP (a worker script needs COEP itself), and runtime packs must stay out
of the service worker's precache.

**Candidates** (checked against PyPI / Hugging Face, Oct 2026; not run here):
- **PP-OCRv5 mobile** (det + rec, Apache-2.0): published in Paddle format
  (`inference.json` + `inference.pdiparams`); needs a pinned paddle2onnx
  conversion (or RapidOCR's ONNX conversions, Apache-2.0). Same shape as
  Indra's det → rec, so the adapter is a pre/post-processing port. The best
  next candidate.
- **docTR via OnnxTR** (Apache-2.0): docTR's detection and recognition models
  already as ONNX, with a small Python reference to port.
- **Surya** (surya-ocr 0.22.1, package metadata Apache-2.0): transformer models,
  no official ONNX export; check the model weights' license before any use.

**Not done here** (lab/bench/HANDOFF.md): an OmniParseBench (or other public)
subset, Tesseract orientation detection, the candidate adapters.

## S11: Indra OCR 1.1 ✅

Upgrade from indra-ocr 0.3.1 + models v3.1 to **indra-ocr 1.1.2 + models
v1.1.0** (HF tag v1.1.0 @ `a1283c4b`). What changed upstream, the packs, the
contract and the gates: [06-indra-1.1-upgrade.md](06-indra-1.1-upgrade.md).

**Delivered**
- Oracle: model sets core / scripts / math; configs `auto-scripts` and
  `ocr-scripts` replace the CJK ones; recorder steps for routing, the LM beam
  search, tidy lines, vertical and sideways pages, the legacy-font check; 13 new
  fixtures (Arabic, Hebrew, world scripts, Korean, vertical Japanese, sideways
  tables, dark lines and leaders, 30° tilt, characters above U+FFFF, a legacy
  Hindi font). `--check` reproduces every file; coverage 43/43 branches.
- Port: four recognizers routed by script.onnx (unsure lines read twice), the
  tall-window recognizer, `lm.ts` (n-gram LM from the `.npz`, CTC prefix beam
  search), `rtl.ts`, ±45° deskew, vertical and right-to-left pages,
  `tidy_lines`, light-on-dark lines, pictures (dormant: det.onnx v1.1.0 has no
  picture channel); text layer: surrogate pairs, quarter turns, sideways and
  vertical layers, visual-order RTL, the legacy-font check; PDFium
  `setRotation`.
- App: packs `indra-{core,cjk,rtl,world,math}@v1.1` with a cache migration
  (unchanged files move without a download, v3.1 models are deleted); script
  packs per language in Settings and the Options bar; a banner offers the
  missing pack when a page shows lines of its script (`Page.unroutedGroups`,
  a lab extra); vertical pages, RTL text in the viewer, DOCX/HTML/searchable
  PDF; Picture blocks in every format; About shows 1.1.0.

**Verified**: `pnpm parity` 133/133 rows at 1.0 (compare.py agrees); Vitest
1252 tests; `pnpm e2e` 24 passed (offline, incl. script packs and the banner)
and the network pull from the pinned HF commit; `lab/bench` S11 (median OCR
page 1.32 s → 1.03 s in the browser pipeline).

**Found**: V8's `Math.exp`/`Math.log` differ from glibc in the last bit, enough
to flip close beams (glibc's routines are ported); the vertical Japanese scan is
detected as vertical but rec_cjk reads its columns under the confidence floor
(Python too); the legacy-font check needs a group recognizer; PDFium WASM and
pypdfium2 place neutral punctuation differently in visual-order RTL layers
(port map §9).

## S12: The product, OCR Lab on Open Engineering Tools ✅

The lab becomes a public, free PDF converter for non-technical users at
www.ocr-lab.openengtools.com: [07-product.md](07-product.md).

**Delivered**
- Hosting: every pack in R2, runtimes included (ONNX Runtime, PDFium,
  Tesseract); the Worker serves R2 only (no pull-through from Hugging Face);
  `pnpm r2:seed` fills the bucket from the pinned upstreams (HF commit, exact npm
  versions on jsDelivr), sha256-checked; the e2e tests seed local R2 the same way;
  cached `/runtime/` files move to `/packs/` without a download.
- Engines: one engine per conversion (Compare removed). Starter sets download
  when the first PDF is opened (Indra 41.8 MB, Tesseract 11.1 MB; Tesseract never
  downloads ONNX Runtime). Tesseract language packs: Hindi, Spanish, French,
  Arabic, Chinese (simplified), chosen per conversion (`EngineOptions.languages`).
- UI: light by default (dark and system in Settings); landing page with drop
  zone and engine cards; drop anywhere; toolbar (engine, Languages, Options in
  plain words, Convert with progress and time left, Searchable PDF, Download split
  button remembering the format); tabs Document, Tables (render, copy, CSV and
  Excel per table, all tables), Markdown and HTML rendered with Source toggles
  (HTML in a sandboxed iframe), JSON as a collapsible coloured tree, Text; Lines,
  Timings and detailed overlays in technical mode; phone layout (Page | Result).
- Settings in plain language (Appearance, Languages and downloads, Privacy and
  storage, Advanced folded); a simple About page (licence details folded);
  "Report a problem" opens a prefilled GitHub issue (no document content) from
  the header, About, Settings and every error; a home link to openengtools.com;
  an "Install app" hint after a successful conversion.

**Verified**: Vitest 1256 tests (packs, edge, export of single tables, the
`/runtime/` migration); `pnpm e2e` 25 passed against wrangler dev with seeded
local R2 (first use downloads, offline conversion, every export, tables,
Tesseract eng+hin offline with no ONNX Runtime download, script packs, math,
history, share target, pool, problem report); manual walkthroughs on desktop and phone
widths, light and dark (Indra on tables, Tesseract eng+hin on a scan, the
searchable PDF read back by PDFium: 1738 characters on a scan that had none).

## Cross-cutting conventions

- **Pinned versions everywhere.** Upgrading Indra means bumping the pack +
  regenerating golden data + passing parity gates in one PR.
- **No user data leaves the device.** No analytics by default.
- Every PR updates `lab/bench/` if it touches the pipeline or runtime.
- Commits are small and per module. Each stage ends with a push to the working
  branch. PRs are opened only when requested.

## Decisions confirmed (after S0)

1. **Cloudflare**: the GitHub account is connected to Cloudflare, so deploys go
   through Workers Builds. The R2 bucket is `indra-lab-packs`. Setup steps:
   [05-deployment.md](05-deployment.md).
2. **React** for the UI.
3. **Scripts** are optional downloads (S11: `indra-cjk@v1.1` 29 MB,
   `indra-rtl@v1.1` 5 MB, `indra-world@v1.1` 17 MB; S0–S10: `indra-cjk@v3.1`).
   The default install covers Latin/Cyrillic/Greek OCR plus any-script digital
   text layers; the app offers a pack when a page shows lines of its script.
4. **Desktops first** for performance work and testing.
