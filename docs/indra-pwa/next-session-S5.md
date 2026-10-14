# Next session: start S5 (text-layer path and the auto / text modes)

Paste the prompt below into a new Claude Code session on this repository. It
is self-contained, but everything it cites is in the repo.

---

```text
We are building an offline PWA that runs Indra OCR (datalab-to/indra-ocr 0.3.1,
models v3.1) fully in the browser. Stages S0–S4 are done and merged into main.
S4 ported the OCR path to TypeScript (packages/indra-ts): every fixture page in
mode=ocr reproduces the Python output (identical boxes, texts, blocks and
markdown). Your job is Stage S5: port the PDF text-layer path and the document
driver (modes auto | ocr | text), with exact parity against the golden data.

Read first, in this order:
1. CLAUDE.md (layout, commands, rules).
2. docs/indra-pwa/04-python-to-ts-port-map.md: §1 (textlayer.py, document.py
   rows), §3 PDFium binding needs, §5 upstream quirks (the char-angle sign is
   ported as is), §7 numerics findings from S4 (numpy scalar promotion, float32
   reductions, Python str semantics: reuse pymath.ts / pystr.ts).
3. tools/reference/README.md: golden steps `textlayer` (trusted, reason, size,
   stats, runs with per-char boxes) and `assign_runs` (k, lost, tokens).
4. docs/indra-pwa/02-implementation-plan.md: S5 section.

Setup:
- pnpm install && pnpm models
- Python reference (to read the source): cd tools/reference && python3 -m venv
  .venv && .venv/bin/pip install -r requirements.txt && .venv/bin/python -I
  fetch_models.py. Source of truth: tools/reference/.venv/lib/python3.13/
  site-packages/indra_ocr/textlayer.py and document.py.

Already done and reusable (do not rewrite):
- packages/pdfium: open (typed errors: password/format), page size/rotation,
  renderGray, textPage (unicode, angle, charBox), pageToDevice, objects(depth)
  with text render modes. Bit-identical to pypdfium2 5.14.0 on every fixture.
- packages/indra-ts: OrtOCR (pipeline.ts) with detect, recognize, and
  assemble(wh, boxes, rec, t, { contentOrder, pdfOrderCoherent }): the
  text-layer tokens (char, x, content index) and the content-order branch are
  already handled; pass the ported pdf_order_coherent. Assembler.decodeTokens
  is OrtOCR._decode. pystr.ts has Python str predicates, strip/split, round.
- packages/indra-ts/parity: harness.ts (ocrFixture: the mode=ocr page driver,
  to be replaced by document.ts), score.ts (port of compare.py), cli.ts
  (pnpm parity), bench.ts (pnpm bench). test/order_layout.test.ts already
  assembles text-layer pages from recorded assign_runs tokens, with an oracle
  for pdf_order_coherent: switch it to the real function.

Port, in this order (each gated by tests before the next):
1. textlayer.ts: bad_char_count, _device_affine (pageToDevice), extract_runs,
   invisible_text_frac, no_ink_frac (on the 72-dpi check render),
   read_text_layer (trust verdict + reason), order_backtracks,
   pdf_order_coherent. Test: every golden `textlayer` step (trusted, reason,
   size, stats, runs and per-char boxes exactly).
2. document.ts: readable, right_to_left (a small generated bidi table for
   R/AL/L), assign_runs, Converter (page_scale with MAX_PAGE_PIXELS, pdf_page,
   _text_page incl. hybrid OCR of empty lines, convert with password,
   max_pages, InputError for unreadable/locked files, _safe error pages).
   _read_math stays a hook (S9). Test: every golden `assign_runs` step exactly.
3. End to end: extend the harness to every non-math config (auto, ocr, text,
   auto-furniture, auto-cjk, auto-nopass) through document.ts, and gate all of
   them in test/e2e.test.ts. Score with pnpm parity and with
   tools/reference/.venv/bin/python -I tools/reference/compare.py .work/parity
   (no --configs filter except the math ones). Gates as in S4, plus exact
   source, rotation and note, and the same InputError for encrypted/auto-nopass.
4. Update the benchmark (lab/bench) with an auto-mode run: the digital-page
   budget in architecture §10 is 400 ms.

Rules: DOM-free code in packages/indra-ts (src is type-checked without the DOM
lib). Exact dependency pins. Each ported file starts with a header naming the
Python file and "Modified from the original (Apache-2.0)". Commit per module
and push. Run pnpm format, pnpm typecheck and pnpm test before each push. Do not
open a PR unless asked. If the stage does not fit one session, stop after
step 2 with all tests green and write lab/bench/HANDOFF.md with exact next steps.
```
