# OCR Lab

**Turn PDFs into editable documents, privately, in your browser.**
Convert scanned or digital PDFs to Word, Excel tables, Markdown, HTML, JSON,
plain text or a searchable PDF. Everything runs on your device: your files are
never uploaded, and after the first use it works offline.

Live at **[www.ocr-lab.openengtools.com](https://www.ocr-lab.openengtools.com)**,
part of [Open Engineering Tools](https://www.openengtools.com).

## Features

- **Two OCR engines.** [Indra OCR](https://huggingface.co/datalab-to/indra-ocr)
  (recommended) understands the layout: headings, lists, tables, reading order,
  rotated pages, math, and 90+ languages. [Tesseract](https://github.com/tesseract-ocr/tesseract)
  reads plain text in English, Hindi, Spanish, French, Arabic and Chinese.
- **Every format.** Word (.docx), Excel and CSV (one sheet per table), Markdown,
  HTML, JSON (blocks, chunks, per-page lines), plain text, a searchable PDF
  (invisible, selectable text over the scan), or all of them as a ZIP.
- **Tables.** Every table found, rendered, each downloadable as Excel or CSV.
- **Private and offline.** A PWA: the engine downloads once (about 42 MB for
  Indra, 11 MB for Tesseract) and stays in the browser. No accounts, no
  analytics, no uploads.

## How it works

The PDF is opened by PDFium (WebAssembly). Pages with their own text are read
directly; scanned pages go through the OCR engine: a TypeScript port of
indra-ocr 1.1.2 on ONNX Runtime Web (verified line by line against the Python
package), or tesseract.js. Pages are read in parallel, one Web Worker per core.
The site is one Cloudflare Worker: the app shell from static assets, the models
and WebAssembly runtimes from R2, all pinned by sha256.

## Development

```bash
pnpm install
pnpm models     # every model and runtime file into .cache/models (sha256-checked)
pnpm dev        # Vite dev server (serves the models from .cache/models)
pnpm test       # unit and parity tests
pnpm e2e        # browser tests against the real Worker with local R2
pnpm preview    # production-like: Worker + local R2 at http://localhost:8787
pnpm r2:seed    # upload the model and runtime files to the R2 bucket (deployers)
```

| Doc | |
|---|---|
| [07 The product](docs/indra-pwa/07-product.md) | flow, engines and downloads, results, settings, problem reports |
| [05 Deployment](docs/indra-pwa/05-deployment.md) | Cloudflare Workers Builds, R2 seeding, the custom domain |
| [01 Architecture](docs/indra-pwa/01-architecture.md) | decisions, workers, packs and offline, Cloudflare |
| [03 Output formats](docs/indra-pwa/03-output-formats.md) | Datalab-style md/html/json/chunks, JSONL, text, searchable PDF, DOCX, XLSX, CSV |
| [04 Python → TS port map](docs/indra-pwa/04-python-to-ts-port-map.md) | how the port reproduces numpy and OpenCV exactly |
| [00 Research](docs/indra-pwa/00-research-findings.md) · [02 Plan](docs/indra-pwa/02-implementation-plan.md) · [06 Indra 1.1](docs/indra-pwa/06-indra-1.1-upgrade.md) | history of the lab, stage by stage |
| [Fixtures](tools/fixtures/) · [Reference oracle](tools/reference/) | test PDFs, golden data from the pinned Python package |

Found a bug? [Open an issue](https://github.com/shubhs650/OCR_lab/issues/new)
(the app's "Report a problem" button fills in the technical details for you).

## Licenses

The app's code: see each package. indra-ocr's code is Apache-2.0. **The Indra
OCR model weights are under a modified OpenRAIL-M license** (Datalab): free for
personal use, study and research; organizations above $20M in revenue or
funding, and competitors of Datalab, need a license from
[Datalab](https://www.datalab.to/). Any deployment must carry that license's
notice and use restrictions (the app's About page does). Tesseract, its
language data and tesseract.js are Apache-2.0; ONNX Runtime is MIT; PDFium is
Apache-2.0.
