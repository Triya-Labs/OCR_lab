"""Generate the synthetic, license-free test PDFs that the golden data is built from.

Every fixture targets branches of indra-ocr 1.1.2's document.py / pipeline.py
(see README.md for the coverage table). The text is original, written for these
fixtures. Output is deterministic: reportlab runs with invariant=1 (no dates or
random ids), rasters are lossless (Flate, no JPEG: PDFium's native and WASM JPEG
decoders may differ by a level), and the speckle noise uses a fixed seed.

    tools/reference/.venv/bin/python -I tools/fixtures/make_fixtures.py

Needs the fonts listed in FONTS and PIL_FONTS (Debian/Ubuntu: fonts-dejavu-core,
fonts-freefont-ttf, fonts-wqy-zenhei, fonts-ipafont-gothic, fonts-tlwg-loma) and
Pillow built with libraqm (complex script shaping, bidi and vertical layout for
the rasters).
"""

from __future__ import annotations

import hashlib
import io
import json
import subprocess
import sys
import unicodedata
from pathlib import Path

import numpy as np
import pypdfium2 as pdfium
from PIL import Image, ImageDraw, ImageFilter, ImageFont, features
from reportlab.lib.pagesizes import letter
from reportlab.lib.pdfencrypt import StandardEncryption
from reportlab.lib.utils import ImageReader
from reportlab.pdfbase import pdfmetrics, ttfonts
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas

OUT = Path(__file__).resolve().parent / "pdf"
W, H = letter  # 612 x 792 pt

FONTS = {
    "Sans": "DejaVu Sans",
    "Sans-Bold": "DejaVu Sans:bold",
    "Serif": "DejaVu Serif",
    "Serif-Bold": "DejaVu Serif:bold",
    "FreeSerif": "FreeSerif",
    "FreeSans": "FreeSans",
    "CJK": "WenQuanYi Zen Hei",
    "JP": "IPAGothic",
    # the legacy-font fixture's font (its own file: reportlab shares one font object per file)
    "Legacy": "FreeSerif:bold",
}
# Rasters only (Pillow): reportlab cannot embed this CFF font.
PIL_FONTS = {"Thai": "Loma"}


def font_file(pattern: str) -> Path:
    return Path(subprocess.check_output(["fc-match", "-f", "%{file}", pattern], text=True))


FONT_FILES = {k: font_file(v) for k, v in FONTS.items()}
for name, path in FONT_FILES.items():
    pdfmetrics.registerFont(TTFont(name, str(path), subfontIndex=0))
FONT_FILES.update({k: font_file(v) for k, v in PIL_FONTS.items()})

# ToUnicode CMaps: reportlab writes each code's Unicode value as 4 hex digits, which
# is wrong above U+FFFF (a character there needs a UTF-16 surrogate pair). This
# writes UTF-16BE (the same bytes below U+FFFF), and lets a font map its glyphs to
# other text (REMAPS: a legacy font whose codes are not the script it draws).
_REMAP: dict[int, str] | None = None


def _to_unicode_cmap(fontname, subset):
    remap = _REMAP or {}

    def utf16(v: int) -> str:
        return remap.get(v, chr(v)).encode("utf-16-be").hex().upper()

    cmap = ["/CIDInit /ProcSet findresource begin", "12 dict begin", "begincmap", "/CIDSystemInfo",
            "<< /Registry (%s)" % fontname, "/Ordering (%s)" % fontname, "/Supplement 0", ">> def",
            "/CMapName /%s def" % fontname, "/CMapType 2 def", "1 begincodespacerange",
            "<00> <%02X>" % (len(subset) - 1), "endcodespacerange", "%d beginbfchar" % len(subset)]
    cmap += ["<%02X> <%s>" % (i, utf16(v)) for i, v in enumerate(subset)]
    cmap += ["endbfchar", "endcmap", "CMapName currentdict /CMap defineresource pop", "end", "end"]
    return "\n".join(cmap)


ttfonts.makeToUnicodeCMap = _to_unicode_cmap


REMAPS: dict[str, dict[int, str]] = {}  # font name -> its ToUnicode remap (set by the fixture)
_add_objects = TTFont.addObjects


def _add_objects_remapped(self, doc):
    """TTFont.addObjects with the font's remap applied (registerFont copies the
    font object, so the remap is looked up by name)."""
    global _REMAP
    _REMAP = REMAPS.get(self.fontName)
    try:
        _add_objects(self, doc)
    finally:
        _REMAP = None


TTFont.addObjects = _add_objects_remapped

# ---------------------------------------------------------------------------
# Text (original, written for these fixtures)
# ---------------------------------------------------------------------------

TITLE = "Sediment Transport in a Small Tidal Delta"
AUTHORS = "R. Okafor, L. Haddad and M. Lindqvist · Coastal Field Station"
INTRO = [
    "Small tidal deltas change shape within weeks, which makes them useful natural "
    "laboratories for studying how fine sediment moves between channels and flats. "
    "This note summarizes one season of measurements taken at twelve stations along "
    "the main channel and its two distributaries.",
    "We combined turbidity sensors, repeated depth soundings and grab samples. The "
    "sensors logged every ten minutes, while the soundings were repeated at each "
    "spring tide. Grab samples were sieved and weighed on the same day to limit "
    "moisture loss, and every value was checked against a field duplicate.",
]
BULLETS = [
    "Turbidity peaked two hours after high water at every station.",
    "Channel depth decreased by up to 0.4 m over the season.",
    "Fine sand dominated the samples from the eastern flats.",
]
STEPS = [
    "Calibrate each sensor against formazin standards.",
    "Record depth along fixed transects at spring tide.",
    "Sieve, dry and weigh every grab sample on site.",
]
METHODS = (
    "Station positions were fixed with a differential receiver and marked with "
    "stakes. Each transect was surveyed twice by different observers, and the "
    "mean of the two profiles was used. Where the profiles disagreed by more than "
    "ten centimetres, the transect was surveyed a third time on the next tide."
)
RESULTS = (
    "The eastern distributary carried most of the suspended load during flood "
    "tides, whereas the western one exported sediment during ebb tides. Over the "
    "season the net transport was landward, consistent with the observed infilling "
    "of the main channel near its mouth."
)
FOOTNOTE = "1 Formazin standards were prepared fresh before each deployment."

# ---------------------------------------------------------------------------
# Layout helpers
# ---------------------------------------------------------------------------


def new_canvas(path: Path, pagesize=letter, **kw) -> canvas.Canvas:
    c = canvas.Canvas(str(path), pagesize=pagesize, invariant=1, **kw)
    c.setTitle(path.stem)
    c.setAuthor("OCR_lab fixtures")
    return c


