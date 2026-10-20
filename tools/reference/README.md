# Reference oracle: golden data from the pinned Python Indra OCR

The TypeScript port (`packages/indra-ts`, stages S4–S5, upgraded in S11) must
behave like `indra-ocr==1.1.2` with models v1.1.0 (HF `datalab-to/indra-ocr` @
`a1283c4b`, `docs/indra-pwa/06-indra-1.1-upgrade.md`). This folder runs that exact package on the
fixtures (`tools/fixtures`) and records **what every pipeline stage receives and
returns**, so the port can be tested one stage at a time
(`docs/indra-pwa/04-python-to-ts-port-map.md` §4).

```bash
cd tools/reference
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
.venv/bin/python -I fetch_models.py          # models from packages/packs/src/packs.json, sha256-checked
.venv/bin/python -I make_golden.py           # regenerate golden/ (≈2 min, single-threaded ORT)
.venv/bin/python -I make_golden.py --check   # same machine: must reproduce every file byte for byte
.venv/bin/python -I coverage.py --assert     # every required pipeline branch is hit
.venv/bin/python -I compare.py CANDIDATE     # score a candidate tree with the parity gates
```

| File | Role |
|---|---|
| `requirements.txt` | pinned toolchain (indra-ocr 1.1.2, onnxruntime 1.30.0, numpy 2.5.3, opencv 5.0.0, pypdfium2 5.14.0 / PDFium 156.0.8076) |
| `fetch_models.py` | the pack files from `packages/packs/src/packs.json` (from `.cache/models` when the sha256 matches, else downloaded at the pinned HF commit), laid out as `.models/core` (indra-core), `.models/scripts` (core + cjk + rtl + world: Python's default download) and `.models/math` (scripts + math: `--math`) |
| `make_golden.py` | the recorder: wraps indra-ocr's functions and ONNX sessions (the computation is untouched) |
| `coverage.py` | which branches the golden data exercises; `--assert` fails if a required one is missing |
| `compare.py` | parity scorer (char agreement, box IoU, block labels, markdown, exact source/rotation/note) |
| `unicode_tables.py` | writes `packages/indra-ts/src/unicode15.ts` (bidi classes L, R/AL, EN/AN; categories Cn, Mn/Me; East Asian width W/F) from this Python's `unicodedata`; `--check` verifies it |
| `pdfium_dump.py` | raw PDFium facts per fixture page (`golden/_pdfium`; a page with a `/Rotate` also as it reads after `set_rotation(0)`: `rotation0`) |
| `imgops_vectors.py` | OpenCV test vectors for the port's `imgops` (`golden/_imgops`) |

## Golden data format

```
golden/manifest.json                         toolchain versions, model + fixture sha256, sha256 of every file
golden/<fixture>/<config>/document.json      options, password, page count, or {"error": {"type": "InputError", ...}}
golden/<fixture>/<config>/page-<i>.json      {"final": {...}, "steps": [...], "session_runs": {...}}
golden/<fixture>/<config>/arrays/*.npy.gz    numpy arrays referenced from steps (gzip'd .npy)
```

**`final`** is the page exactly as `indra-ocr --format json` writes it (`page`,
`source`, `rotation`, `skew`, `vertical`, `note`, `lines` [`box`, `text`, `conf`],
`markdown`, `blocks` [`label`, `bbox`, `text`]), plus `text` and `timing_keys`
(which stages ran; timing values are not deterministic).

## Configurations

| Config | Models | Level | |
|---|---|---|---|
| `auto`, `ocr` | core | full | the app's default install; `script.onnx` is present but unused (no group recognizer) |
| `text`, `auto-furniture` | core | final | |
| `auto-nopass` | core | final | the encrypted fixture without its password (InputError) |
| `auto-scripts`, `ocr-scripts` | scripts | full | script routing, group recognizers and their LMs |
| `auto-math`, `ocr-math` | math | full | math pack (with the scripts groups, as Python's `--math` download) |

**`steps`** (configs at level "full") is the ordered list of stage records for
the page:

Each step is recorded **after** its call returns, so a call's inner steps come
before it (`run:orient` before `orientation_probs`, `tidy_lines` before
`assemble`).

| step | recorded |
|---|---|
| `render` | `scale` (px/pt), `rotation` (the page's `/Rotate` at render time: 0 after `set_rotation(0)`), `shape`, `sha256` of the uint8 gray render |
| `textlayer` | its arguments `turn`, `frame` (null: as `turn`), `gray` (shape + sha256 of the check render it got, turned), and the result: `trusted`, `reason`, `size`, `stats` (as returned: `chars`, `rotated`, `bad`, `quarters`, `off_page`, `steps` [down, right], `turn`, `frame`, `visual_rtl`, `no_ink`), `runs` and `rotated` runs [`bbox`, `text`, `quarter`, `seq`, `chars` [char, x0, y0, x1, y1]] |
| `page_turn` / `vertical_layout` | document.py's decisions: `k` (with the `quarters` and `chars` it saw) / `vertical` (with `steps`) |
| `readable` | whether the recognizers know the layer's letters (`letters`: how many) |
| `assign_runs` | `k`, `lost`, `tokens` per detected line [char, x, run seq] |
| `box_groups` / `layer_agrees` | the legacy-font check: the picked lines (`pick`: indices into the page's `detect` boxes), `groups`, `sure`; then `agree` per line and the `verdict` |
| `preview` | the page shrunk to ≤1600 px (`side`, `input_shape`, `shape`, `sha256`) |
| `estimate_skew` | `side`, `input` (shape + sha256: the preview, the deskewed preview turned, or the page), `angle` |
| `orientation_probs` / `orientation` | orient.onnx's 5 probabilities (float32 values) and the `input` hash / the quarter turns `k` (4 = VERTICAL) |
| `turn` | `_turn`: `k`, `angle_in`, `preview` (whether the angle was measured again on the turned preview), the result `skew` and page `shape` + `sha256` |
| `detect_at` | each detection pass: `long_side`, `scale`, raw `boxes` [x0, y0, x1, y1, score] in detector input px |
| `detect` / `detect_all` | final `boxes` in page px (after the adaptive pass and clipping) / the `pictures` (always empty: v1.1.0's det.onnx has 3 channels) |
| `line_darkness` | `boxes`, `dark` per box (light text on a dark ground: read inverted) |
| `crop_lines` | `height`, `window` (3: rec.onnx's tall window), `masked`, `dark` (as passed; null: decided per crop), `boxes`, per-crop `width`, `height`, `sha256` (float32 ink map) |
| `line_groups` | per line the routed `groups` (base / cjk / rtl / world) and whether the router is `sure` (p > 0.95) |
| `beam_search` | every LM call: `lm` (base / cjk / world), `alpha`, `beta`, `beam`, `blank_skip`, `cand_floor`, the inputs `blank`, `topv`, `topi` (arrays, always stored) and the result `ids` + `steps` |
| `recognize` | `vertical`, `boxes`, per line `text`, `conf`, `tokens` [vocab id (base) or char (groups, math), page x] |
| `gutter_cuts` | per-line x positions of column-gutter cuts |
| `tidy_lines` | `rtl`, `space` (the space token id), `input` and `output` lines (`boxes`, `texts`, `conf`, `tokens`) |
| `xycut_blocks` | vertical pages: `boxes`, `min_gap`, `blocks` (line indices in reading order) |
| `reading_order` | its input `boxes` (mirrored on a right-to-left page), `texts`, `wh`, the resulting `order`, and the order model's `a`, `cls`, `same`, `tab` |
| `assemble` | `wh`, `vertical`, `page_rtl` (more RTL than other letters: order on mirrored boxes), `lines_in` / `lines_out`, `pictures`, `note` |
| `math_flags` / `math_read` | math configs |
| `run:<model>` | every ONNX call (`det`, `rec`, `order`, `orient`, `script`, `rec_cjk`, `rec_rtl`, `rec_world`, math): `inputs` and the requested `outputs` as array refs (`math_dec_step` is only counted, in `session_runs`) |

An **array ref** is `{"dtype", "shape", "sha256", "file"?}`, where the sha256 is
over the C-contiguous little-endian bytes. Arrays up to 50,000 elements are stored.
For the pairs in `FULL` (`digital-article/auto`, `scan-article/ocr`,
`digital-tables/auto`, `scan-tiny-text/ocr`, `scan-chinese/auto-scripts`,
`scan-arabic/ocr-scripts`), every array is stored except the detector map; that
map (about 2 MB per page) is stored only for `digital-article/auto` and
`scan-article/ocr`. Larger arrays elsewhere are recorded by hash only.

Floats are written losslessly: float32 values as the exact Python float, and
PDFium's float64 char boxes as is.

## Using it from the port (S4/S5)

- Integer and uint8 results (renders, boxes after rounding, token ids, orders,
  labels) should match **exactly**. Float hashes are only a hint: ONNX Runtime
  differs in the last bits between builds (WASM vs native, and between x86 CPU
  types). Compare float arrays with a tolerance (≈1e-4) and gate on the
  end-to-end metrics in `compare.py`.
- Pure post-processing (`order_post`, `layout_post`, `assign_runs`, `split_line`,
  `tidy_lines`, `xycut_blocks`, `rtl.flip`, the LM `beam_search`) can be tested
  exactly by feeding the recorded inputs and logits, independent of the models.
- The TS harness writes the same `<fixture>/<config>/page-<i>.json` layout (at
  least `final`), so `compare.py` scores it directly.

## Upstream behaviours found while building this

1. **Table heads are off.** `indra_ocr.load()` never sets `table_heads=True`, so
   the order model's table logits are ignored, and the "split table lines into
   cells, run the order model again" branch never runs. Tables come from
   geometry (`table_html`). Port the branch behind a flag, but parity runs never
   use it.
2. **Forms.** No PDFium form environment, so AcroForm widgets are not drawn.
3. **Render size.** pypdfium2 sizes the bitmap as `ceil(width_pt * scale)`, not
   `round`.
4. **Pictures are dormant.** v1.1.0's `det.onnx` has 3 output channels, so
   `_pic` stays None, `detect_all` returns no pictures and `picture_boxes` never
   runs (no `Picture` blocks, no `![](picture-k)`). Port it; parity cannot test it.
5. **The char-angle bug is fixed** (0.3.1's item 1): `/Rotate 90` pages whose
   content is drawn turned back read upright now, so `digital-rotated` p0 is read
   from its text layer (`source: text`).
6. **`quarters` and `chars` count characters off the page.** `page_turn` sees
   characters outside the crop/media box too: `digital-rotated` p2 (its text is
   drawn outside its own media box) takes the `page_turn` path (`k = 3`,
   `set_rotation(0)`), finds no visible run either way, and falls back to OCR.
7. **Vertical OCR reads nothing on our synthetic page.** orient.onnx says
   VERTICAL (p = 0.999) on `scan-vertical-ja`, the page is turned and every
   column goes to `rec_cjk`, but rec_cjk's confidence on the turned columns is
   0.37–0.49 (< MIN_CONF), so every line comes back empty (both turn directions
   and both CJK fonts tried; a horizontal line of the same text reads at 0.98).
   The vertical geometry (turn, `xycut_blocks`, boxes mapped back) is still
   recorded; the text-layer vertical path (`digital-vertical-ja`) has text.
8. **Legacy-font check needs a group recognizer.** With core models `box_groups`
   returns "base" for every line, so every line agrees and a legacy layer is
   trusted (`digital-legacy-hindi/auto`: Latin junk); with scripts the router
   sends the Devanagari image to world and the page goes to OCR (NOT_THE_PAGE).
9. **Stray jamo.** NFC composes only well-formed jamo sequences: on
   `scan-korean`, rec_cjk reads one syllable as `ᄒ` + `ᆷ` (no vowel), which NFC
   leaves as two jamo (`진ᄒᆷ과`).

## Platform notes (pypdfium2 vs PDFium WASM)

- Both are PDFium 156, but they ordered the text-page characters of a
  right-to-left layer with `/ActualText` differently when a neutral (`،`, `.`)
  ended an RTL word: pypdfium2 put it after the word, `@embedpdf/pdfium` 2.15.1
  before it. `digital-arabic-visual` therefore has no neutral punctuation next to
  RTL letters (it still trips VISUAL_RTL: 1.0 of 300+ pairs step right), and both
  bindings agree on it code for code.
- PDFium itself reorders right-to-left text into logical order (per line, by its
  own bidi pass), however the content stream orders the glyphs; only
  `/ActualText` spans produce a layer in visual order.
