# Test fixtures

Synthetic, license-free PDFs, written for this lab (original text, freely
licensed fonts embedded), each built to drive specific branches of indra-ocr
1.1.2's `document.py` / `pipeline.py`. The golden data in `tools/reference/golden`
is recorded from them, and the TypeScript port is tested against that.

The PDFs are committed. Regenerate them only when the generator changes, then
regenerate the golden data:

```bash
cd tools/reference && python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
.venv/bin/python -I ../fixtures/make_fixtures.py     # deterministic: same bytes every run
```

The generator needs these fonts (Debian/Ubuntu: `fonts-dejavu-core`,
`fonts-freefont-ttf`, `fonts-wqy-zenhei`, `fonts-ipafont-gothic`,
`fonts-tlwg-loma`) and Pillow with libraqm (shaping, bidi and vertical layout
for the rasters). PDF text layers are written with reportlab, which has no
shaping engine: Arabic is drawn as presentation forms (`shape_arabic`; PDFium
maps them back to letters), and its ToUnicode CMaps are written as UTF-16
(surrogate pairs above U+FFFF) and can be remapped per font (`REMAPS`: the
legacy-font fixture). The font files used are recorded with their sha256 in
`fixtures.json`.

## Fixtures

| Fixture | Pages | Covers | Golden configs |
|---|---|---|---|
| `digital-article` | 1 | text layer trusted; headings; paragraphs; hyphen join; bullet + numbered lists; page header/footer (furniture) | auto, ocr, text, auto-furniture |
| `digital-two-column` | 2 | two columns; multi-page; pdf content order; footnote; caption | auto, ocr, text, auto-furniture |
| `digital-tables` | 1 | ruled table; borderless table; colspan header; table captions; table cells split at wide gaps (CELL_GAP) | auto, ocr, text |
| `digital-rotated` | 3 | p0: /Rotate 90 with compensating content (device affine), read from its layer; p1: landscape page; p2: text drawn outside its media box: page_turn counts it, no visible run, OCR finds nothing | auto, ocr, text |
| `digital-cropbox` | 1 | crop box (text outside it is dropped) | auto, ocr, text |
| `digital-multiscript` | 1 | text layer in many scripts; right-to-left run order; readable() / unreadable layer kept; CJK line joins | auto, ocr, text, auto-scripts |
| `scan-article` | 1 | no text layer; OCR path; orientation (upright); deskew (none) | auto, ocr, text |
| `scan-rot180` | 1 | orient.onnx turns 180; boxes in upright page | auto, ocr, text |
| `scan-rot90` | 1 | orient.onnx quarter turn; landscape raster | auto, ocr, text |
| `scan-skew` | 1 | deskew (about 2.5 degrees); unrotate_box | auto, ocr, text |
| `scan-tiny-text` | 1 | adaptive second detection pass (tiny text) | auto, ocr, text |
| `scan-multiscript` | 1 | recognizer scripts: Latin, Cyrillic, Greek, Devanagari, Bengali; Devanagari/Bengali routed to world | auto, ocr, text, ocr-scripts |
| `scan-chinese` | 1 | script.onnx routing; rec_cjk.onnx; CJK joins without spaces | auto, ocr, auto-scripts, ocr-scripts |
| `ocr-layer` | 1 | invisible text (OCR layer) is not trusted | auto, ocr, text |
| `broken-font-map` | 1 | broken font map (private-use codes); OCR with turn=False when glyphs run upright | auto, ocr, text |
| `hybrid-image-text` | 1 | text layer + OCR of text inside an image (source=hybrid) | auto, ocr, text |
| `blank-and-image` | 2 | blank page; page with an image and no text | auto, ocr, text |
| `encrypted` | 1 | password-protected PDF (InputError without the password) | auto, auto-nopass |
| `form` | 1 | AcroForm: without a form environment PDFium draws no widgets, so field values are not read (pypdfium2 without init_forms) | auto, ocr, text |
| `huge-page` | 1 | page above MAX_PAGE_PIXELS renders at a lower dpi | auto, ocr |
| `math` | 1 | math lines (math pack); inline LaTeX; display equations | auto, ocr, auto-math, ocr-math |
| `multipage-mixed` | 3 | mixed sources across pages (text, ocr, text); page order | auto, ocr |
| `scan-arabic` | 1 | Arabic scan, two columns (right column first); script routing to rec_rtl; RTL page: order on mirrored boxes; digits and Latin inside RTL lines (rtl.flip) | auto, ocr, auto-scripts, ocr-scripts |
| `scan-hebrew` | 1 | Hebrew lines (rec_rtl); RTL page: lone bullet markers join the item on their left (tidy_lines rtl) | auto, ocr, auto-scripts, ocr-scripts |
| `digital-arabic` | 1 | Arabic text layer in logical order (trusted); layer check: router agrees (rtl); RTL page: text-layer lines ordered mirrored | auto, ocr, text, auto-scripts |
| `digital-arabic-visual` | 1 | right-to-left text in visual order (ActualText per word): VISUAL_RTL, not trusted; OCR reads the page (scripts); no neutral punctuation (PDFium builds differ there) | auto-scripts, ocr-scripts |
| `scan-world` | 1 | world recognizer: Devanagari, Thai, Tamil, Ethiopic; Georgian: router unsure, read by base and world (higher confidence wins); world LM | auto, ocr, auto-scripts, ocr-scripts |
| `scan-korean` | 1 | Korean (rec_cjk reads Hangul as jamo; NFC composes syllables); cjk LM | auto, ocr, auto-scripts, ocr-scripts |
| `scan-vertical-ja` | 1 | vertical Japanese scan: orient.onnx class 4 (VERTICAL); page turned a quarter turn, every line to rec_cjk; order from xycut_blocks (note order=xycut); boxes mapped back (x, y) -> (W - y, x) | auto, ocr, auto-scripts, ocr-scripts |
| `digital-vertical-ja` | 1 | vertical text layer (vertical_layout: steps go down); layer read in the page turned a quarter turn (frame 3); a horizontal title on a vertical page becomes a sideways run | auto, ocr, text, auto-scripts |
| `digital-sideways` | 2 | p0: /Rotate 90 on upright content: page_turn, read with set_rotation(0); p1: table drawn sideways without /Rotate: page_turn, layer read turned (rot90 path); p1: upright caption on the turned page: a sideways run read as its own line | auto, ocr, text |
| `digital-toc` | 1 | light-on-dark banner and table head (is_dark_line: read inverted); dot leaders and fill-in rules (tidy_lines drops them); lone list markers set apart join their item (tidy_lines, text-layer and recognizer tokens) | auto, ocr, text |
| `scan-tilt30` | 1 | page tilted 30 degrees (deskew searches +-45); boxes mapped back through the tilt | auto, ocr |
| `digital-math-italic` | 1 | characters above U+FFFF in a text layer (UTF-16 surrogate pairs: math italic letters) | auto, ocr, text |
| `digital-legacy-hindi` | 1 | legacy font: a layer of Latin codes drawn as Devanagari (layer check: router says world) -> NOT_THE_PAGE, OCR | auto, text, auto-scripts |