def wrap(text: str, font: str, size: float, width: float) -> list[str]:
    """Greedy word wrap; a word that does not fit and is long is hyphenated."""
    lines, cur = [], ""
    for word in text.split():
        trial = f"{cur} {word}".strip()
        if pdfmetrics.stringWidth(trial, font, size) <= width:
            cur = trial
            continue
        if len(word) >= 8 and cur:
            # hyphenate: as many letters as fit, then "-"
            for k in range(len(word) - 3, 2, -1):
                head = f"{cur} {word[:k]}-"
                if pdfmetrics.stringWidth(head, font, size) <= width:
                    lines.append(head)
                    cur = word[k:]
                    break
            else:
                lines.append(cur)
                cur = word
        else:
            if cur:
                lines.append(cur)
            cur = word
    if cur:
        lines.append(cur)
    return lines


def paragraph(c, text, x, y, width, font="Serif", size=10.5, leading=14.0) -> float:
    c.setFont(font, size)
    for line in wrap(text, font, size, width):
        c.drawString(x, y, line)
        y -= leading
    return y - leading * 0.5


def heading(c, text, x, y, size=13.0, font="Sans-Bold") -> float:
    c.setFont(font, size)
    c.drawString(x, y, text)
    return y - size * 1.7


def furniture(c, page_no: int, width=W, height=H):
    c.setFont("Sans", 8)
    c.drawString(54, height - 36, "Fixture Journal of Coastal Studies · Vol. 1")
    c.drawRightString(width - 54, height - 36, "Synthetic test document")
    c.drawCentredString(width / 2, 30, f"Page {page_no}")


def article_page(c, page_no=1):
    """Title, authors, headings, paragraphs (one hyphenated wrap), bullet and numbered lists."""
    furniture(c, page_no)
    x, width = 72, W - 144
    y = H - 90
    c.setFont("Serif-Bold", 18)
    c.drawString(x, y, TITLE)
    y -= 22
    c.setFont("Sans", 9.5)
    c.drawString(x, y, AUTHORS)
    y -= 30
    y = heading(c, "1 Introduction", x, y)
    for p in INTRO:
        y = paragraph(c, p, x, y, width)
    c.setFont("Serif", 10.5)
    for b in BULLETS:
        c.drawString(x + 6, y, "•")
        c.drawString(x + 20, y, b)
        y -= 14
    y -= 8
    y = heading(c, "2 Methods", x, y)
    y = paragraph(c, METHODS, x, y, width)
    c.setFont("Serif", 10.5)
    for i, s in enumerate(STEPS, 1):
        c.drawString(x + 6, y, f"{i}.")
        c.drawString(x + 22, y, s)
        y -= 14
    y -= 8
    y = heading(c, "3 Results", x, y)
    paragraph(c, RESULTS, x, y, width)


def grid_table(c, x, y, col_w, rows, row_h=18, ruled=True, font="Sans", size=9):
    """Draw a table; rows[0] is the header (bold). Returns the bottom y."""
    n_cols = len(rows[0])
    for r, row in enumerate(rows):
        yy = y - r * row_h
        c.setFont("Sans-Bold" if r == 0 else font, size)
        for k, cell in enumerate(row):
            c.drawString(x + sum(col_w[:k]) + 5, yy - row_h + 5.5, cell)
    if ruled:
        c.setLineWidth(0.6)
        total_w = sum(col_w)
        for r in range(len(rows) + 1):
            c.line(x, y - r * row_h, x + total_w, y - r * row_h)
        xx = x
        for k in range(n_cols + 1):
            c.line(xx, y, xx, y - len(rows) * row_h)
            if k < n_cols:
                xx += col_w[k]
    else:
        c.setLineWidth(0.8)
        c.line(x, y, x + sum(col_w), y)
        c.line(x, y - row_h, x + sum(col_w), y - row_h)
        c.line(x, y - len(rows) * row_h, x + sum(col_w), y - len(rows) * row_h)
    return y - len(rows) * row_h


TABLE1 = [
    ["Station", "Depth (m)", "Turbidity (NTU)", "Fine sand (%)"],
    ["A1", "2.4", "31.5", "62"],
    ["A2", "1.9", "44.0", "71"],
    ["B1", "3.1", "18.2", "48"],
    ["B2", "2.7", "26.9", "55"],
    ["C1", "1.2", "57.3", "80"],
]
TABLE2 = [
    ["Survey", "Start", "End"],
    ["Spring tide 1", "08:10", "11:45"],
    ["Spring tide 2", "09:05", "12:20"],
    ["Spring tide 3", "07:40", "10:55"],
]


def tables_page(c):
    furniture(c, 1)
    x = 72
    y = H - 90
    y = heading(c, "4 Station summary", x, y)
    c.setFont("Serif", 10)
    c.drawString(x, y, "Table 1: Mean values per station over the season.")
    y = grid_table(c, x, y - 10, [90, 90, 120, 100], TABLE1) - 30
    c.setFont("Serif", 10)
    c.drawString(x, y, "Table 2: Survey windows (local time).")
    y = grid_table(c, x, y - 10, [130, 80, 80], TABLE2, ruled=False) - 30
    # A header cell spanning two columns.
    c.setFont("Serif", 10)
    c.drawString(x, y, "Table 3: Grain size fractions at two depths.")
    y -= 14
    c.setFont("Sans-Bold", 9)
    c.drawString(x + 5, y - 12.5, "Station")
    c.drawCentredString(x + 90 + 90, y - 12.5, "Surface")
    c.drawCentredString(x + 270 + 90, y - 12.5, "Bottom")
    rows = [["", "Sand", "Silt", "Sand", "Silt"], ["A1", "62", "38", "70", "30"], ["B2", "55", "45", "59", "41"]]
    grid_table(c, x, y - 18, [90, 90, 90, 90, 90], rows)
    c.setLineWidth(0.6)
    c.rect(x, y - 18, 450, 18)
    c.line(x + 90, y, x + 90, y - 18)
    c.line(x + 270, y, x + 270, y - 18)
    c.line(x, y, x + 450, y)


def two_column_page(c, page_no, paras, start_heading=None, footnote=False, caption=False):
    furniture(c, page_no)
    col_w, gap = (W - 144 - 24) / 2, 24
    cols = [72, 72 + col_w + gap]
    y = H - 80
    col = 0
    if start_heading:
        y = heading(c, start_heading, cols[0], y)
    for kind, text in paras:
        if kind == "h":
            needed = 30
        else:
            needed = 14 * (len(wrap(text, "Serif", 10, col_w)) + 1)
        if y - needed < 90:
            col += 1
            y = H - 80
            if col > 1:
                break
        if kind == "h":
            y = heading(c, text, cols[col], y, size=11.5)
        else:
            y = paragraph(c, text, cols[col], y, col_w, size=10, leading=13.5)
    if caption:
        c.setFont("Serif", 9)
        c.drawString(cols[1], 140, "Figure 2: Net transport per tidal cycle (schematic).")
        c.setLineWidth(1)
        c.rect(cols[1], 155, col_w, 60)
    if footnote:
        c.setLineWidth(0.5)
        c.line(72, 62, 200, 62)
        c.setFont("Serif", 8)
        c.drawString(72, 52, FOOTNOTE)


# ---------------------------------------------------------------------------
# Rasters ("scans")
# ---------------------------------------------------------------------------


