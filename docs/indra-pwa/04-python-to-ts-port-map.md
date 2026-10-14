# Python → TypeScript port map (indra-ocr 0.3.1)

The source of truth is `indra-ocr==0.3.1`
(<https://github.com/datalab-to/indra>, Apache-2.0). Every TS file in
`packages/indra-ts/src` starts with a header naming the Python file and the
commit it was ported from, plus "Modified from the original" (Apache-2.0 §4b).

## 1. Inventory

| Python module | Lines | What we port | What we skip | TS module | Stage |
|---|---|---|---|---|---|
| `det_post.py` | 155 | `page_to_input`, `decode` | `encode_targets` (training) | `det_post.ts` | 4 |
| `rec_preproc.py` | 97 | `crop_line`, `pad_batch`, `width_batches`, constants | — | `rec_preproc.ts` | 4 |
| `line_mask.py` | 129 | `crop_lines` without mask | CenterMask path (`mask.onnx` is not shipped in v3.1); add behind a flag if it appears | `rec_preproc.ts` | 4 |
| `vocab.py` | 289 | `Vocab.from_json`, `decode`, `index`, `chars` | label building/encoding (training), `indic_*` (training eval) | `vocab.ts` | 4 |
| `pipeline.py` | 604 | `estimate_skew`, `rotate_page`, `unrotate_box`, `orient_input`, `OrtOCR` (detect + adaptive, recognize + script routing, gutter_cuts, split_line, reading_order, orientation, upright, `__call__`, assemble), `MIN_CONF`, gap constants | `load_pages` file I/O, `read_images` (replaced by browser image decode) | `pipeline.ts` | 4 |
| `order_post.py` | 307 | `line_features`, `decode_order`, `order_top_down`, `order_xycut`, `_cluster`, `decode_blocks_order`, `BLOCK_CLASSES` | `kendall_tau`, `successor_acc`, `label_order` (eval/training) | `order_post.ts` | 4 |
| `layout_post.py` | 385 | all: `join_lines`, `split_blocks`, `_rows`, `_merge_wrapped`, `table_html`, `heads_plausible`, `table_html_heads`, `page_blocks`, `page_markdown`, `balance_math` | — | `layout_post.ts` | 4 |
| `textlayer.py` | 253 | all: `bad_char_count`, `_device_affine`, `extract_runs`, `invisible_text_frac`, `no_ink_frac`, `read_text_layer`, `order_backtracks`, `pdf_order_coherent` | — | `textlayer.ts` (uses `packages/pdfium`) | 5 |
| `document.py` | 291 | `readable`, `right_to_left`, `assign_runs`, `Converter` (`page_scale`, `pdf_page`, `_text_page`, `_read_math`, `convert`, `_safe`) | — | `document.ts` | 5 |
| `math.py` | 145 | `MathReader` (flags, read with KV-cache loop, early stop), `detokenize` | — | `math.ts` | 9 |
| `parallel.py` | 210 | — (replaced by the worker pool) | process pool | `apps/web/src/runtime/pool.ts` | 6 |
| `cli.py`, `viewer.py` | 824 | — (replaced by the PWA UI) | | | 7 |

That is about **2,300 Python lines → about 3,000 TS lines**, plus the image ops
below.

## 2. OpenCV / numpy replacements (`imgops.ts`)

| Need | Used in | TS implementation notes |
|---|---|---|
| `cv2.resize(INTER_AREA)` downscale | page_to_input, crop_line, orient_input, estimate_skew | **Done in S3** (`imgops.resize`, bit-exact; see §6) |
| `cv2.resize(INTER_LINEAR)` | page_to_input upscale, crop_line upscale | **Done in S3** (bit-exact; see §6 for the rounding) |
| `cv2.connectedComponentsWithStats(connectivity=4)` | det decode | **Done in S3** (`imgops.connectedComponents4`): labels in raster order of first pixel, identical labels and stats |
| `cv2.getRotationMatrix2D` + `cv2.warpAffine(INTER_LINEAR, BORDER_REPLICATE / constant 0)` | rotate_page (deskew), estimate_skew (float32 ink) | **Done in S3** (bit-exact, both paths; see §6) |
| `np.rot90(gray, -k)` | upright | **Done in S3** (`imgops.rot90`) |
| `np.percentile` | (mask path only) | skip |
| `np.median` | detect adaptive, many | **Mean of the two middle values for even n** (numpy semantics) |
| `np.argsort` | many | numpy defaults to an *unstable* quicksort. Use a stable sort, and add tie-break tests where Python's result depends on it (`order_top_down` uses Python `sorted`, which is stable) |
| `round()` | page_to_input, crop_line, line_features callers | Python 3 **banker's rounding** (`round(2.5) == 2`) ≠ `Math.round`. Ship `pyRound()` and use it everywhere Python calls `round` |
| `int(x)` | casts | truncation toward zero (`Math.trunc`), not `Math.floor` |
| `math.floor/ceil` | crops | same in JS |
| `np.logaddexp(0, -a)` | decode_order | stable `softplus`: `max(0,x)+log1p(exp(-|x|))` |
| float32 arithmetic | det decode means, features | Reproduced exactly (S4): `Math.fround` on every float32 operation, numpy's promotion rules, pairwise sums, numpy's own float32 `exp`/`log`. See §7 |
| `unicodedata.category/bidirectional/normalize` | textlayer, vocab, document | `\p{…}` Unicode property regexes (`\p{Co}`, `\p{Cs}`, `\p{Cn}`, `\p{Cc}`), `String.normalize('NFC')`. For bidi class, use a small generated table for R/AL/L |
| `str.isalpha/isupper/isdigit/isspace` | features, readable | Unicode-aware regexes (`\p{L}`, `\p{Lu}`, `\p{Nd}`, `\s`) chosen to match Python's definitions on the vocab range. Add a test over the whole vocab |
| `html.escape(quote=False)` | tables | escape only `& < >` |

## 3. PDFium binding needs (`packages/pdfium`)

| Python (pypdfium2) | Raw PDFium call(s) |
|---|---|
| `PdfDocument(path, password)` | `FPDF_LoadMemDocument` (+ `FPDF_GetLastError` → password vs corrupt) |
| `len(doc)`, `doc[i]`, `page.get_size()` | `FPDF_GetPageCount`, `FPDF_LoadPage`, `FPDF_GetPageWidthF/HeightF` |
| `page.render(scale, grayscale=True)` | `FPDFBitmap_CreateEx(w,h,FPDFBitmap_Gray)`, `FillRect(white)`, `FPDF_RenderPageBitmap(flags = FPDF_ANNOT \| FPDF_GRAYSCALE)`. **No form environment / `FPDF_FFLDraw`**: Indra never calls `init_forms`, so widgets are not drawn. Size = `ceil(W*scale)` × `ceil(H*scale)` (pypdfium2), with W, H from `FPDF_GetPageWidthF/HeightF` (already rotation-aware) |
| `page.get_textpage()`, `count_chars`, raw `FPDFText_GetUnicode/GetCharAngle/GetCharBox` | same |
| `_device_affine` via `FPDF_PageToDevice` | same (int out-params: allocate 2×4 bytes) |
| `page.get_objects(max_depth=4)` | `FPDFPage_CountObjects/GetObject`, recurse into `FPDF_PAGEOBJ_FORM` via `FPDFFormObj_CountObjects/GetObject`, depth ≤ 4 |
| `FPDFTextObj_GetTextRenderMode` | same |

Spike result: rendering and the text layer are already identical on the sample
(see research §2.4). Add fixtures for rotated pages (`/Rotate 90`), crop boxes,
forms and an encrypted PDF.

## 4. Order of porting and the tests that gate each piece

Status after S5: steps 1–7 are done (✅), each gated as listed; 8 is S9.

1. ✅ `imgops` → unit tests against cv2 dumps (random images + real page crops).
   Resize must be bit-exact for uint8, and CC labels identical.
2. ✅ `det_post` → given Python's `det` output tensor, boxes are identical
   (bit-exact, scores included).
3. ✅ `rec_preproc` + `vocab` → crops identical to Python's; decode of the dumped
   `ids` identical.
4. ✅ `pipeline.recognize` → texts/conf identical given the same boxes.
5. ✅ `order_post` + `layout_post` → given Python's lines + order-model outputs:
   identical order, blocks and markdown. These are pure functions, so they are
   easy to make exact.
6. ✅ `pipeline.__call__` end to end (OCR mode) → metric gates (§10 of the
   architecture doc): every page scores 1.0 (`pnpm parity`, `test/e2e.test.ts`).
7. ✅ `textlayer` + `document` → digital fixtures: same trust verdict, `source`,
   `note`, and markdown. Every golden `textlayer` and `assign_runs` step is
   exact, and every non-math config passes end to end with all scores 1.0.
8. `math` → math fixtures (Stage 9). **Done**: the golden `math_flags` and
   `math_read` steps (texts exact, confidences within 1e-5 of native ORT) and the
   decoder step counts match; `auto-math` and `ocr-math` pass end to end with all
   scores 1.0. The per-token probability is numpy's float32 softmax of the argmax
   (`npExpF32`, pairwise sum); the means are float64 pairwise (`meanF64`).

The golden fixtures come from `tools/reference/make_golden.py`, which wraps each
stage and ONNX session and writes JSON + `.npy.gz` per stage per page. The format
is in `tools/reference/README.md`.

## 5. Upstream behaviours to port as is (found in S2)

Parity first: these are reproduced, not fixed. Fixes can come later as opt-in
lab options, measured against the golden data.

1. **Character angle sign** (`textlayer.extract_runs`): PDFium's char angle is
   clockwise, and the upright test reads it as counter-clockwise. Pages with
   `/Rotate 90/270` and content drawn to read upright are OCR'd instead of read
   from the text layer.
2. **`table_heads` is off** in `indra_ocr.load()`, so the table re-split and
   second order pass never run. Port them behind a flag that defaults to off.
3. **No PDFium form environment**: AcroForm widgets are not drawn.
4. **Bitmap size uses `ceil`** (pypdfium2), not `round`.

## 6. Platform findings (S3): what "matching" took

- **PDFium version.** pypdfium2 5.13.0 (PDFium 153) returns a right-to-left
  text-page run in drawn order. PDFium 156, which is pypdfium2 5.14.0 and also
  the `@embedpdf/pdfium` 2.15.1 WASM build, returns it in logical order. The
  reference pins 5.14.0 so its text layer is the browser's text layer. Bump
  both together and re-run `packages/pdfium/test/parity.test.ts`.
- **OpenCV resize goes through OpenCV's own C code**, not Intel IPP:
  `ipp_resize` returns false for `INTER_AREA` (`ippSuper`) and 8-bit linear
  unless `useIPP_NotExact()`.
- **uint8 `INTER_LINEAR` rounding.** The vertical pass is
  `(((b0*(r0>>4))>>16) + ((b1*(r1>>4))>>16) + 2) >> 2` (SIMD and scalar alike),
  not `(r0*b0 + r1*b1 + 2^21) >> 22`. Coefficients are
  `saturate_cast<short>(float(1-fx)*2048)`, half-to-even. At exactly 2x down,
  LINEAR becomes the fast area path `(a+b+c+d+2)>>2`.
- **INTER_AREA** is a true weighted box filter only when both axes shrink.
  Otherwise it is linear with the "area" coefficient formula on both axes.
  Integer scales take the fast path.
- **warpAffine (OpenCV 5).** The new kernels compute coordinates in float32
  (`fma(M0, x, y*M1 + M2)`) and interpolate with FMAs (`v0 + fx*(v1-v0)`). The
  x86-64 wheel's AVX2 dispatch contracts the scalar tail too, so with 16 lanes
  the TS port is bit-exact (`WARP_SIMD_LANES`).
- **Still to match in S4:** numpy's float32 `sum` is pairwise (blocks of 128,
  8 accumulators). `estimate_skew` sums the warped ink rows with it, and the
  sharpness argmax depends on those sums. Port `pairwise_sum` and test it
  against numpy, including whether the reduction starts from the first element.

