# Next session: start S9 (hardening, performance, math)

Paste the prompt below into a new Claude Code session on this repository. It
is self-contained, but everything it cites is in the repo.

---

```text
We are building an offline PWA that runs Indra OCR (datalab-to/indra-ocr 0.3.1,
models v3.1) fully in the browser. Stages S0–S8 are done: the TypeScript port
reproduces the Python package in every non-math mode, S6 runs it in a pool of
page workers, S7 is the offline UI, and S8 exports every format (Datalab-style
markdown/HTML/JSON/chunks, Indra JSONL, text, DOCX, XLSX/CSV, searchable PDF,
ZIP) from packages/formats. Your job is Stage S9: hardening and performance,
math first.

Read first, in this order:
1. CLAUDE.md (layout, commands, rules).
2. docs/indra-pwa/02-implementation-plan.md: the S9 section, then S6–S8
   Delivered/Found (pool memory, the speed-first pool default).
3. docs/indra-pwa/04-python-to-ts-port-map.md (math.py is the one unported
   module; §2 and §7 on numpy dtypes) and tools/reference/README.md (the
   auto-math and ocr-math golden configs already exist).
4. lab/bench/README.md (the recorded numbers to beat).

Deliverables (S9 in the plan): port math.py (the math pack: classifier, encoder,
KV-cache decode loop with early stop) with golden parity on the math fixture,
enable the Math option (pack install, UI toggle; inline `$…$` and display
`$$…$$` already flow through the formats); then the experiments, each with a
result note in lab/bench/ (WebGPU EP for det/orient/rec, a reduced-operator ORT
build, .ort models, recognizer batching for WASM, skipping script.onnx on Latin
pages), and an opt-in "copy diagnostics" button (no telemetry by default).

Rules: exact dependency pins (no new dependency younger than two weeks; check
licenses); user documents never leave the device; keep edge/src/headers.ts and
apps/web/public/_headers in sync (COOP/COEP on). Ported code must match the
pinned Python package (golden parity). Run pnpm format, pnpm typecheck, pnpm
test and pnpm e2e before each push; commit per piece. Do not open a PR unless
asked. If the stage does not fit one session, stop at a green, coherent point
and write lab/bench/HANDOFF.md with exact next steps.
```