def render_gray(pdf_path: Path, page: int, dpi: float) -> Image.Image:
    doc = pdfium.PdfDocument(str(pdf_path))
    try:
        arr = doc[page].render(scale=dpi / 72.0, grayscale=True).to_numpy()
    finally:
        doc.close()
    arr = arr[..., 0] if arr.ndim == 3 else arr
    return Image.fromarray(np.ascontiguousarray(arr), "L")


def scanify(img: Image.Image, seed: int, angle: float = 0.0) -> Image.Image:
    """A mild scan look: slight blur, sparse speckles, optional rotation (white fill)."""
    img = img.filter(ImageFilter.GaussianBlur(0.6))
    a = np.asarray(img).copy()
    rng = np.random.default_rng(seed)
    n = a.size // 4000
    ys, xs = rng.integers(0, a.shape[0], n), rng.integers(0, a.shape[1], n)
    a[ys, xs] = rng.integers(90, 200, n).astype(np.uint8)
    img = Image.fromarray(a, "L")
    if angle:
        img = img.rotate(angle, resample=Image.BICUBIC, expand=False, fillcolor=255)
    return img


def image_page(c, img: Image.Image, page_w=W, page_h=H):
    buf = io.BytesIO()
    img.save(buf, format="PNG", optimize=False)
    buf.seek(0)
    c.drawImage(ImageReader(buf), 0, 0, page_w, page_h)


def text_image(lines: list[tuple[str, str, int]], size_px=(1275, 1650), margin=(110, 140)) -> Image.Image:
    """Lines (text, font key, pixel size) drawn with Pillow (libraqm shaping), top-down."""
    img = Image.new("L", size_px, 255)
    d = ImageDraw.Draw(img)
    x, y = margin
    for text, font, px in lines:
        if not text:
            y += px
            continue
        f = ImageFont.truetype(str(FONT_FILES[font]), px, layout_engine=ImageFont.Layout.RAQM)
        d.text((x, y), text, font=f, fill=20)
        y += int(px * 1.7)
    return img


# ---------------------------------------------------------------------------
# Fixtures
# ---------------------------------------------------------------------------

FIXTURES: list[dict] = []


def fixture(name: str, covers: list[str], configs: list[str] | None = None, **extra):
    def deco(fn):
        FIXTURES.append({"name": name, "covers": covers, "configs": configs or ["auto", "ocr", "text"], **extra, "_fn": fn})
        return fn

    return deco


@fixture("digital-article", ["text layer trusted", "headings", "paragraphs", "hyphen join", "bullet + numbered lists", "page header/footer (furniture)"],
         configs=["auto", "ocr", "text", "auto-furniture"])
def _(path):
    c = new_canvas(path)
    article_page(c)
    c.save()


TWO_COL_P1 = [("p", INTRO[0]), ("p", INTRO[1]), ("h", "2 Field programme"), ("p", METHODS), ("p", RESULTS),
              ("h", "3 Discussion"), ("p", RESULTS.replace("eastern", "northern")), ("p", INTRO[0].replace("Small", "Shallow"))]
TWO_COL_P2 = [("h", "4 Conclusions"), ("p", METHODS.replace("twice", "three times")), ("p", INTRO[1]),
              ("h", "Acknowledgements"), ("p", "We thank the station staff for boat time and the two reviewers for careful comments.")]


@fixture("digital-two-column", ["two columns", "multi-page", "pdf content order", "footnote", "caption"],
         configs=["auto", "ocr", "text", "auto-furniture"])
def _(path):
    c = new_canvas(path)
    two_column_page(c, 1, TWO_COL_P1, start_heading="1 Background", footnote=True)
    c.showPage()
    two_column_page(c, 2, TWO_COL_P2, caption=True)
    c.save()


@fixture("digital-tables", ["ruled table", "borderless table", "colspan header", "table captions", "table cells split at wide gaps (CELL_GAP)"])
def _(path):
    c = new_canvas(path)
    tables_page(c)
    c.save()


@fixture("digital-rotated", ["p0: /Rotate 90 with compensating content (device affine), read from its layer", "p1: landscape page",
                             "p2: text drawn outside its media box: page_turn counts it, no visible run, OCR finds nothing"])
def _(path):
    c = new_canvas(path)
    # Page 1: /Rotate 90; content drawn rotated so it reads upright on screen.
    # reportlab's setPageRotation(90) also swaps the media box to 792 x 612; the viewer
    # turns it 90 degrees clockwise into a 612 x 792 portrait page. Display point
    # (x, y) is page point (792 - y, x): translate(792, 0) then rotate(90).
    c.setPageRotation(90)
    c.saveState()
    c.translate(H, 0)
    c.rotate(90)
    y = H - 80
    y = heading(c, "Rotated page", 72, y)
    for p in INTRO:
        y = paragraph(c, p, 72, y, W - 144)
    c.restoreState()
    c.showPage()
    c.setPageRotation(0)  # rotation is sticky in reportlab
    # Page 2: landscape media box, no /Rotate.
    c.setPageSize((H, W))
    y = W - 80
    y = heading(c, "Landscape page", 72, y)
    paragraph(c, METHODS, 72, y, H - 144)
    c.showPage()
    # Page 3: /Rotate 90 without compensation: the text reads sideways on screen, so its
    # characters are not upright (extract_runs drops them) and the page goes to OCR.
    c.setPageSize((W, H))
    c.setPageRotation(90)
    y = heading(c, "Sideways page", 72, H - 90)
    paragraph(c, RESULTS, 72, y, W - 144)
    c.save()


@fixture("digital-cropbox", ["crop box (text outside it is dropped)"])
def _(path):
    c = new_canvas(path)
    c.setCropBox((36, 300, W - 36, H - 36))
    y = heading(c, "Inside the crop box", 72, H - 90)
    paragraph(c, INTRO[0], 72, y, W - 144)
    c.setFont("Serif", 10.5)
    c.drawString(72, 200, "This line lies outside the crop box and must not be read.")
    c.save()


@fixture("digital-multiscript", ["text layer in many scripts", "right-to-left run order", "readable() / unreadable layer kept", "CJK line joins"],
         configs=["auto", "ocr", "text", "auto-scripts"])
def _(path):
    c = new_canvas(path)
    x, y = 72, H - 90
    y = heading(c, "Languages", x, y)
    lines = [
        ("Serif", "English: the delta changes shape within weeks."),
        ("Serif", "Русский: дельта меняет форму за несколько недель."),
        ("Serif", "Ελληνικά: το δέλτα αλλάζει σχήμα μέσα σε λίγες εβδομάδες."),
        ("CJK", "中文：三角洲的形状在几周内就会改变。"),
        ("CJK", "泥沙在潮汐作用下不断移动。"),
        ("Sans", "Français : le delta change de forme en quelques semaines."),
    ]
    for font, text in lines:
        c.setFont(font, 11)
        c.drawString(x, y, text)
        y -= 20
    # Arabic, glyphs placed right to left (visual order), as most producers write it.
    c.setFont("Sans", 12)
    arabic = "تتغير الدلتا خلال أسابيع"
    c.drawRightString(W - 72, y, arabic[::-1])
    c.save()