## 7. Numerics findings (S4): what exact parity took

Every stage of the OCR path is bit-exact on the golden data (geometry, crops,
recognizer batches, features, orders, whole pages), given the same model outputs.
That took reproducing numpy's dtype rules, not just its formulas:

- **Weak Python scalars (NEP 50).** A float32 array or scalar combined with a
  Python float computes in float32, the scalar rounded to float32 first, and
  comparisons too (`np.float32(0.1) > 0.1` is False). Cases: `detect`'s
  `boxes[:, :4] /= s`, `gutter_cuts`' `np.abs(rights - gl) < 0.5 * h`,
  `table_html`'s `0.6 * span_x`, `order_top_down`'s `max(h * 0.5, 1e-3)`.
  `max(np.float32, float)` compares in float32 and returns the winner unrounded,
  but every caller stores it in a float32 array, so the port rounds it at once.
- **Promotion between arrays** is not weak: `np.stack` of float32 columns with a
  `np.full(n, python_float)` column is float64 (`line_features`' last column is
  `f32(med_h / H * 20)` from float64), `np.concatenate(([0.0], cumsum))` is
  float64 (`decode_order`'s gains), and `np.bincount` sums float64 weights.
- **float32 reductions.** `add.reduce` is pairwise (blocks of ≤ 128 with 8
  accumulators, halves split at a multiple of 8) over all n elements, starting
  from the identity 0; it does not peel off the first element. Contiguous rows
  of a 2-D array reduce the same way, and `a.mean()` of a 2-D array reduces the
  flattened array. Axis-0 sums (`cls[blk].sum(0)`) and `cumsum` are sequential.
  `mean` is `f32(sum / n)`; `np.median` of float32 is float32
  (`pymath.pairwiseSumF32`, `meanF32`, `medianF32`).
- **numpy's own float32 `exp` and `log`.** On x86-64, numpy runs them through
  its AVX512F/AVX2 kernels (`loops_exponent_log.dispatch.c.src`), which are not
  correctly rounded: `np.log` differs from the correctly rounded value on 7% of
  inputs, `np.exp` on 40% of a detector map. They are lane-independent FMA
  polynomials, so `pymath.npLogF32` / `npExpF32` port them exactly (with an exact
  float32 FMA); tested bit-exact on 10⁶ inputs each. They matter for
  `line_features` (two log columns feed the order model) and the detector
  scores. On ARM, numpy has other kernels: the golden data is x86-64.
- **`np.logaddexp`** (float32) is `npy_logaddexpf`, which calls libm's `expf`
  and `log1pf`. glibc 2.39's are not correctly rounded either (24 + 12 of the
  48,921 recorded order logits; 18 `log P` values differ by an ulp). The port
  uses correctly rounded float32 instead (`pymath.logaddexpF32`): no order on
  the fixtures changes (`decode_order` keeps a 1e-6 margin). Matching glibc
  would need its `expf` (FMA variant) and `log1pf`.
