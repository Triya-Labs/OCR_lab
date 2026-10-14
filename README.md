# OCR_lab

A lab for testing small OCR models for **on-device PDF OCR in a PWA**. The PDF
engine is PDFium (WASM), and the app is hosted on Cloudflare (Workers + R2).
Each model gets a feasibility spike, then a browser port, then benchmarks
against the others.

## Current track: Indra OCR → offline PWA

Indra OCR (Datalab, Oct 2026) is a ~1M-parameter CTC recognizer plus a line
detector, a reading-order/layout model and an orientation model. The core set
is 8.7 MB of ONNX (18 MB with Chinese).

**Status:** S0–S3 are done. The offline PWA installs its engine (ONNX Runtime +
PDFium WASM) and the Indra models, renders PDFs and runs every model with the
network off. PDFium, ONNX Runtime and the OpenCV operations are verified against
the pinned Python reference (exact renders and text layers, 0 token-id
mismatches, bit-exact image ops). S4 is done too: Indra's OCR path runs in
TypeScript (`packages/indra-ts`) on onnxruntime-web, and every fixture page in
`mode=ocr` reproduces the Python output (identical boxes, text, blocks and
markdown). S5 added the PDF text-layer path: the `auto` and `text` modes also
reproduce the Python output on every fixture. S6 runs it in the browser: a pool
of page workers streams results page by page, with cancellation, and a 30-page
document gives the same markdown as Python. S7 made it a usable offline
prototype: options and page range, a viewer with Indra's overlays and
block-to-output highlighting, result tabs (preview, markdown, Indra JSONL,
text, lines, timings), the share target, opt-in history, and one worker per
core by default. Next is S8: the output formats.

```bash
pnpm install
pnpm dev        # Vite dev server
pnpm preview    # production-like: Worker + local R2 at http://localhost:8787
pnpm models     # model files for the Node parity tests (sha256-checked)
pnpm test       # unit + parity tests;  pnpm e2e  for browser tests
```

| Doc | |
|---|---|
| [00 Research findings](docs/indra-pwa/00-research-findings.md) | what Indra is internally, measured WASM parity/speed, sizes, licensing, risks |
| [01 Architecture](docs/indra-pwa/01-architecture.md) | decisions, components, workers, packs/offline, Cloudflare, UI |
| [02 Implementation plan](docs/indra-pwa/02-implementation-plan.md) | stages S1–S10 with acceptance criteria and session prompts |
| [03 Output formats](docs/indra-pwa/03-output-formats.md) | Datalab-style md/html/json/chunks + JSONL, txt, searchable PDF, DOCX, CSV |
| [04 Python → TS port map](docs/indra-pwa/04-python-to-ts-port-map.md) | module inventory, OpenCV/numpy replacements, parity pitfalls |
| [05 Deployment](docs/indra-pwa/05-deployment.md) | Cloudflare Workers Builds + R2 setup, checks, troubleshooting |
| [Spike 00](lab/spikes/00-feasibility/) | reproducible evidence (`run.sh`) |
| [Fixtures](tools/fixtures/) · [Reference oracle](tools/reference/) | test PDFs, golden data from the pinned Python package, parity scorer |

## Licenses

Lab code: see each package. Indra OCR code is Apache-2.0. **Indra model weights
are under a modified OpenRAIL-M license** (free for research, personal use and
organizations under $20M; not for competing with Datalab's API). Any deployment
of this lab must carry that license's notice and use restrictions. See research
findings §3.