def raster_of(name: str) -> Path:
    return OUT / f"{name}.pdf"


@fixture("scan-article", ["no text layer", "OCR path", "orientation (upright)", "deskew (none)"])
def _(path):
    img = scanify(render_gray(raster_of("digital-article"), 0, 150), seed=1)
    c = new_canvas(path)
    image_page(c, img)
    c.save()


@fixture("scan-rot180", ["orient.onnx turns 180", "boxes in upright page"])
def _(path):
    img = scanify(render_gray(raster_of("digital-article"), 0, 150), seed=2).rotate(180)
    c = new_canvas(path)
    image_page(c, img)
    c.save()


@fixture("scan-rot90", ["orient.onnx quarter turn", "landscape raster"])
def _(path):
    img = scanify(render_gray(raster_of("digital-tables"), 0, 150), seed=3).rotate(90, expand=True)
    c = new_canvas(path, pagesize=(H, W))
    image_page(c, img, H, W)
    c.save()


@fixture("scan-skew", ["deskew (about 2.5 degrees)", "unrotate_box"])
def _(path):
    img = scanify(render_gray(raster_of("digital-article"), 0, 150), seed=4, angle=2.5)
    c = new_canvas(path)
    image_page(c, img)
    c.save()


@fixture("scan-tiny-text", ["adaptive second detection pass (tiny text)"])
def _(path):
    tmp = OUT / "_tiny.pdf"
    c = new_canvas(tmp)
    y = H - 50
    c.setFont("Serif", 5)
    text = " ".join(INTRO + [METHODS, RESULTS])
    for i in range(3):
        for line in wrap(text, "Serif", 5, W - 100):
            c.drawString(50, y, line)
            y -= 6.5
        y -= 6
    c.save()
    img = scanify(render_gray(tmp, 0, 300), seed=5)
    tmp.unlink()
    c = new_canvas(path)
    image_page(c, img)
    c.save()


@fixture("scan-multiscript", ["recognizer scripts: Latin, Cyrillic, Greek, Devanagari, Bengali", "Devanagari/Bengali routed to world"],
         configs=["auto", "ocr", "text", "ocr-scripts"])
def _(path):
    img = text_image([
        ("Field notes in five scripts", "Sans", 34),
        ("", "Sans", 20),
        ("The delta changes shape within a few weeks.", "Sans", 26),
        ("Дельта меняет форму за несколько недель.", "Sans", 26),
        ("Το δέλτα αλλάζει σχήμα μέσα σε λίγες εβδομάδες.", "Sans", 26),
        ("डेल्टा का आकार कुछ हफ्तों में बदल जाता है।", "FreeSerif", 30),
        ("নদীর মোহনা কয়েক সপ্তাহে বদলে যায়।", "FreeSans", 30),
        ("Turbidity peaked two hours after high water.", "Sans", 26),
    ])
    c = new_canvas(path)
    image_page(c, scanify(img, seed=6))
    c.save()


@fixture("scan-chinese", ["script.onnx routing", "rec_cjk.onnx", "CJK joins without spaces"], configs=["auto", "ocr", "auto-scripts", "ocr-scripts"])
def _(path):
    body = [
        ("三角洲泥沙输移观测", "CJK", 40),
        ("", "CJK", 16),
        ("一、研究背景", "CJK", 32),
        ("小型潮汐三角洲的形状在几周内就会发生变化，", "CJK", 28),
        ("因此它们是研究细颗粒泥沙运动的天然实验室。", "CJK", 28),
        ("本文总结了一个季度在十二个站点的观测结果。", "CJK", 28),
        ("", "CJK", 16),
        ("二、观测方法", "CJK", 32),
        ("我们结合了浊度传感器、重复测深和抓斗采样。", "CJK", 28),
        ("传感器每十分钟记录一次数据，测深在每次大潮时重复。", "CJK", 28),
        ("Station A1 depth 2.4 m", "Sans", 26),
    ]
    c = new_canvas(path)
    image_page(c, scanify(text_image(body), seed=7))
    c.save()


@fixture("ocr-layer", ["invisible text (OCR layer) is not trusted"])
def _(path):
    img = scanify(render_gray(raster_of("digital-article"), 0, 150), seed=8)
    c = new_canvas(path)
    image_page(c, img)
    t = c.beginText(72, H - 90)
    t.setTextRenderMode(3)
    t.setFont("Serif", 10.5)
    for line in [TITLE, AUTHORS] + wrap(" ".join(INTRO), "Serif", 10.5, W - 144):
        t.textLine(line)
    c.drawText(t)
    c.save()


@fixture("broken-font-map", ["broken font map (private-use codes)", "OCR with turn=False when glyphs run upright"])
def _(path):
    img = scanify(render_gray(raster_of("digital-article"), 0, 150), seed=9)
    c = new_canvas(path)
    image_page(c, img)
    # A visible (render mode 0) but white text layer whose codes are private-use characters.
    c.setFillColorRGB(1, 1, 1)
    c.setFont("Sans", 10.5)
    y = H - 90
    for line in wrap(" ".join(INTRO), "Serif", 10.5, W - 144)[:8]:
        c.drawString(72, y, "".join(chr(0xE000 + (ord(ch) % 200)) if not ch.isspace() else " " for ch in line))
        y -= 14
    c.save()


@fixture("hybrid-image-text", ["text layer + OCR of text inside an image (source=hybrid)"])
def _(path):
    c = new_canvas(path)
    x, y = 72, H - 90
    y = heading(c, "Figure with labels", x, y)
    y = paragraph(c, INTRO[0], x, y, W - 144)
    fig = text_image([("Flood tide: landward transport", "Sans", 30), ("Ebb tide: seaward transport", "Sans", 30),
                      ("Net: +12 t per cycle", "Sans", 30)], size_px=(900, 260), margin=(30, 30))
    buf = io.BytesIO()
    fig.save(buf, format="PNG")
    buf.seek(0)
    c.drawImage(ImageReader(buf), x, y - 170, 432, 125)
    c.setFont("Serif", 9)
    c.drawString(x, y - 186, "Figure 1: Transport directions (raster image with text).")
    paragraph(c, RESULTS, x, y - 215, W - 144)
    c.save()


@fixture("blank-and-image", ["blank page", "page with an image and no text"])
def _(path):
    c = new_canvas(path)
    c.showPage()  # blank page
    rng = np.random.default_rng(10)
    noise = (rng.random((300, 400)) * 60 + 150).astype(np.uint8)
    img = Image.fromarray(noise, "L").filter(ImageFilter.GaussianBlur(3)).resize((800, 600))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    buf.seek(0)
    c.drawImage(ImageReader(buf), 100, 250, 400, 300)
    c.save()


@fixture("encrypted", ["password-protected PDF (InputError without the password)"], password="lab-password",
         configs=["auto", "auto-nopass"])
