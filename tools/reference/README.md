# Reference oracle: golden data from the pinned Python Indra OCR

The TypeScript port (`packages/indra-ts`, stages S4–S5) must behave like
`indra-ocr==0.3.1` with models v3.1. This folder runs that exact package on the
fixtures (`tools/fixtures`) and records **what every pipeline stage receives and
returns**, so the port can be tested one stage at a time
(`docs/indra-pwa/04-python-to-ts-port-map.md` §4).

```bash
cd tools/reference
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
.venv/bin/python -I fetch_models.py          # models from packages/packs/src/packs.json, sha256-checked
.venv/bin/python -I make_golden.py           # regenerate golden/ (≈35 s, single-threaded ORT)
.venv/bin/python -I make_golden.py --check   # same machine: must reproduce every file byte for byte
.venv/bin/python -I coverage.py --assert     # every required pipeline branch is hit
.venv/bin/python -I compare.py CANDIDATE     # score a candidate tree with the parity gates
```

| File | Role |
|---|---|
| `requirements.txt` | pinned toolchain (indra-ocr 0.3.1, onnxruntime 1.30.0, numpy 2.5.3, opencv 5.0.0, pypdfium2 5.13.0 / PDFium 153.0.7999) |
| `fetch_models.py` | downloads the pack files at the pinned HF commit, verifies their sha256, and builds `.models/{core,cjk,math}` |
| `make_golden.py` | the recorder: wraps indra-ocr's functions and ONNX sessions (the computation is untouched) |
| `coverage.py` | which branches the golden data exercises; `--assert` fails if a required one is missing |
| `compare.py` | parity scorer (char agreement, box IoU, block labels, markdown, exact source/rotation/note) |
| `unicode_tables.py` | writes `packages/indra-ts/src/unicode15.ts` (bidi classes, unassigned code points) from this Python's `unicodedata`; `--check` verifies it |

## Golden data format

```
golden/manifest.json                         toolchain versions, model + fixture sha256, sha256 of every file
golden/<fixture>/<config>/document.json      options, password, page count, or {"error": {"type": "InputError", ...}}
golden/<fixture>/<config>/page-<i>.json      {"final": {...}, "steps": [...], "session_runs": {...}}
golden/<fixture>/<config>/arrays/*.npy.gz    numpy arrays referenced from steps (gzip'd .npy)
```

**`final`** is the page exactly as `indra-ocr --format json` writes it (`page`,
`source`, `rotation`, `skew`, `note`, `lines` [`box`, `text`, `conf`],
`markdown`, `blocks` [`label`, `bbox`, `text`]), plus `text` and `timing_keys`
(which stages ran; timing values are not deterministic).

**`steps`** (configs at level "full") is the ordered list of stage records for
the page:

| step | recorded |
|---|---|
| `render` | `scale` (px/pt), `shape`, `sha256` of the uint8 gray render (the 72-dpi check render, then the page render) |
| `textlayer` | `trusted`, `reason`, `size`, `stats`, `runs` [`bbox`, `text`, `chars` [char, x0, y0, x1, y1]] |
| `assign_runs` | `k`, `lost`, `tokens` per detected line [char, x, run index] |
| `orientation` / `estimate_skew` / `upright` | quarter turns, skew angle, upright page `shape` + `sha256` |
| `detect_at` | each detection pass: `long_side`, `scale`, raw `boxes` [x0, y0, x1, y1, score] in detector input px |
| `detect` | final `boxes` in page px (after the adaptive pass and clipping) |
| `crop_lines` | `height`, `boxes`, per-crop `width` + `sha256` (float32 ink map) |
| `hanzi_lines` | per-line script flags (CJK configs) |
| `recognize` | per line `text`, `conf`, `tokens` [vocab id or char, page x] |
| `gutter_cuts` | per-line x positions of column-gutter cuts |
| `reading_order` | its input `boxes`, `texts`, `wh`, the resulting `order`, and the order model's `a`, `cls`, `same`, `tab` |
| `math_flags` / `math_read` | math configs |
| `run:<model>` | every ONNX call: `inputs` and `outputs` as array refs |

An **array ref** is `{"dtype", "shape", "sha256", "file"?}`, where the sha256 is
over the C-contiguous little-endian bytes. Arrays up to 50,000 elements are stored.
For the pairs in `FULL`, every array is stored except the detector map; that map
(about 2 MB per page) is stored only for `digital-article/auto` and
`scan-article/ocr`. Larger arrays elsewhere are recorded by hash only.

Floats are written losslessly: float32 values as the exact Python float, and
PDFium's float64 char boxes as is.

## Using it from the port (S4/S5)

- Integer and uint8 results (renders, boxes after rounding, token ids, orders,
  labels) should match **exactly**. Float hashes are only a hint: ONNX Runtime
  differs in the last bits between builds (WASM vs native, and between x86 CPU
  types). Compare float arrays with a tolerance (≈1e-4) and gate on the
  end-to-end metrics in `compare.py`.
- Pure post-processing (`order_post`, `layout_post`, `assign_runs`, `split_line`)
  can be tested exactly by feeding the recorded inputs and logits, independent
  of the models.
- The TS harness writes the same `<fixture>/<config>/page-<i>.json` layout (at
  least `final`), so `compare.py` scores it directly.

## Upstream behaviours found while building this

1. **Character angle sign.** PDFium's `FPDFText_GetCharAngle` is clockwise
   (counter-clockwise 90° text reports 270°). `extract_runs` treats it as
   counter-clockwise, so on `/Rotate 90/270` pages whose content is drawn rotated
   to read upright, every character counts as rotated, and the page is OCR'd
   rather than read from its text layer (`digital-rotated` p0). Port as is.
2. **Table heads are off.** `indra_ocr.load()` never sets `table_heads=True`, so
   the order model's table logits are ignored, and the "split table lines into
   cells, run the order model again" branch never runs. Tables come from
   geometry (`table_html`). Port the branch behind a flag, but parity runs never
   use it.
3. **Forms.** No PDFium form environment, so AcroForm widgets are not drawn.
4. **Render size.** pypdfium2 sizes the bitmap as `ceil(width_pt * scale)`, not
   `round`.
