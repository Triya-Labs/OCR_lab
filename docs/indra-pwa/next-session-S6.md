# Next session: start S6 (worker runtime: pool, scheduling, streaming)

Paste the prompt below into a new Claude Code session on this repository. It
is self-contained, but everything it cites is in the repo.

---

```text
We are building an offline PWA that runs Indra OCR (datalab-to/indra-ocr 0.3.1,
models v3.1) fully in the browser. Stages S0–S5 are done and merged into main:
packages/indra-ts reproduces the Python package on every fixture in every
non-math mode (auto, ocr, text), in Node on onnxruntime-web. Your job is Stage
S6: run that pipeline in the browser, in a pool of page workers, with streaming
per-page results, cancellation and recycling.

Read first, in this order:
1. CLAUDE.md (layout, commands, rules).
2. docs/indra-pwa/01-architecture.md: §4 engine contract, §5 page worker
   internals (pool sizing, memory rules, recycling, MAX_PAGE_PIXELS in the
   browser), §6 packs.
3. docs/indra-pwa/02-implementation-plan.md: S6 section (deliverables and
   acceptance), and the S4/S5 "Found" notes.
4. lab/bench/README.md: where the time goes (deskew estimation and the
   recognizer runs dominate; one WASM thread).

Already done and reusable (do not rewrite):
- packages/indra-ts: Converter (document.ts) with pdfPage(doc, i) per page,
  OrtOCR (pipeline.ts) on an injected OcrSession interface, PageLike/DocLike/
  PdfOpener structural interfaces. parity/harness.ts shows the Node wiring
  (sessions via packages/ort, documents via packages/pdfium) to mirror in a
  worker.
- packages/ort (configureOrt from the runtime pack's wasm bytes, Session),
  packages/pdfium, packages/packs (installed packs in Cache Storage).
- apps/web/src/workers/engine.worker.ts (Comlink): loads PDFium and ORT from
  the packs and runs every model (engine check). Extend or split it rather
  than starting over.

Deliverables (S6 in the plan): a page worker implementing the engine contract
for Indra (open document with password, process page i through
Converter.pdfPage, per-stage progress events), the pool in
apps/web/src/runtime (sizing per architecture §5, page queue, results
streamed out of order and displayed in order, AbortSignal cancellation that
terminates a hung worker, recycling after N pages, error pages that do not stop
the document), and DocumentResult assembly. Keep packages/indra-ts DOM-free.

Acceptance: Playwright against wrangler dev with local R2 (pnpm e2e): a 30-page
fixture processes with pages arriving out of order but shown in order; cancel
works mid-run; the heap stays bounded over 3 consecutive documents; and the
browser's markdown for a few fixture pages equals the golden markdown (the
same parity as Node). Record a browser timing in lab/bench next to the Node one.

Rules: exact dependency pins; user documents never leave the device; keep
edge/src/headers.ts and apps/web/public/_headers in sync (COOP/COEP on). Run
pnpm format, pnpm typecheck and pnpm test before each push; commit per piece.
Do not open a PR unless asked. If the stage does not fit one session, stop at a
green, coherent point and write lab/bench/HANDOFF.md with exact next steps.
```