def _(path):
    c = new_canvas(path, encrypt=StandardEncryption("lab-password", ownerPassword="lab-owner", strength=128))
    article_page(c)
    c.save()


@fixture("form", ["AcroForm: without a form environment PDFium draws no widgets, so field values are not read (pypdfium2 without init_forms)"])
def _(path):
    c = new_canvas(path)
    x, y = 72, H - 90
    y = heading(c, "Sample registration form", x, y)
    c.setFont("Sans", 10)
    for label, value in [("Station", "A1"), ("Observer", "L. Haddad"), ("Date", "2026-05-14")]:
        c.drawString(x, y, f"{label}:")
        c.acroForm.textfield(name=label.lower(), value=value, x=x + 80, y=y - 6, width=200, height=20,
                             fontName="Helvetica", fontSize=10, borderWidth=1)
        y -= 34
    c.drawString(x, y, "Duplicate sample taken:")
    c.acroForm.checkbox(name="dup", checked=True, x=x + 150, y=y - 4, size=14)
    c.save()


@fixture("huge-page", ["page above MAX_PAGE_PIXELS renders at a lower dpi"], configs=["auto", "ocr"])
def _(path):
    pw, ph = 4200.0, 3600.0  # 15.1 M pt^2 > 100 MP at 200 dpi
    c = new_canvas(path, pagesize=(pw, ph))
    y = ph - 300
    c.setFont("Sans-Bold", 120)
    c.drawString(300, y, "Site map of the delta")
    c.setFont("Sans", 60)
    for line in ["Station A1: main channel", "Station B2: eastern flats", "Station C1: western distributary"]:
        y -= 160
        c.drawString(300, y, line)
    c.setLineWidth(8)
    c.rect(300, 300, pw - 600, y - 600)
    c.save()


@fixture("math", ["math lines (math pack)", "inline LaTeX", "display equations"], configs=["auto", "ocr", "auto-math", "ocr-math"])
def _(path):
    c = new_canvas(path)
    x, y = 72, H - 90
    y = heading(c, "5 Transport model", x, y)
    y = paragraph(c, "The suspended load per unit width is modelled as the product of depth, velocity and concentration, "
                     "integrated over one tidal cycle.", x, y, W - 144)
    c.setFont("Serif", 12)

    def sup_sub(xx, yy, base, sup=None, sub=None):
        c.setFont("Serif", 12)
        c.drawString(xx, yy, base)
        xx += pdfmetrics.stringWidth(base, "Serif", 12)
        if sub:
            c.setFont("Serif", 8)
            c.drawString(xx, yy - 3, sub)
        if sup:
            c.setFont("Serif", 8)
            c.drawString(xx, yy + 5, sup)
        return xx + pdfmetrics.stringWidth(sup or sub or "", "Serif", 8) + 1

    xx = sup_sub(200, y - 10, "q", sub="s")
    xx = sup_sub(xx, y - 10, " = ∑")
    xx = sup_sub(xx, y - 10, " h", sub="i")
    xx = sup_sub(xx, y - 10, " u", sub="i")
    sup_sub(xx, y - 10, " c", sub="i")
    y -= 40
    # a fraction
    c.setFont("Serif", 12)
    c.drawString(200, y, "E =")
    c.drawCentredString(250, y + 8, "m v")
    c.setLineWidth(0.7)
    c.line(235, y + 4, 265, y + 4)
    c.drawCentredString(250, y - 8, "2")
    y -= 40
    c.setFont("Serif", 10.5)
    c.drawString(x, y, "where h is the depth, u the velocity and c the concentration, with 0 ≤ c ≤ 1 and α² < β.")
    c.save()


@fixture("multipage-mixed", ["mixed sources across pages (text, ocr, text)", "page order"], configs=["auto", "ocr"])
def _(path):
    scan = scanify(render_gray(raster_of("digital-two-column"), 0, 150), seed=11)
    c = new_canvas(path)
    article_page(c, 1)
    c.showPage()
    image_page(c, scan)
    c.showPage()
    tables_page(c)
    c.save()


# ---------------------------------------------------------------------------
# indra-ocr 1.1 fixtures: scripts, right-to-left and vertical pages, sideways
# tables, dark lines, list markers and leaders, a large tilt, surrogate pairs and
# a legacy font
# ---------------------------------------------------------------------------


def _arabic_form(c: str, kind: str) -> str | None:
    try:
        return unicodedata.lookup(f"{unicodedata.name(c)} {kind} FORM")
    except (KeyError, ValueError):
        return None


_LAM_ALEF = {"آ": "ﻵ", "أ": "ﻷ", "إ": "ﻹ", "ا": "ﻻ"}  # isolated; +1 final


def shape_arabic(text: str) -> str:
    """Logical Arabic to presentation forms (contextual glyph variants and the
    lam-alef ligatures), still in logical order: what a renderer draws, for a
    PDF writer without a shaping engine. PDFium maps the forms back to letters."""
    chars, out, i = list(text), [], 0

    def letter(c):
        return _arabic_form(c, "ISOLATED") is not None or _arabic_form(c, "FINAL") is not None

    def dual(c):  # joins to the next letter too
        return _arabic_form(c, "INITIAL") is not None

    def joined_before(i):
        j = i - 1
        while j >= 0 and unicodedata.category(chars[j]) == "Mn":
            j -= 1
        return j >= 0 and letter(chars[j]) and dual(chars[j])

    def letter_after(i):
        j = i + 1
        while j < len(chars) and unicodedata.category(chars[j]) == "Mn":
            j += 1
        return j < len(chars) and letter(chars[j])

    while i < len(chars):
        c = chars[i]
        if not letter(c):
            out.append(c)
            i += 1
            continue
        if c == "ل" and i + 1 < len(chars) and chars[i + 1] in _LAM_ALEF:
            iso = _LAM_ALEF[chars[i + 1]]
            out.append(chr(ord(iso) + 1) if joined_before(i) else iso)
            i += 2
            continue
        nxt = letter_after(i) and dual(c)
        kind = ("MEDIAL" if nxt else "FINAL") if joined_before(i) else ("INITIAL" if nxt else "ISOLATED")
        out.append(_arabic_form(c, kind) or _arabic_form(c, "ISOLATED") or c)
        i += 1
    return "".join(out)


def visual(text: str) -> str:
    """A right-to-left line in visual order (left to right on the page)."""
    from indra_ocr.rtl import flip

    return flip(text, base_rtl=True)


def rtl_image(lines: list[tuple[str, str, int, int]], size_px=(1275, 1650), top=140) -> Image.Image:
    """Right-to-left lines (text, font key, pixel size, right edge x) drawn with Pillow
    (libraqm: bidi and shaping), top-down; an empty text skips its size."""
    img = Image.new("L", size_px, 255)
    d = ImageDraw.Draw(img)
    y = top
    for text, font, px, right in lines:
        if text:
            f = ImageFont.truetype(str(FONT_FILES[font]), px, layout_engine=ImageFont.Layout.RAQM)
            d.text((right, y), text, font=f, fill=20, direction="rtl", anchor="ra")
            y += int(px * 1.7)
        else:
            y += px
    return img


