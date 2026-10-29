# 07: The product (S12): OCR Lab on Open Engineering Tools

From S12 the lab ships as a public tool at **www.ocr-lab.openengtools.com**, one
of the free tools of [Open Engineering Tools](https://www.openengtools.com).
The users are mostly individuals, not developers. The job is **turning a PDF
into files people can use**: Word, Excel tables, Markdown, HTML, JSON, text, or
a searchable PDF.

## Flow: Open → Convert → Download

1. **Landing** (no PDF open): a drop zone, the engine choice (two cards), what
   the first conversion downloads, and what the tool does. Dropping a PDF
   anywhere in the window opens it.
2. **Open a PDF**: the toolbar appears: the file, the engine switch, Languages,
   Options, and Convert. If the chosen engine's **starter set** is not cached,
   it downloads by itself (one progress banner, "first time only"); Convert
   stays disabled with the reason next to it until the PDF and the engine are
   ready.
3. **Convert**: an inline progress bar ("3 of 12 pages · about 20 s left") and
   Cancel (the pages already read stay). Results stream into the tabs.
4. **Download**: a split button saves the last format used (Word at first);
   its menu lists every format, grouped (Documents, Tables, Data, Everything).
   **Searchable PDF** has its own button. When every page already had its own
   text, the searchable PDF is the PDF itself (it is already searchable).

## Engines and downloads

The user picks one engine; there is no comparison mode (S10's Compare tab is
gone; `packages/engine-api/src/score.ts` and `pnpm bench:engines` stay as lab
tooling).

| Starter set (apps/web/src/starter.ts) | Packs | Size |
|---|---|---|
| Indra OCR (default) | PDFium, ONNX Runtime, `indra-core@v1.1` | 41.8 MB |
| Tesseract | PDFium, `runtime-tesseract@7.0.0`, `tess-eng@4.0.0` | 11.1 MB |

Optional packs: Indra's script packs (cjk, rtl, world) and math; Tesseract's
languages Hindi, Spanish, French, Arabic and Chinese (simplified)
(`tess-<lang>@4.0.0`: tessdata_best, integerized, from `@tesseract.js-data/<lang>`
1.0.0; 0.7 to 2.1 MB each). Tesseract reads the languages ticked in the toolbar's
Languages menu (`EngineOptions.languages`, e.g. `eng+hin`; a new set starts a new
tesseract.js worker); the page note records them (`tesseract.js@7.0.0 (eng+hin,
LSTM)`). Indra picks scripts by itself, so its Languages menu only adds packs.

The viewer worker loads PDFium only; ONNX Runtime loads on the first Indra
conversion (page workers) or the model check (viewer), so a Tesseract user never
downloads it.

## Hosting: everything in R2

Every pack, runtimes included, is served from R2 at `/packs/<prefix>/<file>`
(ONNX Runtime at `ort@1.30.0/`, PDFium at `pdfium@2.15.1/`, Tesseract at
`tesseract@7.0.0/`, its languages at `tessdata/4.0.0_best_int/`, Indra at
`indra/v1.1/`). The Worker serves R2 only: no pull-through from Hugging Face or
npm. `pnpm r2:seed` fills the bucket from the pinned upstreams, locally or in
the "Seed R2" GitHub Actions workflow (05-deployment.md);
the e2e tests seed local R2 the same way. Browsers that cached the S11 runtime
paths (`/runtime/...`) get them moved by `migratePacks` (same sha256, no
download). `pnpm dev` serves `/packs/*` from `.cache/models` (`pnpm models`).

## Results

| Tab | What it shows |
|---|---|
| Document | Rendered page by page, block by block; click a block to see it on the page |
| Tables (n) | Every table, rendered; per table: Show on page, Copy (tab-separated, pastes as cells), CSV, Excel; all tables as one Excel workbook or CSV zip |
| Markdown | Rendered (default) or Source |
| HTML | Rendered in a sandboxed iframe (no scripts, opaque origin; OCR text is untrusted) or Source |
| JSON | Pages (Indra), Blocks (Datalab tree) or Chunks; a collapsible, coloured tree by default (two levels open, long arrays 100 at a time) or pretty-printed text |
| Text | Plain text |
| Lines, Timings | Technical mode only |

## Settings (plain language)

- **Appearance**: Light (default), Dark, Match my device.
- **Languages and downloads**: per engine, "Engine with English", then each
  language (title, what it reads, size, Download / installed / remove).
- **Privacy and storage**: what is stored, "Remember my recent conversions"
  (history, results only), "Free up space: remove all downloads".
- **Advanced** (folded): technical details (overlays, Lines and Timings tabs,
  status bar), speed (workers and threads), engine check, diagnostics.

## Reporting problems

"Report a problem" (header, About, Settings → Advanced, and next to every
error: a failed download, a page that could not be read, a failed export) opens
`https://github.com/shubhs650/OCR_lab/issues/new` in a new tab with a title,
a short template, the app version and browser, the error shown, and the
diagnostics report (no document content: no file name, text or images). Nothing
is sent by the app; the user reviews the issue on GitHub before posting.
`apps/web/src/report.ts` holds the repository and home URLs.

## About page

What the tool is for, private / offline / free and open source, how it works,
the two engines, how to report a problem, and credits in one paragraph. The
model license's notice, its use restrictions word for word (Attachment A), and
the other components' licenses are under a folded **Licence details**, with a
one-sentence plain summary (personal use and research are always fine; large
companies and Datalab's competitors need a license from Datalab).
