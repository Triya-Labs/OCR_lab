# S11: Indra OCR 1.1 (indra-ocr 1.1.2, models v1.1.0) ✅

Status: done (results in [02-implementation-plan.md](02-implementation-plan.md)
§S11, findings in the port map §9, numbers in `lab/bench/README.md` §S11).

Datalab released Indra OCR 1.1 (Oct 19, 2026): new and retrained models, four
recognizers routed by a line classifier, n-gram language models for unsure
lines, right-to-left and vertical pages, and a reworked text-layer path. This
stage moves the lab from indra-ocr 0.3.1 + models v3.1 to **indra-ocr 1.1.2 +
models v1.1.0**, with the same rule as before: the TypeScript port matches the
pinned Python package (golden-fixture parity), and the app stays offline-first.

## Pins

| What | Before | Now |
|---|---|---|
| Python package (oracle) | indra-ocr 0.3.1 | **indra-ocr 1.1.2** (1.1.0 + legacy-font check, `box_groups`) |
| Models (HF `datalab-to/indra-ocr`) | tag v3.1 @ d7c839c8 | **tag v1.1.0 @ a1283c4b42a273c09480ad50e71461daff50fcc7** (same files as `main` @ bd02167f) |
| Pack prefix | `indra/v3.1` | `indra/v1.1` |

