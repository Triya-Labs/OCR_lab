# Indra OCR Lab PWA: architecture

Goal: a PWA that, once loaded and "installed for offline", OCRs and parses a
user's PDF **entirely on the device** with Indra OCR. It shows the results
Datalab-playground style and exports them to the popular formats. It is hosted
on Cloudflare, with the large binaries in R2. The app is also the **lab bench**
for comparing other small OCR models later.

Read [00-research-findings.md](00-research-findings.md) first for the measured
numbers behind the decisions below.

---

## 1. Key decisions (ADR summary)

| # | Decision | Chosen | Rejected (and why) |
|---|---|---|---|
| A1 | Model runtime | **onnxruntime-web, WASM EP**, FP32 models as published | WebGPU as default (unproven for these small dynamic-shape graphs; 27 MB runtime). Kept as an opt-in experiment. int8 (no speed-up in WASM, slower with threads) |
| A2 | PDF engine | **PDFium WASM** (`@embedpdf/pdfium`), also used for the viewer | pdf.js (different text-layer semantics; Indra's trust checks and run splitting are written against pdfium behaviour, and the parent app uses pdfium) |
| A3 | Pipeline glue | **Hand-port `indra_ocr` to TypeScript**, module by module, with golden-fixture parity tests against the pinned Python package | Pyodide running the real package (numpy + opencv ≈ 30 MB extra, slow cold start, still needs a JS bridge to ORT-web and pdfium, since `pypdfium2` and `onnxruntime` don't run in Pyodide). opencv.js (8–10 MB for 4 functions) |
| A4 | Concurrency | **Worker pool**: each page worker owns its own PDFium + ORT sessions and processes one page per task. Pool size and threads per worker are configurable | Main-thread inference (freezes the UI). One worker with N ORT threads only (lower throughput; needs cross-origin isolation) |
| A5 | Offline | **Service worker**: app shell precached at install; engine/model **packs** downloaded on demand into Cache Storage, verified by sha256 | Precaching everything (forces a ~14–60 MB first load). localStorage/IndexedDB blobs for models (no streaming, awkward for ORT) |
| A6 | Hosting | **One Cloudflare Worker with static assets** (app shell) **+ R2 binding** serving `/packs/*` on the **same origin**, R2 seeded once by `pnpm r2:seed` from the pinned upstreams (S12; until S11 it filled itself by pull-through), deployed by Workers Builds | Pages + R2 public bucket on another domain (cross-origin isolation then needs CORP/CORS on R2; harder to set cache headers). jsep wasm is 27 MB, over the 25 MiB static-asset limit, so it must come from R2 anyway |
| A7 | Internal data model | **Indra `Page` (lines, blocks, markdown, source, rotation, skew, timings) per page**, wrapped in a `DocumentResult`; every export is a pure function of that | Exporters reading model outputs directly (couples formats to one engine) |
| A8 | Lab extensibility | An **`OcrEngine` interface**; Indra is the first adapter. Results normalize to the same schema | Indra-specific UI |
| A9 | UI stack | **Vite + React + TypeScript**, Comlink for worker RPC, vite-plugin-pwa (injectManifest) | Heavier frameworks; no SSR needed |
| A10 | Version pinning | Engine = indra-ocr **1.1.2** logic + models **v1.1.0** (HF `a1283c4b`; S11, was 0.3.1 + v3.1) + onnxruntime-web **1.30.0** + @embedpdf/pdfium **2.15.1**. All pinned in a pack manifest | Floating versions (silent parity drift) |

## 2. System overview

```mermaid
flowchart LR
  subgraph CF[Cloudflare]
    W[Worker<br/>static assets + headers] --- R2[(R2 bucket<br/>indra-lab-packs)]
  end
  subgraph Browser
    UI[React UI<br/>main thread]
    SW[Service Worker]
    CS[(Cache Storage<br/>shell + packs)]
    IDB[(IndexedDB<br/>documents, results, settings)]
    subgraph Pool[Worker pool]
      PW1[Page worker 1<br/>PDFium + ORT + indra-ts]
      PW2[Page worker N]
    end
    VW[Viewer worker<br/>PDFium render for display]
  end
  UI <-- Comlink --> Pool
  UI <-- Comlink --> VW
  UI --> IDB
  SW <--> CS
  Pool -- fetch packs --> SW
  SW -- miss --> W
  W -- /packs/* --> R2
```

- **Main thread**: UI only. It never touches WASM.
- **Viewer worker**: one PDFium instance that renders page bitmaps (thumbnails,
  zoomed views) to `ImageBitmap`/`OffscreenCanvas` for display.
- **Page workers**: each loads the PDF bytes (transferred once per worker), and
  initializes PDFium + ORT sessions + vocab once. It then takes page indices from
  a queue and returns a `PageResult`. This mirrors Indra's own `convert_many`
  design ("one single-threaded worker per core, one page per task"), which
  measured best for throughput.
- **Service worker**: serves the app shell offline and the packs cache-first.
  It never caches user documents.

## 3. Repository layout (target)

```
OCR_lab/
├─ apps/web/                     # the PWA (Vite + React + TS)
│  ├─ src/ui/                    # viewer, overlays, result tabs, options, export menu
│  ├─ src/runtime/               # worker pool, scheduler, pack manager client
│  ├─ src/workers/page.worker.ts # PDFium + ORT + indra-ts, one page per task
│  ├─ src/workers/viewer.worker.ts
│  ├─ src/sw.ts                  # service worker (Workbox injectManifest)
│  └─ public/manifest.webmanifest
├─ packages/
│  ├─ engine-api/                # OcrEngine interface + shared result schema (types only)
│  ├─ indra-ts/                  # TS port of indra_ocr (pure, no DOM): runs in workers and in Node tests
│  │  └─ src/{imgops,det_post,rec_preproc,vocab,pipeline,order_post,layout_post,textlayer,document,math}.ts
│  ├─ pdfium/                    # typed wrapper over @embedpdf/pdfium (doc, page, render, textpage, objects, write)
│  ├─ ort/                       # session factory, env config, tensor helpers
│  ├─ packs/                     # pack manifest (pinned files + sha256), browser installer (shared by app, SW, edge)
│  └─ formats/                   # exporters: md, html, json (datalab-style), indra-jsonl, chunks, txt, searchable-pdf, docx, csv
├─ edge/                         # Cloudflare Worker: /packs/* from R2 (seeded) + security headers
├─ wrangler.jsonc                # at the root so Workers Builds needs no extra settings
├─ tools/
│  ├─ reference/                 # Python: pinned indra-ocr, golden-fixture generator, scorer
│  ├─ fixtures/                  # synthetic test PDFs generator (no licensing issues)
├─ lab/
│  ├─ spikes/00-feasibility/     # Stage 0 evidence (this research)
│  └─ bench/                     # benchmark configs + results history
└─ docs/indra-pwa/               # these documents
```

`packages/indra-ts` must stay **DOM-free and framework-free**. It gets
`pdfium` and `ort` handles injected. That lets the same code run in a Web
Worker, in Node under Vitest (parity tests use the onnxruntime-web WASM build),
and later in a Cloudflare Worker or a CLI.

## 4. The engine contract (lab-wide)

```ts
// packages/engine-api
export interface OcrEngine {
  id: string;                         // "indra-ocr@1.1.2+models-v1.1.0"
  packs: PackId[];                    // what must be cached before init
  init(ctx: EngineContext): Promise<void>;          // inside a page worker
  processPage(doc: PdfDocHandle, index: number, opts: EngineOptions,
              signal: AbortSignal): Promise<PageResult>;
  dispose(): Promise<void>;
}

export interface PageResult {          // = Indra's Page, engine-neutral
  index: number;
  size: { widthPt: number; heightPt: number; renderScale: number }; // px per pt
  source: 'text' | 'ocr' | 'hybrid' | 'error';
  note: string;
  rotation: 0 | 90 | 180 | 270;
  skew: number;
  lines: { box: Box; text: string; conf: number }[];              // reading order, page px
  blocks: { label: BlockLabel; bbox: Box; text: string; lineIdx: number[] }[];
  markdown: string;
  timings: Record<string, number>;     // text_ms, render_ms, orient_ms, det_ms, rec_ms, order_ms, total_ms
}
```

`lineIdx` is the one addition to Indra's `blocks`. It lets the viewer link a
block to its lines, and lets exporters build Line children in JSON.

Options mirror the Python API one to one: `mode` (`auto|ocr|text`), `dpi`
(200), `imageOcr`, `furniture`, `math`, `maxPages`/`pageRange`, `password`
(1.1 dropped `pdf_order`); `scripts` picks the script packs to load, as
Python loads the recognizers it has downloaded. Lab-only extras: `threadsPerWorker`, `workers`, `ep`
(`wasm|webgpu`).

## 5. Page worker internals

```mermaid
sequenceDiagram
  participant S as Scheduler (main)
  participant W as Page worker
  participant P as PDFium (wasm)
  participant O as ORT (wasm)
  S->>W: init(packs urls, options)
  W->>P: init + FPDF_LoadMemDocument(bytes, password)
  W->>O: create sessions det/rec/order/orient/script (+rec_cjk/rec_rtl/rec_world, +math)
  loop page task
    S->>W: process(i)
    W->>P: text layer + 72-dpi render (auto/text modes)
    alt layer trusted
      W->>P: render 200 dpi gray
      W->>O: det → boxes; assign chars; rec for empty lines
    else OCR
      W->>P: render 200 dpi gray
      W->>O: (deskew in TS), orient, det(+adaptive), script, rec/rec_<group> (+LM beam search in TS)
    end
    W->>O: order (+ second pass for tables)
    W-->>S: PageResult (+ progress events per stage)
  end
```

Rules carried over from Python, where they matter for memory and stability:
- `enableCpuMemArena: false`, `graphOptimizationLevel: 'all'`, one session per
  model per worker.
- Recognizer batching via `width_batches` (`max_batch 64`, `max_area 64*640`).
  Do not "optimize" it away; it is what keeps WASM memory bounded.
- A failing page gives `source: 'error'` and the document continues.
- `MAX_PAGE_PIXELS = 100e6` natively. In the browser this is a device-dependent
  cap (default 40e6; 20e6 when `navigator.deviceMemory <= 4`). Lowering it lowers
  the effective dpi on huge pages, the same mechanism Python uses.
- Bitmaps are freed (`FPDFBitmap_Destroy`) right after the stage that needs
  them. Gray buffers are `Uint8Array` views copied out of the WASM heap.
- A worker is recycled after N pages, or when `performance.memory` (where
  available) passes a threshold. WASM memory never shrinks.

**Pool sizing (default since S7: speed first; tunable in Settings):**
- `workers = clamp(hc, 1, 8)`, each single-threaded (`threadsPerWorker = 1`,
  so no SharedArrayBuffer is needed for speed). Measured on 4 cores
  (`lab/bench/README.md`): 4 × 1 processes a 30-page document 1.75x faster
  than 2 × 2 (the S1–S6 default), and beats 3 × 1, 4 × 2 and an oversubscribed
  5 × 1. Pages in parallel beat ORT threads per page.
- Memory guard: a worker holds ~120 MB after its first page and up to ~310 MB
  of WASM memory with 1.1 (the largest page decides; measured in S6, S11), plus
  ~38–107 MB of language-model tables outside WASM. Cap `workers` so that
  `workers × 340 MB ≤ deviceMemory × 50%`. More memory for more speed is the
  project's explicit choice.
- Settings can override the shape (workers, ORT threads per worker); the lab
  also takes `?workers=N&threads=M`.

## 6. Packs: delivery, caching, offline

A **pack** is a versioned, immutable set of files with a manifest:

```jsonc
// /packs/manifest.json  (small, network-first, cached as fallback)
{
  "schema": 1,
  "packs": {
    "runtime-ort-wasm@1.30.0": { "files": [{ "path": "ort/1.30.0/ort-wasm-simd-threaded.wasm", "bytes": 14239897, "sha256": "…" }, { "path": "ort/1.30.0/ort-wasm-simd-threaded.mjs", … }] },
    "runtime-ort-webgpu@1.30.0": { … },          // optional, lab experiment
    "runtime-pdfium@2.15.1": { "files": [ { "path": "pdfium/2.15.1/pdfium.wasm", … } ] },
    "indra-core@v1.1":  { "files": [det, rec, order, orient, script, lm.npz, meta.json, LICENSE], "license": "OpenRAIL-M (modified)", "source": "hf://datalab-to/indra-ocr@a1283c4b" },
    "indra-cjk@v1.1":   { "files": [rec_cjk, lm_cjk.npz] },
    "indra-rtl@v1.1":   { "files": [rec_rtl] },
    "indra-world@v1.1": { "files": [rec_world, lm_world.npz] },
    "indra-math@v1.1":  { "files": [mathcls, math_enc, math_dec_init, math_dec_step, math_meta.json] }
  },
  "engines": { "indra": { "requires": ["runtime-ort-wasm@1.30.0", "runtime-pdfium@2.15.1", "indra-core@v1.1"], "optional": ["indra-cjk@v1.1", "indra-rtl@v1.1", "indra-world@v1.1", "indra-math@v1.1"] } }
}
```

- **App shell** (HTML/JS/CSS/icons, ≈ 0.5 MB including the engine worker) is
  precached by the service worker at install, so the UI loads offline.
- **Runtime packs** (ONNX Runtime and PDFium WASM, Tesseract's worker and core)
  and **model packs** (Indra models, Tesseract language data) all come from R2
  under `/packs/` (S12; until S11 the runtimes were static assets under
  `/runtime/`, and `migratePacks` moves cached copies to the new paths). All go
  through the same verified installer and the same cache. Each runtime is handed its verified
  bytes directly (`env.wasm.wasmBinary`, `init({ wasmBinary })`), so no runtime
  ever resolves a URL itself.
- **The starter set** of the chosen engine (Indra: PDFium, ONNX Runtime, core;
  Tesseract: PDFium, Tesseract, English) downloads by itself when the first PDF
  is opened (S12; before, a "Make available offline" prompt), with one progress
  bar; languages are optional packs in Settings and in the toolbar. Each file is streamed, its sha256
  verified, then `cache.put()` into `packs-v1`. Pack paths contain the version,
  so files are immutable and need no revalidation.
- The SW routes `/packs/**` **cache-first**. A cache miss goes to the network
  and is stored only after the hash verifies. ORT is pointed at those URLs
  (`ort.env.wasm.wasmPaths`, `InferenceSession.create(url)`), so the same code
  works online and offline.
- `navigator.storage.persist()` is requested after the first successful
  install. Storage use is shown in settings, with "remove pack" buttons.
- Upgrading means a new manifest, so new pack ids, which are downloaded in the
  background. Old packs are garbage-collected only after the new ones verify.
- **User documents never leave the device.** PDFs live in memory, and in
  IndexedDB if "keep history" is on. The SW never caches requests other than
  shell or packs.

Additional PWA features:
- `file_handlers` in the manifest ("Open with Indra OCR Lab" for `.pdf`,
  Chromium desktop) and `launchQueue`.
- `share_target` (Android): share a PDF into the app.
- Drag-drop, file picker, paste of an image.

## 7. Cloudflare deployment

Details and the one-time dashboard setup are in
[05-deployment.md](05-deployment.md).

```
wrangler.jsonc (repo root; one Worker "ocr-lab", deployed by Cloudflare Workers Builds)
  assets:  apps/web/dist  (app shell, ≤25 MiB per file; headers from apps/web/public/_headers)
  binding: PACKS → R2 bucket "indra-lab-packs"
  run_worker_first: /packs/*, /share
    POST /share (no service worker yet) → 303 /?share=unavailable, body never read
                                    (the service worker answers the share target in the browser)
    GET|HEAD /packs/manifest.json → manifest from packages/packs (Cache-Control: no-cache)
    GET|HEAD /packs/<key>         → R2 (Range, If-None-Match); Cache-Control: public,
                                    max-age=31536000, immutable. A manifest file missing from R2
                                    is a 404: the Worker never fetches from Hugging Face or npm
    any key not in the manifest   → 404 (the Worker is never an open proxy)
  headers on every response:
    Cross-Origin-Opener-Policy: same-origin
    Cross-Origin-Embedder-Policy: require-corp      (enables SharedArrayBuffer → WASM threads)
    Cross-Origin-Resource-Policy: same-origin
    Content-Security-Policy: default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; …
```

- Packs are on the same origin as the app, so cross-origin isolation works
  without CORS/CORP setup on R2, and the SW can cache them freely.
- **R2 is seeded once** with `pnpm r2:seed` (tools/r2-seed.mjs): every manifest
  file is fetched from its pinned upstream (the Hugging Face commit, or an exact
  npm version on jsDelivr), its sha256 checked, then uploaded with wrangler. At
  runtime nothing depends on Hugging Face or npm. The browser installer verifies
  every sha256 again before caching.
- Deploys: **Cloudflare Workers Builds** (the account's GitHub integration)
  runs `pnpm run build` then `npx wrangler deploy` on `main`, and
  `npx wrangler versions upload` (a preview URL) on other branches. GitHub
  Actions only runs the test suite, with no Cloudflare secrets.
- Cost: R2 egress is free; storage is about 40 MB per model version.

## 8. UI (S12: a converter for everyone)

Light by default (dark or "match my device" in Settings). The flow is
**Open → Convert → Download**; see [07-product.md](07-product.md).

```
┌──────────────────────────────────────────────────────────────────────────────┐
│ ⌂ Open Engineering Tools │ OCR Lab        Report a problem · About · Settings │
├──────────────────────────────────────────────────────────────────────────────┤
│ 📄 paper.pdf 12 pages ✕ [Open] [Indra OCR|Tesseract] [Languages] [Options]   │
│                      [▶ Convert again] [Searchable PDF] [⬇ Download Word ▾]  │
├────────┬───────────────────────────────────────┬─────────────────────────────┤
│ thumbs │  page viewer (PDFium render)          │ Document | Tables 3 |       │
│  p1 ✓  │  ☑ highlight regions                  │ Markdown | HTML | JSON |    │
│  p2 ⟳  │  click a region ⇄ its output          │ Text  (+ Lines, Timings in  │
│  p3 …  │                                       │  technical mode)            │
├────────┴───────────────────────────────────────┴─────────────────────────────┤
│ 🔒 Your files stay on this device · 3 of 12 pages · about 20 s left         │
└──────────────────────────────────────────────────────────────────────────────┘
```

- With no PDF open, a landing page: drop zone, engine choice, what the first
  conversion downloads, features.
- Results stream in page by page. The UI never waits for the whole document.
- Block colours follow Indra's viewer; labels, lines, reading order and
  confidence overlays are in technical mode (Settings → Advanced).
- On narrow screens one pane shows at a time (Page | Result).
- The **About** page explains the tool in plain words; the OpenRAIL-M notice,
  the use restrictions word for word, and the credit and link to Datalab, as
  the model license requires, are under "Licence details".

## 9. Output formats

These are specified in [03-output-formats.md](03-output-formats.md). Datalab's
API formats come first: `markdown`, `html`, `json`, `chunks`, plus a
`paginate` option. Native formats follow: Indra JSONL (CLI-identical) and plain
text. Then the document formats people expect from a PDF tool: **searchable PDF**
(invisible text layer written back with PDFium), **DOCX**, and **CSV/XLSX per
table**. A "Download all (.zip)" option bundles everything.

## 10. Quality gates (apply to every stage)

1. **Parity suite** (Node, Vitest): for each fixture PDF, TS output vs the
   Python golden output. Thresholds:
   - line boxes IoU ≥ 0.98 for ≥ 99% of lines;
   - character agreement ≥ 99.5%;
   - block labels identical for ≥ 98% of lines;
   - markdown normalized similarity ≥ 0.98.
   The model runs themselves must stay bit-compatible within 1e-3.
2. **Unit tests** per ported function, using intermediate dumps (decode
   boxes, crops, features, clusters, tables).
3. **Perf budget** (lab bench on the CI runner, regression > 15% fails):
   digital page ≤ 400 ms, scanned page ≤ 1.5 s on one worker.
4. **Browser smoke** (Playwright + the pre-installed Chromium): open the app,
   install packs from a local R2 emulation (`wrangler dev`), go offline,
   process a fixture PDF, assert the markdown.