- **`np.arange` (float64)** fills `start + i * ((start + step) - start)`, so the
  fine deskew search tries angles like `-1.1102230246251565e-16`, not 0
  (`pipeline.npArange`). The golden `estimate_skew` angles show it.
- **`np.argsort`** is an unstable (x86-simd-sort) quicksort. The port sorts
  stably. Where the pipeline argsorts (XY-cut gaps, table rows by centre), tied
  keys give the same cuts and groups in any order; only exact duplicate boxes in
  one row could differ.
- **Python `round(x, n)`** rounds the exact binary value half to even;
  `toFixed` rounds ties up (`pystr.pyRoundTo` uses the exact decimal expansion).
- **Python `str`.** `isdigit` includes superscripts, subscripts and circled
  digits (Numeric_Type=Digit); `\s`, `strip()` and `split()` include
  `\x1c`–`\x1f` and `\x85` but not `\ufeff`; `\b` and `\d` are Unicode-aware;
  `len` and indexing count code points. `pystr.ts` covers these; the `\p{…}`
  classes agree with Python 3.13 (Unicode 15.1) on every code point except
  characters new in Unicode 16 (Node 22 knows them). Tested over both vocabularies.
- **onnxruntime-web vs native.** With identical inputs, outputs differ in the
  last float bits, so `round(conf, 4)` differs on 5 of ~600 lines across the
  fixtures. Every box, text, block and markdown string is identical.
