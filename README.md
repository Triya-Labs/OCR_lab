# OCR_lab

A lab for testing small OCR models for **on-device PDF OCR in a PWA**. The PDF
engine is PDFium (WASM), and the app is hosted on Cloudflare (Workers + R2).
Each model gets a feasibility spike, then a browser port, then benchmarks
against the others.

## Current track: Indra OCR → offline PWA

Indra OCR (Datalab, Oct 2026) is a ~1M-parameter CTC recognizer plus a line
detector, a reading-order/layout model and an orientation model. The core set
is 8.7 MB of ONNX (18 MB with Chinese).

**Status: Stage 0 (research & architecture) done. It is feasible.** The models
run in onnxruntime-web with outputs matching native ORT, and PDFium WASM renders
pixel-identically to the Python reference.

| Doc | |
|---|---|
| [00 Research findings](docs/indra-pwa/00-research-findings.md) | what Indra is internally, measured WASM parity/speed, sizes, licensing, risks |
| [01 Architecture](docs/indra-pwa/01-architecture.md) | decisions, components, workers, packs/offline, Cloudflare, UI |
| [02 Implementation plan](docs/indra-pwa/02-implementation-plan.md) | stages S1–S10 with acceptance criteria and session prompts |
| [03 Output formats](docs/indra-pwa/03-output-formats.md) | Datalab-style md/html/json/chunks + JSONL, txt, searchable PDF, DOCX, CSV |
| [04 Python → TS port map](docs/indra-pwa/04-python-to-ts-port-map.md) | module inventory, OpenCV/numpy replacements, parity pitfalls |
| [Spike 00](lab/spikes/00-feasibility/) | reproducible evidence (`run.sh`) |

## Licenses

Lab code: see each package. Indra OCR code is Apache-2.0. **Indra model weights
are under a modified OpenRAIL-M license** (free for research, personal use and
organizations under $20M; not for competing with Datalab's API). Any deployment
of this lab must carry that license's notice and use restrictions. See research
findings §3.