AR_TITLE = "نقل الرواسب في دلتا صغيرة"
AR_RIGHT = [
    "تتغير الدلتا الصغيرة خلال أسابيع قليلة،",
    "ولذلك فهي مختبر طبيعي لدراسة حركة",
    "الطين والرمل بين القنوات والمسطحات.",
    "أجرينا القياسات في 12 محطة على طول",
    "القناة الرئيسية وفرعيها خلال موسم واحد.",
    "سجلت أجهزة العكارة القيم كل 10 دقائق،",
    "واستخدمنا جهاز GPS لتحديد المواقع.",
]
AR_LEFT = [
    "حمل الفرع الشرقي معظم الحمولة العالقة",
    "أثناء المد، بينما صدر الفرع الغربي",
    "الرواسب أثناء الجزر. وكان صافي النقل",
    "باتجاه اليابسة بنسبة 65 في المئة تقريبا،",
    "وهو ما يتفق مع امتلاء القناة الرئيسية",
    "قرب مصبها. انظر الجدول 2 في الملحق B.",
]


@fixture("scan-arabic", ["Arabic scan, two columns (right column first)", "script routing to rec_rtl", "RTL page: order on mirrored boxes",
                         "digits and Latin inside RTL lines (rtl.flip)"],
         configs=["auto", "ocr", "auto-scripts", "ocr-scripts"])
def _(path):
    img = Image.new("L", (1275, 1650), 255)
    d = ImageDraw.Draw(img)
    f = ImageFont.truetype(str(FONT_FILES["FreeSerif"]), 30, layout_engine=ImageFont.Layout.RAQM)
    ft = ImageFont.truetype(str(FONT_FILES["FreeSerif"]), 44, layout_engine=ImageFont.Layout.RAQM)
    d.text((1165, 150), AR_TITLE, font=ft, fill=20, direction="rtl", anchor="ra")
    for right, lines in ((1165, AR_RIGHT), (615, AR_LEFT)):
        y = 260
        for line in lines:
            d.text((right, y), line, font=f, fill=20, direction="rtl", anchor="ra")
            y += 52
    c = new_canvas(path)
    image_page(c, scanify(img, seed=21))
    c.save()


@fixture("scan-hebrew", ["Hebrew lines (rec_rtl)", "RTL page: lone bullet markers join the item on their left (tidy_lines rtl)"],
         configs=["auto", "ocr", "auto-scripts", "ocr-scripts"])
def _(path):
    img = Image.new("L", (1275, 1650), 255)
    d = ImageDraw.Draw(img)
    fs = str(FONT_FILES["FreeSerif"])
    f = ImageFont.truetype(fs, 32, layout_engine=ImageFont.Layout.RAQM)
    ft = ImageFont.truetype(fs, 46, layout_engine=ImageFont.Layout.RAQM)
    right = 1160
    d.text((right, 150), "תצפיות שדה בדלתא קטנה", font=ft, fill=20, direction="rtl", anchor="ra")
    y = 250
    for line in ["הדלתא הקטנה משנה את צורתה בתוך שבועות ספורים,",
                 "ולכן היא מעבדה טבעית לחקר תנועת הבוץ והחול.",
                 "מדדנו עכירות, עומק ודגימות קרקעית ב-12 תחנות:"]:
        d.text((right, y), line, font=f, fill=20, direction="rtl", anchor="ra")
        y += 56
    y += 20
    for item in ["כיול כל חיישן מול תקן פורמזין.", "מדידת עומק לאורך חתכים קבועים.", "ניפוי, ייבוש ושקילה של כל דגימה."]:
        d.text((right, y), "•", font=f, fill=20, direction="rtl", anchor="ra")  # the marker, set apart
        d.text((right - 60, y), item, font=f, fill=20, direction="rtl", anchor="ra")
        y += 56
    y += 20
    for line in ["התוצאות מראות הסעה נטו לכיוון היבשה,", "בהתאם להתמלאות הערוץ הראשי ליד שפכו."]:
        d.text((right, y), line, font=f, fill=20, direction="rtl", anchor="ra")
        y += 56
    c = new_canvas(path)
    image_page(c, scanify(img, seed=22))
    c.save()


def arabic_layer_page(c, actual_text: bool) -> None:
    """Arabic set right-aligned in a text layer (shaped glyphs, ToUnicode to letters).
    actual_text: each word also carries its letters as /ActualText (logical order):
    pdfium then lays the letters out left to right, so the layer reads in visual order."""

    def utf16(s: str) -> str:
        return "<FEFF" + s.encode("utf-16-be").hex().upper() + ">"

    def line(text: str, y: float, size: float) -> None:
        c.setFont("FreeSerif", size)
        if not actual_text:
            c.drawRightString(W - 72, y, visual(shape_arabic(text)))
            return
        # visual order of words (and numbers), each word drawn left to right
        words = visual(text).split(" ")
        x = W - 72 - pdfmetrics.stringWidth(visual(shape_arabic(text)), "FreeSerif", size)
        for w in words:
            glyphs = visual(shape_arabic(visual(w))) if any(unicodedata.bidirectional(ch) in ("R", "AL") for ch in w) else w
            c._code.append(f"/Span <</ActualText {utf16(visual(w))}>> BDC")
            c.drawString(x, y, glyphs)
            c._code.append("EMC")
            x += pdfmetrics.stringWidth(glyphs + " ", "FreeSerif", size)

    lines = AR_RIGHT + AR_LEFT
    if actual_text:
        # No neutral punctuation: PDFium WASM (@embedpdf/pdfium 2.15.1) and pypdfium2
        # 5.14.0 put a comma or full stop at the end of an RTL word on different sides
        # of the word in this layer (the text-page char order differs).
        lines = [t.replace("،", "").replace(".", "") for t in lines]
    y = H - 90
    line(AR_TITLE, y, 20)
    y -= 40
    for text in lines:
        line(text, y, 13)
        y -= 22


@fixture("digital-arabic", ["Arabic text layer in logical order (trusted)", "layer check: router agrees (rtl)", "RTL page: text-layer lines ordered mirrored"],
         configs=["auto", "ocr", "text", "auto-scripts"])
def _(path):
    c = new_canvas(path)
    arabic_layer_page(c, actual_text=False)
    c.save()


@fixture("digital-arabic-visual", ["right-to-left text in visual order (ActualText per word): VISUAL_RTL, not trusted",
                                   "OCR reads the page (scripts); no neutral punctuation (PDFium builds differ there)"],
         configs=["auto-scripts", "ocr-scripts"])
def _(path):
    c = new_canvas(path)
    arabic_layer_page(c, actual_text=True)
    c.save()


@fixture("scan-world", ["world recognizer: Devanagari, Thai, Tamil, Ethiopic", "Georgian: router unsure, read by base and world (higher confidence wins)",
                        "world LM"],
         configs=["auto", "ocr", "auto-scripts", "ocr-scripts"])
