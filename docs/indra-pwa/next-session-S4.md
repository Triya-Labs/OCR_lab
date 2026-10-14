# Next session: start S4 (port Indra's OCR path to TypeScript)

Paste the prompt below into a new Claude Code session on this repository. It
is self-contained, but everything it cites is in the repo.

---

```text
We are building an offline PWA that runs Indra OCR (datalab-to/indra-ocr 0.3.1,
models v3.1) fully in the browser. Stages S0–S3 are done and merged into main
(PRs #1–#3). Work on branch `claude/indra-ocr-pwa-prototype-kv8hg0` (it currently
equals main). Your job is Stage S4: port the OCR path of the Python package to
TypeScript in `packages/indra-ts`, with exact parity against the recorded golden
data.

Read first, in this order:
1. CLAUDE.md (layout, commands, rules).
2. docs/indra-pwa/04-python-to-ts-port-map.md: §1 inventory, §2 numerics, §4
   porting order and gates, §5 upstream quirks to port as is, §6 platform
   findings from S3.
3. tools/reference/README.md: golden data format (steps, array refs, FULL and
   DET_OUT pairs).
4. docs/indra-pwa/02-implementation-plan.md: S4 section (deliverables and
   acceptance).

Setup:
- pnpm install && pnpm models  (model files into .cache/models, sha256-checked)
- Golden data is committed (tools/reference/golden). You only need the Python
  reference to read the original source or to add recorder hooks:
  cd tools/reference && python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
  && .venv/bin/python -I fetch_models.py
  Python source of truth: tools/reference/.venv/lib/python3.13/site-packages/indra_ocr/
  (pipeline.py, det_post.py, rec_preproc.py, line_mask.py, vocab.py, order_post.py,
  layout_post.py). If you change the recorder, run make_golden.py, then
  `make_golden.py --check` and `coverage.py --assert`.

Already done and reusable (do not rewrite):
- packages/indra-ts/src/imgops.ts: resize (INTER_AREA/LINEAR), warpAffine u8
  replicate and f32 constant, rotationMatrix2D, rot90, connectedComponents4.
  All are bit-exact with opencv-python 5.0.0.
- packages/indra-ts/src/pymath.ts: f32, roundHalfEven/pyRound, pyInt, numpy
  median, fmaF32, clampInt.
- packages/pdfium: renderGray(scale) is bit-identical to indra's render (use
  scale = 200/72, capped like document.page_scale with MAX_PAGE_PIXELS = 100e6).
- packages/ort: configureOrt({ wasmBinary }), Session.create/run, f32/i64/bool
  tensors. onnxruntime-web matches native onnxruntime (0 token-id mismatches).
- packages/golden: fixtures(), fixtureBytes(), goldenPages(fixture, config),
  configDir(), loadArray(dir, ref), modelBytes(name). In Node, the ORT wasm is
  readFileSync(require.resolve('onnxruntime-web/ort-wasm-simd-threaded.wasm')).

Port, in this order (each module gated by tests on golden step data before the
next one):
1. det_post.ts: page_to_input (pyRound sizes, INTER_AREA when scale < 1 else
   LINEAR, pad to a multiple of 32) and decode (sigmoid > 0.5, CC4, float32
   bincount means, CORE_X_SHRINK). Test: golden `detect_at` boxes from recorded
   det outputs (stored for digital-article/auto and scan-article/ocr), and
   run:det input sha256 from your page_to_input.
2. rec_preproc.ts + vocab.ts: crop_line (crop with white padding, out_w =
   max(8, min(4096, round(cw*32/ch))), AREA if ch > 32 else LINEAR, ink float32),
   pad_batch, width_batches (keep max_area = 64*640), Vocab.from_json (meta.json
   holds the vocab as a JSON string) and decode. Test: `crop_lines` crop
   sha256s, run:rec input batches, and `recognize` texts, confs and tokens.
3. order_post.ts + layout_post.ts: pure functions, so they must be exact. Cover
   line_features, decode_order (log P = -logaddexp(0,-a); insertion sweeps),
   order_xycut, order_top_down, _cluster (average linkage), decode_blocks_order,
   join_lines, split_blocks, _rows, _merge_wrapped, table_html (html.escape
   quote=False: only & < >), table_html_heads, heads_plausible, page_blocks,
   page_markdown. Test: feed each `reading_order` step's recorded boxes, texts
   and order-model arrays; expect the same order, then the same blocks and
   markdown as `final`.
4. pipeline.ts (OrtOCR, OCR path only): orientation (ORIENT_SIDE 768, turn only
   if p > 0.95), estimate_skew (needs numpy float32 pairwise sum: port numpy's
   pairwise_sum and check whether the reduction starts from the first element;
   arange values start + i*step), upright, detect + adaptive second pass,
   recognize with script routing only when script.onnx and rec_cjk.onnx are
   present, MIN_CONF 0.5, gutter_cuts, split_line, reading_order, assemble.
   Keep the table_heads re-split behind a flag that defaults to off (indra's
   load() never enables it). Math is S9: leave a hook only.
5. End to end, mode=ocr: a Node harness that renders each fixture page with
   packages/pdfium, runs the TS pipeline with onnxruntime-web, and writes
   `<out>/<fixture>/ocr/page-<i>.json` ({"final": ...} in the golden format),
   plus ocr-cjk where the golden has it. Score with
   tools/reference/.venv/bin/python -I tools/reference/compare.py <out> --configs ocr,ocr-cjk
   The gates: chars ≥ 0.995, box IoU ≥ 0.98 for ≥ 99% of lines, labels ≥ 0.98,
   markdown ≥ 0.98, exact source, rotation and note. Also port the scorer to TS
   (or wrap compare.py) so `pnpm test` can gate it.
6. Record a per-stage timing benchmark in lab/bench/ (Node, single-threaded
   WASM).

Rules: DOM-free code in packages/indra-ts. Exact dependency pins. Each ported
file starts with a header naming the Python file it came from and "Modified
from the original (Apache-2.0)". Commit per module with clear messages and
push to the branch. Do not open a PR unless I ask (I usually ask to merge each
stage as a PR). Run `pnpm format`, `pnpm typecheck` and `pnpm test` before
each push. If the stage does not fit one session, stop after step 3 with all
tests green and write lab/bench/HANDOFF.md with exact next steps.

Sandbox notes: Playwright uses the pre-installed Chromium (do not run
`playwright install`). When killing background servers, use a pattern that
cannot match your own shell command, e.g. pkill -f "[w]rangler dev".
```