`model.safetensors` (rec.onnx's float weights, for the Hub parameter count) is
not used by the package and is not packed.

## Packs (`packages/packs/src/packs.json`)

| Pack | Files | MB | |
|---|---|---|---|
| `indra-core@v1.1` | det, rec (tall window), order, orient, **script**, **lm.npz**, meta.json, LICENSE | 25.0 | required |
| `indra-cjk@v1.1` | rec_cjk, lm_cjk.npz | 29.1 | optional |
| `indra-rtl@v1.1` | rec_rtl | 4.8 | optional |
| `indra-world@v1.1` | rec_world, lm_world.npz | 17.3 | optional |
| `indra-math@v1.1` | mathcls, math_enc, math_dec_init, math_dec_step, math_meta.json (unchanged bytes) | 19.9 | optional |

`script.onnx` is in core: it is only used when a group recognizer is present
(Python: `self.groups` non-empty), and every group pack needs it. Python's
default download is core + cjk + rtl + world (76 MB); `--math` adds math.

## What changed upstream (0.3.1 → 1.1.2), by module

Model I/O: `det.onnx` out `[1,3,h,w]` (no picture channel in v1.1.0, so the
picture path is dormant but ported); `rec.onnx` input `[B,1,96,W]`
(`meta.rec_window = 3`), the group recognizers `[B,1,32,W]`; every recognizer
outputs `ids, conf, lengths, blank, topv[B,T,8], topi[B,T,8]`; `script.onnx`
`p[B,4]` in `meta.script_groups = [base, cjk, rtl, world]`; `orient.onnx`
`p[B,5]` (class 4 = VERTICAL). `meta.lm_params`: cjk and world alpha 0.2,
beta 1.5, gate 0.95 (base: 0.5 / 1.5 / 0.9).

- **pipeline.py**
  - Script routing: `line_groups` (argmax of script.onnx over `script_groups`;
    a group without its recognizer → base; `sure = p > ROUTE_SURE 0.95`).
    Unsure non-base lines are read by base **and** their group; the higher
    confidence wins (`best_conf`, strict `>`; base runs first). Group tokens
    are characters. `box_groups(gray, boxes)` (used by document.py).
  - Tall window: rec.onnx reads `crop_lines(..., window=3)`; script and the
    group recognizers read the window-1 crops. `line_darkness` decided once per
    box when window > 1.
  - LM beam search (`lm.py`) for lines with `MIN_CONF <= conf < gate`, per
    session (`lms[id(sess)]`); token x from the beam's emit steps.
  - `_decode` of group tokens: NFC (Hangul jamo), `rtl.flip` with the page's
    direction when the text has RTL letters.
  - Deskew: ±45° (coarse 2° on a half-size thumbnail, top-2 + 0 refined at
    0.5° then 0.1°), on `preview()` (≤1600 px, INTER_AREA); orientation reads
    the deskewed preview; after a quarter turn the angle is measured again on
    the turned preview. `__call__` → `_read(gray, k, a, small)` → `_turn`.
  - VERTICAL pages (orient class 4): turned a quarter turn CCW, every line to
    rec_cjk, order/blocks from `xycut_blocks` (grid classes masked to -1e4),
    note `order=xycut`, boxes mapped back `(x, y) → (W - y, x)`, rotation 0,
    `Page.vertical = True`.
  - RTL pages (more RTL than other letters): reading order, blocks, cells and
    markdown run on boxes mirrored left↔right (`geo`), blocks mapped back.
  - `tidy_lines` after `split_line`: drops leader-only lines, joins lone list
    markers to their item.
  - `pdf_order` / `content_order` / `pdf_order_coherent` are **gone**: the
    order model always orders text-layer lines.
  - Pictures (`picture_boxes`, `Page.pictures`, `![](picture-k)` in markdown,
    `Picture` blocks): only with a 4-channel det.onnx (not v1.1.0).
- **rec_preproc.py**: `is_dark_line` (histogram percentiles, numpy lerp),
  `crop_line(window, dark)`: light-on-dark lines are read inverted, padding
  with 0 instead of 255.
- **lm.py** (new): `NgramLM` (backoff tables, uint64 keys, `bits` per token,
  history length tag in the top 3 bits) and `beam_search` (CTC prefix beam
  search, beam 8, cand floor 3e-3, blank skip 0.999).
- **rtl.py** (new): `is_rtl`, `has_rtl`, `rtl_base`, `flip`, clusters,
  mirroring; `normalize`/`visual_label` are training-only.
- **vocab.py**: `jamo` vocabularies decode with NFC.
- **order_post.py**: `display_len` (East Asian W/F count twice) in the text
  features, CJK sentence ends, `xycut_blocks`.
- **layout_post.py**: `balance_math` removed (it was unused), `_block_part`
  split out, pictures slotted into the markdown.
- **textlayer.py**: `code_point` (UTF-16 surrogate pairs), `_quarter` per
  char (with the `F L F` fix: the old char-angle sign bug, README "Upstream
  behaviours" 1, is fixed upstream), `stats.quarters`, `stats.steps`
  (down/right), runs cut where the quarter turn changes, `TextLine.quarter` /
  `seq`, `TextLayer.rotated`, `turn` / `frame`, `visual_rtl_frac` →
  `VISUAL_RTL` (untrusted), `vertical_layout`, `page_turn`.
- **document.py**: sideways pages (`page_turn`, reading without `/Rotate` when
  that alone turns the text), vertical text layers, `readable` over every
  group vocab (Hangul by jamo), legacy-font check (`box_groups` on up to 6
  lines, `NOT_THE_PAGE`), sideways runs as their own lines, `assign_runs` by
  `run.seq`, `max_pages < 0` is an error.

## Golden configs (tools/reference)

| Config | Models | Notes |
|---|---|---|
| `auto`, `ocr` (full), `text`, `auto-furniture`, `auto-nopass` (final) | core | script.onnx present but unused (no group) |
| `auto-scripts`, `ocr-scripts` (full) | core + cjk + rtl + world | Python's default download; replaces `auto-cjk` / `ocr-cjk` |
| `auto-math`, `ocr-math` (full) | scripts + math | Python's `--math` download |

New fixtures cover: Arabic and Hebrew scans (RTL page order, two columns),
an Arabic text layer in logical and in visual order, Devanagari / Thai (world),
Korean (jamo → NFC), vertical Japanese (scan and text layer), a sideways table
(with and without `/Rotate`), light-on-dark lines, list markers and dot
leaders, a page tilted ~30°, characters above U+FFFF in a text layer, and a
legacy-font layer if one can be built.

## Contract between the port and the app

```ts
// packages/indra-ts
interface OcrModels { det; rec; order?; orient?; script?: OcrSession | null;
  groups?: Partial<Record<'cjk' | 'rtl' | 'world', OcrSession>> }
interface OcrMeta { det_long_side; rec_height; vocab; rec_window?: number;
  script_groups?: string[]; lm_params?: Record<string, {alpha?; beta?; gate?}>;
  [k: `vocab_${string}`]: string }
new OrtOCR(models, meta, { vocab, groups?: Record<string, Vocab> },
  { furniture?, math?, lms?: Partial<Record<'base'|'cjk'|'rtl'|'world', NgramLM>> })
NgramLM.fromNpz(bytes: Uint8Array): NgramLM
Page.vertical: boolean; Page.pictures (Picture blocks)
// lab extra (not in Python, no effect on output): per page, the groups the
// classifier saw for which no recognizer was loaded, e.g. { rtl: 12 }
Page.unroutedGroups?: Record<string, number>
```

App: `EngineOptions.pdfOrder` is removed; `cjk: boolean` becomes
`scripts: ('cjk' | 'rtl' | 'world')[]` (the group packs to load);
`PageResult.vertical`; a page note when lines of a script without its pack were
read by the base recognizer, offering the pack.

## Tracks (file ownership while they run in parallel)

1. **Oracle**: `tools/reference/**`, `tools/fixtures/**` (and their golden).
2. **Port, OCR path**: `packages/indra-ts/src/{pipeline,rec_preproc,vocab,
   order_post,layout_post,rtl,lm,unicode15}.ts`, `index.ts`, their tests.
3. **Port, text layer + document**: `packages/indra-ts/src/{textlayer,document}.ts`,
   `packages/pdfium/**`, `packages/indra-ts/parity/**`, their tests.
4. **App**: `packages/{packs,engine-api,formats}/**`, `apps/web/**`, `edge/**`,
   `e2e/**`, `tools/fetch-models.mjs`.

## Gates

`pnpm typecheck`, `pnpm test`, `pnpm format:check`; `make_golden.py --check`
and `coverage.py --assert`; `pnpm parity` scored by `compare.py` against the
new golden (exact source / rotation / vertical / note, char agreement, boxes,
labels); `pnpm e2e` offline; `pnpm bench` recorded in `lab/bench/`.