def _(path):
    img = text_image([
        ("Field notes in five scripts", "Sans", 34),
        ("", "Sans", 20),
        ("नदी का मुहाना कुछ हफ्तों में बदल जाता है।", "FreeSerif", 32),
        ("हमने बारह स्थानों पर पानी की गहराई मापी।", "FreeSerif", 32),
        ("สามเหลี่ยมปากแม่น้ำเปลี่ยนรูปร่างภายในไม่กี่สัปดาห์", "Thai", 32),
        ("เราวัดความขุ่นของน้ำทุกสิบนาที", "Thai", 32),
        ("დელტა რამდენიმე კვირაში იცვლის ფორმას.", "FreeSerif", 32),
        ("ჩვენ გავზომეთ წყლის სიღრმე თორმეტ წერტილში.", "FreeSerif", 32),
        ("நதி முகத்துவாரம் சில வாரங்களில் மாறுகிறது.", "FreeSerif", 30),
        ("ወንዙ በጥቂት ሳምንታት ውስጥ ቅርጹን ይለውጣል።", "FreeSerif", 32),
        ("Turbidity peaked two hours after high water.", "Sans", 26),
    ])
    c = new_canvas(path)
    image_page(c, scanify(img, seed=23))
    c.save()


@fixture("scan-korean", ["Korean (rec_cjk reads Hangul as jamo; NFC composes syllables)", "cjk LM"],
         configs=["auto", "ocr", "auto-scripts", "ocr-scripts"])
def _(path):
    img = text_image([
        ("삼각주 퇴적물 관측 보고서", "CJK", 40),
        ("", "CJK", 16),
        ("작은 조석 삼각주는 몇 주 만에 모양이 바뀝니다.", "CJK", 30),
        ("그래서 고운 진흙과 모래가 수로와 갯벌 사이를", "CJK", 30),
        ("어떻게 이동하는지 연구하기 좋은 자연 실험실입니다.", "CJK", 30),
        ("우리는 열두 지점에서 한 계절 동안 관측했습니다.", "CJK", 30),
        ("탁도계는 10분마다 값을 기록했습니다.", "CJK", 30),
        ("Station A1: 수심 2.4 m", "CJK", 30),
    ])
    c = new_canvas(path)
    image_page(c, scanify(img, seed=24))
    c.save()


JA_TEXT = ("小さな潮汐三角州は数週間で形を変えるため、細かい泥や砂が水路と干潟の間をどのように動くかを調べる自然の実験室として役に立つ。"
           "本稿では、本流と二つの分流に沿った十二の地点で一季節にわたって行った観測をまとめる。"
           "濁度計、繰り返しの測深、採泥を組み合わせた。濁度計は十分ごとに記録し、測深は大潮のたびに繰り返した。"
           "試料は水分の損失を抑えるため当日にふるい分けて重さを量り、すべての値を現地の複製と照合した。"
           "東の分流は上げ潮の間に浮遊土砂の大部分を運び、西の分流は下げ潮の間に土砂を外へ運び出した。"
           "季節を通じた正味の輸送は陸側に向かい、河口付近での本流の埋積と一致していた。")


@fixture("scan-vertical-ja", ["vertical Japanese scan: orient.onnx class 4 (VERTICAL)", "page turned a quarter turn, every line to rec_cjk",
                              "order from xycut_blocks (note order=xycut)", "boxes mapped back (x, y) -> (W - y, x)"],
         configs=["auto", "ocr", "auto-scripts", "ocr-scripts"])
def _(path):
    img = Image.new("L", (1275, 1650), 255)
    d = ImageDraw.Draw(img)
    px, top = 30, 130
    f = ImageFont.truetype(str(FONT_FILES["JP"]), px, layout_engine=ImageFont.Layout.RAQM)
    per = (1650 - 2 * top) // px
    x = 1275 - 130 - px
    for i in range(0, len(JA_TEXT), per):
        d.text((x, top), JA_TEXT[i:i + per], font=f, fill=20, direction="ttb", language="ja")
        x -= 2 * px
    c = new_canvas(path)
    image_page(c, scanify(img, seed=25))
    c.save()


@fixture("digital-vertical-ja", ["vertical text layer (vertical_layout: steps go down)", "layer read in the page turned a quarter turn (frame 3)",
                                 "a horizontal title on a vertical page becomes a sideways run"],
         configs=["auto", "ocr", "text", "auto-scripts"])
def _(path):
    c = new_canvas(path)
    size, top = 14, H - 110
    c.setFont("JP", 11)
    c.drawString(72, H - 60, "三角州の土砂輸送（縦書きの試料）")  # horizontal running title
    per = int((top - 72) / size)
    x = W - 90
    for i in range(0, len(JA_TEXT), per):
        y = top
        for ch in JA_TEXT[i:i + per]:
            c.setFont("JP", size)
            c.drawString(x, y, ch)
            y -= size
        x -= size * 1.9
    c.save()


SIDE_TABLE = TABLE1 + [["C2", "1.6", "49.8", "74"], ["D1", "2.9", "22.4", "51"]]


@fixture("digital-sideways", ["p0: /Rotate 90 on upright content: page_turn, read with set_rotation(0)",
                              "p1: table drawn sideways without /Rotate: page_turn, layer read turned (rot90 path)",
                              "p1: upright caption on the turned page: a sideways run read as its own line"],
         configs=["auto", "ocr", "text"])
def _(path):
    c = new_canvas(path)
    # Page 1: a landscape table page (792 x 612) shown portrait by /Rotate 90 (reportlab
    # swaps the media box with the rotation: draw on 792 x 612).
    c.setPageRotation(90)
    y = heading(c, "Table 4: Station summary (landscape page)", 72, W - 80)
    grid_table(c, 72, y - 10, [140, 140, 180, 160], SIDE_TABLE, row_h=24, size=11)
    c.showPage()
    c.setPageRotation(0)
    # Page 2: portrait page, the table drawn turned 90 degrees counter-clockwise.
    c.setPageSize((W, H))
    c.saveState()
    c.translate(90, 70)  # x runs up the page, y to the left: rows go right
    c.rotate(90)
    y = heading(c, "Table 5: Station summary (set sideways)", 0, 0)
    grid_table(c, 0, y - 10, [130, 130, 170, 150], SIDE_TABLE, row_h=22, size=10.5)
    c.restoreState()
    c.setFont("Serif", 10)
    c.drawString(72, 40, "Turn the page to read Table 5.")
    c.save()


TOC = [("1", "Introduction", "3"), ("2", "Field programme", "5"), ("3", "Sediment budget", "9"), ("4", "Discussion", "14")]


@fixture("digital-toc", ["light-on-dark banner and table head (is_dark_line: read inverted)", "dot leaders and fill-in rules (tidy_lines drops them)",
                         "lone list markers set apart join their item (tidy_lines, text-layer and recognizer tokens)"],
         configs=["auto", "ocr", "text"])