- **Speed under Vitest.** Vitest's module transform turns each imported binding
  into a property read, so per-pixel loops calling an imported `f32` ran 3–4x
  slower in tests. Hot modules alias `Math.fround` locally.

## 8. Findings (S5): the text-layer path

- The text layer needed no new numerics: PDFium WASM already returns
  pypdfium2's codes, angles and boxes (S3), and the page-to-frame transform is
  plain float64. `assign_runs` compares float32 boxes with Python-float
  character centres, which numpy does in float32 (the centre is rounded to
  float32 first, as in §7).
- **Unicode tables.** `unicodedata.bidirectional` has no JS regex equivalent,
  and Python 3.13's `Cn` (Unicode 15.1) differs from Node 22's `\p{Cn}`
  (Unicode 16 assigns about 5,000 more code points, e.g. U+0897). Both come from
  `tools/reference/unicode_tables.py`, which writes `src/unicode15.ts` from the
  reference's own `unicodedata` (CI checks it with `--check`).
- `f"{x:.0%}"` in the verdict reasons rounds `x * 100` half to even, like
  `round()` (`pystr.pyRoundTo`).
- PDFs reach the port through structural interfaces (`PageLike`, `DocLike`,
  `PdfOpener` in `textlayer.ts` / `document.ts`) that `packages/pdfium`
  satisfies, so `packages/indra-ts` depends on neither PDFium nor onnxruntime.

