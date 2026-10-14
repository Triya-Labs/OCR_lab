# Next session: start S7 (the PWA UI: first usable offline prototype)

Paste the prompt below into a new Claude Code session on this repository. It
is self-contained, but everything it cites is in the repo.

---

```text
We are building an offline PWA that runs Indra OCR (datalab-to/indra-ocr 0.3.1,
models v3.1) fully in the browser. Stages S0–S6 are done and merged into main:
the TypeScript port reproduces the Python package in every non-math mode, and
S6 runs it in the browser in a pool of page workers (streamed results,
cancellation, recycling), with Playwright proving browser parity on 30 pages.
Your job is Stage S7: the UI that makes it a usable offline prototype.

Read first, in this order:
1. CLAUDE.md (layout, commands, rules).
2. docs/indra-pwa/01-architecture.md: §8 UI (layout sketch, block colours,
   Lab route, About/Licenses), §4 engine contract, §5 pool, §6 packs.
3. docs/indra-pwa/02-implementation-plan.md: S7 section (deliverables,
   acceptance), and S6's Delivered/Found notes.
4. lab/bench/README.md, S6 section (pool shapes and worker memory).

Already done and reusable (do not rewrite):
- apps/web/src/hooks/useOcr.ts + runtime/ocr.ts: run a document through the
  pool (PagePool from packages/engine-api), streaming PageResult (lines with
  boxes in render pixels at size.renderScale, blocks with labels and lineIdx,
  markdown, timings) and per-page stages; cancel.
- The viewer worker (render, thumbnails), the packs installer and offline
  panel, the S6 results pane (Preview/Markdown/Timings, minimal: extend it).
- e2e/helpers.ts, e2e/long-doc.ts, local R2 seeding (e2e/seed-r2.mjs): OCR
  tests run without network.

Deliverables (S7 in the plan): open PDF (picker, drag-drop, file handler,
share target with a service-worker POST handler), password prompt; the
first-run offline install flow and settings (packs, storage, remove,
persistence); the options bar (mode, dpi, CJK, math disabled until S9,
furniture, PDF order, image OCR, page range) with Run/Cancel; a status bar
(pages/s, ETA, pool shape); the viewer with thumbnails and per-page state, a
zoomable page and overlays (blocks + labels, lines, reading order,
low-confidence), block-to-output cross-highlighting; result tabs (rendered and
sanitized markdown preview, Markdown, JSON as Indra JSONL, Text, Lines with
conf, Timings); opt-in history in IndexedDB; the About/Licenses page keeps the
model license notice and use restrictions. Consider exposing the pool shape in
settings, with the memory guard updated to the measured ~280 MB per worker.

Acceptance: Playwright covers the offline flow end to end (cold visit, install
packs, go offline, reload, process a fixture PDF, see results and overlays).
Write the manual device checklist in lab/bench/devices.md (Chrome desktop,
Android Chrome, iOS Safari). Deploy to the preview environment only if
credentials exist.

Rules: exact dependency pins (no new dependency younger than two weeks); user
documents never leave the device; keep edge/src/headers.ts and
apps/web/public/_headers in sync (COOP/COEP on). Run pnpm format, pnpm
typecheck, pnpm test and pnpm e2e before each push; commit per piece. Do not
open a PR unless asked. If the stage does not fit one session, stop at a green,
coherent point and write lab/bench/HANDOFF.md with exact next steps.
```
