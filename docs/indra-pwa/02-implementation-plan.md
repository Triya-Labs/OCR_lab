# Implementation plan: staged, one Claude Code session per stage

Each stage ends in a **mergeable, tested state** with a short demo. A stage
does not start until the previous one's acceptance criteria pass. Each stage
lists a **session prompt** to paste into a new Claude Code session. They refer
back to these docs, so context carries over between sessions.

Overview:

```
S0 Research & architecture ✅ (this)
S1 Scaffold: monorepo, PWA shell, Cloudflare Worker, packs, CI ✅ ───┐
S2 Reference oracle + fixtures (Python golden data) ──────────────────┤ (S1 ∥ S2)
S3 Platform: pdfium wrapper, ORT runtime, packs + R2, imgops ────────┤
S4 Port: OCR path (det → rec → order → layout → markdown) ◄─ biggest │
S5 Port: text-layer path + auto/ocr/text modes ───────────────────────┤
S6 Worker pool, scheduling, streaming, cancellation ──────────────────┤
S7 PWA UI: viewer, overlays, tabs, options, offline install ──────────┤  ← first usable prototype
S8 Output formats: md/html/json/chunks/jsonl/txt → searchable PDF/DOCX/CSV
S9 Hardening & perf: devices, memory, math pack, WebGPU/int8 experiments
S10 Lab expansion: engine adapters (tesseract.js …), benchmark & scoring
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

## S2: Reference oracle + golden fixtures

**Deliverables**
- `tools/reference/` (Python, pinned `indra-ocr==0.3.1`, models `v3.1`):
  - `make_golden.py`: for each fixture page, writes per-stage dumps (render
    gray hash and size, text-layer verdict and runs, det input/output, boxes,
    crops (hashes + a few full), rec outputs, split lines, order-model I/O,
    blocks, markdown, final JSONL), for `mode=auto` and `mode=ocr`.
  - `compare.py`: scorer used by both CI and the lab (char agreement, box IoU,
    label agreement, markdown similarity).
- `tools/fixtures/make_fixtures.py`: generates **synthetic, license-free PDFs**
  (reportlab/pypdfium2): single column, two column, headings and lists, a ruled
  table, a borderless table, footnotes and page header/footer, a rotated page
  (`/Rotate 90`), a 180°-scanned page (rasterized), a 3° skewed scan, tiny text
  (adaptive det), a Chinese page, Cyrillic/Greek/Devanagari lines, an Arabic
  digital page (RTL text layer), an OCR-layer PDF (invisible text), a broken font
  map, an AcroForm, an encrypted PDF, an empty page, and a huge page.
- Fixtures + golden data committed under `tools/fixtures/` (keep < 20 MB; large
  dumps as hashes).

**Acceptance**: `make golden` is reproducible (same hashes twice) and the
fixtures cover every branch in `document.py`/`pipeline.py` (listed in a
coverage table in the README).

**Session prompt**
> Read `docs/indra-pwa/*`. Do Stage S2: build `tools/fixtures/make_fixtures.py` (synthetic PDFs covering every branch listed), `tools/reference/make_golden.py` (per-stage golden dumps from the pinned Python indra-ocr 0.3.1 + models v3.1, extending the monkeypatch approach in `lab/spikes/00-feasibility/dump_inputs.py`), and `tools/reference/compare.py`. Commit fixtures and golden data and push.

---

## S3: Platform layer (pdfium, ORT, packs, imgops)

**Deliverables**
- `packages/pdfium`: typed wrapper (document open with password errors, page
  size, gray render with form drawing, textpage char access, page-to-device
  affine, object walk with depth, write APIs stubbed for S8), with explicit
  `close()`/`destroy()` and leak tests.
- `packages/ort`: env setup (`wasmPaths` → `/packs/ort/1.30.0/`, `numThreads`,
  `proxy: false`), session factory (arena off, opt level all), tensor helpers
  (int64 BigInt64Array, bool), timing wrapper.
- `packages/packs` (installer done in S1): add the runtime packs (ORT CPU wasm and
  pdfium wasm, served as static assets under `/runtime/<pkg>@<version>/`,
  copied from `node_modules` at build time and listed with their sha256), plus GC
  of old versions.
- `packages/indra-ts/src/imgops.ts` + `pyround.ts` (port map §2), with tests
  against cv2 dumps.

**Acceptance**
- Node test: open a fixture with `packages/pdfium`; render equals the golden
  hash; text runs equal golden.
- Browser test: install packs from `wrangler dev`, go offline, create all ORT
  sessions from the cache.
- imgops: resize bit-exact on uint8, CC labels identical, warpAffine max diff ≤ 1.

**Session prompt**
> Read `docs/indra-pwa/*` and `CLAUDE.md`. Do Stage S3: implement `packages/pdfium`, `packages/ort`, the runtime packs in `packages/packs`, and `packages/indra-ts/src/imgops.ts` with the tests and acceptance criteria listed. Use golden data from `tools/fixtures`, and test packs against `wrangler dev` local R2.

---

## S4: Port the OCR path (largest stage; may span 2 sessions)

**Deliverables** (`packages/indra-ts`, order per port map §4)
`det_post.ts`, `rec_preproc.ts`, `vocab.ts`, `order_post.ts`,
`layout_post.ts`, `pipeline.ts` (`OrtOCR`: upright/orient/deskew, detect +
adaptive pass, recognize with width batching + script routing + MIN_CONF,
gutter cuts, split, reading order + table re-split, assemble). It runs in Node
against onnxruntime-web WASM.

**Acceptance**
- Per-function tests pass against golden intermediates (the pure functions in
  `order_post`/`layout_post` are exact).
- End-to-end `mode=ocr` on all fixtures meets the parity gates (architecture
  §10): chars ≥ 99.5%, box IoU ≥ 0.98, labels ≥ 98%, markdown ≥ 0.98.
- A Node benchmark script prints per-stage ms. Recorded in `lab/bench/`.

**Session prompt**
> Read `docs/indra-pwa/04-python-to-ts-port-map.md` first, then the other docs. Do Stage S4: port the OCR path of indra-ocr 0.3.1 to `packages/indra-ts` in the order given in §4 of the port map, gating each module on its golden-fixture tests, then the end-to-end parity gates. Keep the code DOM-free. Record a benchmark in `lab/bench/`. If the stage is too big for one session, stop after `order_post`/`layout_post` with all tests green and write a handoff note in `lab/bench/HANDOFF.md`.

---

## S5: Port the text-layer path (digital PDFs) + modes

**Deliverables**: `textlayer.ts`, `document.ts` (`Converter` with
`auto|ocr|text`, `pdfOrder`, `imageOcr`, page scale cap, error pages,
password, `maxPages`/page range).

**Acceptance**: parity gates on all fixtures in `mode=auto` and `mode=text`.
`source` and the trust verdict (`note`) match golden exactly.

**Session prompt**
> Read the docs. Do Stage S5: port `textlayer.py` and `document.py` to TS on top of `packages/pdfium`, then pass the parity gates for `mode=auto` and `mode=text` on every fixture, with `source`/`note` matching exactly.

---

## S6: Worker runtime (pool, scheduling, streaming)

**Deliverables**
- `page.worker.ts` (implements the engine contract for Indra), `viewer.worker.ts`.
- Pool: sizing policy (architecture §5), page queue, per-page progress events
  (stage-level), cancellation (AbortSignal → terminate worker if a stage
  hangs), worker recycling after N pages, error isolation.
- `DocumentResult` assembly with streaming updates.

**Acceptance**: Playwright: a 30-page fixture processes with pages arriving
out of order but displayed in order. Cancel works mid-run. The heap stays bounded
across 3 consecutive documents.

**Session prompt**
> Read the docs. Do Stage S6: implement the page and viewer workers and the pool/scheduler in `apps/web/src/runtime` per architecture §5, with Comlink RPC, streaming per-page results, cancellation and recycling, plus the Playwright tests listed.

---

## S7: PWA UI (first usable offline prototype)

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

**Session prompt**
> Read the docs. Do Stage S7: build the UI described in architecture §8 on top of the S6 runtime, including the offline install flow and the About/Licenses page required by the model license. Add Playwright tests for the offline flow. Deploy to the preview environment if credentials exist.

---

## S8: Output formats

**S8a** (Datalab parity): markdown (+paginate), html (+block ids), json block
tree, chunks, Indra JSONL, txt, ZIP. Snapshot tests on fixtures. Field names
are checked against a committed real Datalab sample.
**S8b** (documents): searchable PDF via PDFium (Latin with a standard font, then
a Noto subset for other scripts), DOCX (lazy `docx` chunk), CSV/XLSX per table.

**Acceptance**: every format opens in its target app (searchable PDF: text
selectable/searchable in Chrome's and Acrobat's viewers, and `pdftotext`
recovers the text). Exports work offline.

**Session prompt**
> Read `docs/indra-pwa/03-output-formats.md` and the others. Do Stage S8a (then S8b if time allows): implement `packages/formats` exporters as pure functions of `DocumentResult`, wire them into the Export menu and result tabs, with snapshot tests on the fixtures.

---

## S9: Hardening & performance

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

## S10: Lab expansion

- Second engine adapter: **tesseract.js** (the user already validated it). Same
  `PageResult` schema (lines only; no blocks).
- Compare view: two engines side by side on the same page; diff of text.
- Benchmark runner: a fixture set + an optional OmniParseBench subset (local
  files only; respect each dataset's license); export results JSON → scored by
  `tools/reference/compare.py` / `omni_parse_bench` offline.
- Candidate next models to evaluate, using the same contract: PP-OCRv5 mobile
  (ONNX), Surya (if ONNX exports exist), docTR (ONNX).

---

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
3. **Chinese** is an optional download (`indra-cjk@v3.1`, 9 MB). The default
   install covers Latin/Cyrillic/Greek/Devanagari/Bengali OCR plus any-script
   digital text layers.
4. **Desktops first** for performance work and testing.