Configs are defined in `tools/reference/make_golden.py`. `auto`, `ocr` and
`text` are Indra's three modes with the core models (the app's default install).
`-scripts` adds the group recognizers (cjk, rtl, world: Python's default
download), `-math` adds the math pack to those, and `auto-furniture` keeps page
headers/footers. `auto-nopass` opens the encrypted file without its password (an
`InputError` is expected). `tools/reference/coverage.py --assert` checks that
the branches are actually hit.

## Behaviours these fixtures pinned down (match them in the port)

- **Forms**: Indra never initializes PDFium's form environment, so AcroForm
  widgets are not drawn and field values are invisible to it (`form`).
- **`/Rotate 90` with compensating content** (`digital-rotated` p0): read from
  its text layer since 1.1 (the char-angle sign bug is fixed upstream).
- **Text off the media box** (`digital-rotated` p2): its characters still count
  in `quarters`, so `page_turn` fires, no run is visible either way, and OCR
  finds nothing (no lines).
- **Sideways tables** (`digital-sideways`): p0 (`/Rotate 90` over upright
  content) is read with `set_rotation(0)` (rotation 270); p1 (drawn turned, no
  `/Rotate`) is read turned (`read_text_layer(..., turn=1)`, rotation 90) and its
  upright caption becomes a sideways run, read as its own line.
- **Right-to-left layers**: PDFium puts right-to-left text in logical order
  whatever the content-stream order; only `/ActualText` spans
  (`digital-arabic-visual`) give a layer in visual order (VISUAL_RTL).
  `digital-arabic-visual` avoids neutral punctuation next to RTL letters, where
  pypdfium2 and PDFium WASM order the text-page characters differently.
- **Vertical scan** (`scan-vertical-ja`): orient.onnx says VERTICAL (p 0.999),
  but rec_cjk reads the turned columns under MIN_CONF, so its lines are empty.
- **Legacy font** (`digital-legacy-hindi`): only a group recognizer (scripts)
  makes the layer check disagree (NOT_THE_PAGE); with core models the Latin
  codes are read as the page's text.

## Fonts used

- Sans: `/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf`
- Sans-Bold: `/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf`
- Serif: `/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf`
- Serif-Bold: `/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf`
- FreeSerif: `/usr/share/fonts/truetype/freefont/FreeSerif.ttf`
- FreeSans: `/usr/share/fonts/truetype/freefont/FreeSans.ttf`
- CJK: `/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc`
- JP: `/usr/share/fonts/truetype/fonts-japanese-gothic.ttf`
- Legacy: `/usr/share/fonts/truetype/freefont/FreeSerifBold.ttf`
- Thai: `/usr/share/fonts/opentype/tlwg/Loma.otf`