def _(path):
    c = new_canvas(path)
    # banner: white text on a black band
    c.setFillColorRGB(0, 0, 0)
    c.rect(54, H - 120, W - 108, 50, fill=1, stroke=0)
    c.setFillColorRGB(1, 1, 1)
    c.setFont("Sans-Bold", 22)
    c.drawString(72, H - 103, "Delta Field Report 2026")
    c.setFillColorRGB(0, 0, 0)
    y = heading(c, "Contents", 72, H - 160)
    c.setFont("Serif", 11)
    for num, title, page in TOC:
        c.drawString(72, y, f"{num} {title}")
        x0 = 72 + pdfmetrics.stringWidth(f"{num} {title}", "Serif", 11) + 30
        c.drawString(x0, y, "." * int((W - 130 - x0) / pdfmetrics.stringWidth(".", "Serif", 11)))
        c.drawRightString(W - 72, y, page)
        y -= 20
    y -= 16
    y = heading(c, "Checklist", 72, y)
    c.setFont("Serif", 11)
    for mark, item in [("•", "Calibrate each sensor before the survey."), ("•", "Mark every station with two stakes."),
                       ("1.", "Record the depth at spring tide."), ("2.", "Sieve and weigh the grab samples."), ("(a)", "Keep a field duplicate.")]:
        c.drawString(80, y, mark)
        c.drawString(112, y, item)
        y -= 20
    y -= 16
    y = heading(c, "Sample log", 72, y)
    # a table with a dark head row (white text)
    col_w, row_h = [120, 120, 140], 22
    rows = [["Sample", "Station", "Mass (g)"], ["S-01", "A1", "412.5"], ["S-02", "B2", "388.0"], ["S-03", "C1", "455.2"]]
    c.setFillColorRGB(0.1, 0.1, 0.1)
    c.rect(72, y - row_h, sum(col_w), row_h, fill=1, stroke=0)
    for r, row in enumerate(rows):
        c.setFillColorRGB(1, 1, 1) if r == 0 else c.setFillColorRGB(0, 0, 0)
        c.setFont("Sans-Bold" if r == 0 else "Sans", 10)
        for k, cell in enumerate(row):
            c.drawString(72 + sum(col_w[:k]) + 6, y - (r + 1) * row_h + 7, cell)
    c.setFillColorRGB(0, 0, 0)
    c.setLineWidth(0.6)
    for r in range(1, len(rows) + 1):
        c.line(72, y - r * row_h, 72 + sum(col_w), y - r * row_h)
    y -= len(rows) * row_h + 36
    c.setFont("Serif", 11)
    for label in ["Observer", "Date"]:
        c.drawString(72, y, f"{label}:")
        c.drawString(150, y, "_" * 30)
        y -= 24
    c.drawString(72, y, "Signature:")
    c.drawString(150, y, "." * 60)
    c.save()


@fixture("scan-tilt30", ["page tilted 30 degrees (deskew searches +-45)", "boxes mapped back through the tilt"],
         configs=["auto", "ocr"])
def _(path):
    full = render_gray(raster_of("digital-article"), 0, 150)
    block = full.crop((90, 120, 1185, 900)).rotate(30, resample=Image.BICUBIC, expand=True, fillcolor=255)
    img = Image.new("L", (1275, 1650), 255)
    img.paste(block, ((1275 - block.width) // 2, (1650 - block.height) // 2))
    c = new_canvas(path)
    image_page(c, scanify(img, seed=26))
    c.save()


@fixture("digital-math-italic", ["characters above U+FFFF in a text layer (UTF-16 surrogate pairs: math italic letters)"],
         configs=["auto", "ocr", "text"])
def _(path):
    c = new_canvas(path)
    y = heading(c, "6 Notation", 72, H - 90)
    lines = [
        "Let 𝑥 be the water depth and 𝑣 the mean velocity at a station.",
        "The flux per unit width is then 𝑞 = 𝑥 𝑣, measured in square metres per second.",
        "Over one tidal cycle the suspended load is the integral of 𝑞 times the",
        "concentration, which we write as 𝐿 for the whole season. The angle 𝛼",
        "describes the slope of the bed; small values of 𝛼 mean a flat channel.",
    ]
    c.setFont("FreeSerif", 12)
    for line in lines:
        c.drawString(72, y, line)
        y -= 18
    c.save()


# Devanagari drawn from a font whose ToUnicode stores Latin codes, like the legacy
# Hindi fonts (Kruti Dev, DevLys): the layer says Latin while the page shows Devanagari.
LEGACY_LINES = [
    "नदी का पानी तेज बहता है",
    "हम बारह जगह पर गहराई मापते हैं",
    "पानी का रंग मटमैला है",
    "रेत और मिट्टी नदी के साथ बहती है",
    "हर सुबह नमूना लेते हैं",
    "मौसम के अंत तक नतीजे आए",
    "नहर का तल ऊपर उठा है",
]


@fixture("digital-legacy-hindi", ["legacy font: a layer of Latin codes drawn as Devanagari (layer check: router says world) -> NOT_THE_PAGE, OCR"],
         configs=["auto", "text", "auto-scripts"])
def _(path):
    letters = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"
    remap: dict[int, str] = {}
    for ch in "".join(LEGACY_LINES):
        if not ch.isspace() and ord(ch) not in remap:
            remap[ord(ch)] = letters[len(remap) % len(letters)]
    REMAPS["Legacy"] = remap
    c = new_canvas(path)
    y = heading(c, "Field diary", 72, H - 90)
    c.setFont("Legacy", 18)
    for line in LEGACY_LINES:
        c.drawString(72, y, line)
        y -= 30
    c.save()


def sha256(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest()


def main() -> None:
    if not features.check("raqm"):
        sys.exit("Pillow needs libraqm (complex script shaping) for the Devanagari/Bengali rasters")
    OUT.mkdir(exist_ok=True)
    index = []
    # Digital fixtures first: some rasters are renders of them.
    for f in sorted(FIXTURES, key=lambda f: not f["name"].startswith("digital")):
        path = OUT / f"{f['name']}.pdf"
        f["_fn"](path)
        doc = pdfium.PdfDocument(str(path), password=f.get("password"))
        pages = len(doc)
        doc.close()
        entry = {k: v for k, v in f.items() if not k.startswith("_")}
        entry.update(file=f"pdf/{path.name}", pages=pages, bytes=path.stat().st_size, sha256=sha256(path))
        index.append(entry)
        print(f"{path.name:28s} {pages} p  {path.stat().st_size / 1024:7.1f} KB")
    order = [f["name"] for f in FIXTURES]
    index.sort(key=lambda e: order.index(e["name"]))
    meta = {
        "generator": "tools/fixtures/make_fixtures.py",
        "fonts": {k: {"file": str(p), "sha256": sha256(p)} for k, p in FONT_FILES.items()},
        "fixtures": index,
    }
    (OUT.parent / "fixtures.json").write_text(json.dumps(meta, indent=2, ensure_ascii=False) + "\n")


if __name__ == "__main__":
    main()
