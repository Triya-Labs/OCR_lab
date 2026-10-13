# Test fixtures

Synthetic, license-free PDFs, written for this lab (original text, freely
licensed fonts embedded), each built to drive specific branches of indra-ocr
0.3.1's `document.py` / `pipeline.py`. The golden data in `tools/reference/golden`
is recorded from them, and the TypeScript port is tested against that.

The PDFs are committed. Regenerate them only when the generator changes, then
regenerate the golden data:

```bash
cd tools/reference && python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
.venv/bin/python -I ../fixtures/make_fixtures.py     # deterministic: same bytes every run
```

The generator needs these fonts (Debian/Ubuntu: `fonts-dejavu-core`,
`fonts-freefont-ttf`, `fonts-wqy-zenhei`) and Pillow with libraqm (for
Devanagari/Bengali shaping). The font files used are recorded with their sha256 in
`fixtures.json`.

## Fixtures

| Fixture | Pages | Covers | Golden configs |
|---|---|---|---|
| `digital-article` | 1 | text layer trusted; headings; paragraphs; hyphen join; bullet + numbered lists; page header/footer (furniture) | auto, ocr, text, auto-furniture |
| `digital-two-column` | 2 | two columns; multi-page; pdf content order; footnote; caption | auto, ocr, text, auto-furniture |
| `digital-tables` | 1 | ruled table; borderless table; colspan header; table captions; table cells split at wide gaps (CELL_GAP) | auto, ocr, text |
| `digital-rotated` | 3 | /Rotate 90 with compensating content (device affine); landscape page; sideways text: chars not upright, OCR'd, orientation not confident (no lines) | auto, ocr, text |
| `digital-cropbox` | 1 | crop box (text outside it is dropped) | auto, ocr, text |
| `digital-multiscript` | 1 | text layer in many scripts; right-to-left run order; readable() / unreadable layer kept; CJK line joins | auto, ocr, text, auto-cjk |
| `scan-article` | 1 | no text layer; OCR path; orientation (upright); deskew (none) | auto, ocr, text |
| `scan-rot180` | 1 | orient.onnx turns 180; boxes in upright page | auto, ocr, text |
| `scan-rot90` | 1 | orient.onnx quarter turn; landscape raster | auto, ocr, text |
| `scan-skew` | 1 | deskew (about 2.5 degrees); unrotate_box | auto, ocr, text |
| `scan-tiny-text` | 1 | adaptive second detection pass (tiny text) | auto, ocr, text |
| `scan-multiscript` | 1 | recognizer scripts: Latin, Cyrillic, Greek, Devanagari, Bengali | auto, ocr, text |
| `scan-chinese` | 1 | script.onnx routing; rec_cjk.onnx; CJK joins without spaces | auto, ocr, auto-cjk, ocr-cjk |
| `ocr-layer` | 1 | invisible text (OCR layer) is not trusted | auto, ocr, text |
| `broken-font-map` | 1 | broken font map (private-use codes); OCR with turn=False when glyphs run upright | auto, ocr, text |
| `hybrid-image-text` | 1 | text layer + OCR of text inside an image (source=hybrid) | auto, ocr, text |
| `blank-and-image` | 2 | blank page; page with an image and no text | auto, ocr, text |
| `encrypted` | 1 | password-protected PDF (InputError without the password) | auto, auto-nopass |
| `form` | 1 | AcroForm: without a form environment PDFium draws no widgets, so field values are not read (pypdfium2 without init_forms) | auto, ocr, text |
| `huge-page` | 1 | page above MAX_PAGE_PIXELS renders at a lower dpi | auto, ocr |
| `math` | 1 | math lines (math pack); inline LaTeX; display equations | auto, ocr, auto-math, ocr-math |
| `multipage-mixed` | 3 | mixed sources across pages (text, ocr, text); page order | auto, ocr |

Configs are defined in `tools/reference/make_golden.py`. `auto`, `ocr` and
`text` are Indra's three modes with the core models (the app's default install).
`-cjk` adds the Chinese pack, `-math` the math pack, and `auto-furniture` keeps
page headers/footers. `auto-nopass` opens the encrypted file without its password
(an `InputError` is expected). `tools/reference/coverage.py --assert` checks that
the branches are actually hit.

## Behaviours these fixtures pinned down (match them in the port)

- **Forms**: Indra never initializes PDFium's form environment, so AcroForm
  widgets are not drawn and field values are invisible to it (`form`).
- **`/Rotate 90` with compensating content** (`digital-rotated` page 1): PDFium
  reports character angles clockwise, but Indra's upright test treats them as
  counter-clockwise. The characters therefore count as rotated, and the page is
  OCR'd instead of read from its text layer. This is upstream behaviour; port it
  as is.
- **Sideways text** (`digital-rotated` page 3): no upright characters and no
  confident orientation, so the page yields no lines.

## Fonts used

- Sans: `/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf`
- Sans-Bold: `/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf`
- Serif: `/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf`
- Serif-Bold: `/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf`
- FreeSerif: `/usr/share/fonts/truetype/freefont/FreeSerif.ttf`
- FreeSans: `/usr/share/fonts/truetype/freefont/FreeSans.ttf`
- CJK: `/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc`
