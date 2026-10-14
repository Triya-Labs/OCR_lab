# Next session: start S8 (output formats)

Paste the prompt below into a new Claude Code session on this repository. It
is self-contained, but everything it cites is in the repo.

---

```text
We are building an offline PWA that runs Indra OCR (datalab-to/indra-ocr 0.3.1,
models v3.1) fully in the browser. Stages S0–S7 are done and merged into main:
the TypeScript port reproduces the Python package in every non-math mode, S6
runs it in a pool of page workers, and S7 is the usable offline prototype
(options, viewer with overlays and block ⇄ output highlighting, result tabs,
share target, opt-in history). Your job is Stage S8: the output formats.

Read first, in this order:
1. CLAUDE.md (layout, commands, rules).
2. docs/indra-pwa/03-output-formats.md (every format, what it must match).
3. docs/indra-pwa/02-implementation-plan.md: S8 section, S7 Delivered/Found.
4. packages/engine-api/src/outputs.ts (markdown, text and Indra JSONL already
   exist; follow the run's page order) and apps/web/src/ui/ResultsPane.tsx
   (the HTML and Chunks tabs are placeholders; add an Export menu).

Already done and reusable (do not rewrite): PageResult blocks carry label,
bbox (render pixels at size.renderScale), text, lineIdx and their own
markdown part; the preview renderer (apps/web/src/markdown.ts, sanitized);
downloads are local blobs (apps/web/src/download.ts).

Deliverables (S8 in the plan): Datalab-style HTML and JSON block tree, Chunks,
searchable PDF (PDFium invisible text, ocr/hybrid pages only), DOCX, CSV/XLSX
per table, and a ZIP of everything; lazy chunks for the heavy libraries, still
cached for offline use after first use. Tests per format (golden-style where a
Python/Datalab equivalent exists; structural otherwise), and an e2e export
check offline.

Rules: exact dependency pins (no new dependency younger than two weeks; check
licenses); user documents never leave the device; keep edge/src/headers.ts and
apps/web/public/_headers in sync (COOP/COEP on). Run pnpm format, pnpm
typecheck, pnpm test and pnpm e2e before each push; commit per piece. Do not
open a PR unless asked. If the stage does not fit one session, stop at a green,
coherent point and write lab/bench/HANDOFF.md with exact next steps.
```
