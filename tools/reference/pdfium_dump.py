"""Raw PDFium facts per fixture page, as pypdfium2 (the reference) reports them.

Written by make_golden.py into golden/_pdfium/<fixture>/; the TS wrapper
(packages/pdfium) is tested call for call against it: page size and rotation,
every text-page char (code, angle, box), the page-to-device affine, the page
object walk (depth 4, like indra's invisible_text_frac) and render hashes; a
page with a /Rotate also as it reads after set_rotation(0) (`rotation0`).
"""

from __future__ import annotations

import ctypes
import hashlib
import json
from pathlib import Path

import numpy as np
import pypdfium2 as pdfium
import pypdfium2.raw as R
from indra_ocr.textlayer import _device_affine

SCALES = (72 / 72, 150 / 72, 200 / 72)  # renders checked bit for bit (+ every scale the golden steps used)


def gray_sha(page, scale: float) -> tuple[list[int], str]:
    arr = page.render(scale=scale, grayscale=True).to_numpy()
    arr = np.ascontiguousarray(arr[..., 0] if arr.ndim == 3 else arr)
    return list(arr.shape), hashlib.sha256(arr.tobytes()).hexdigest()


def page_facts(page, rec, prefix: str, scales) -> dict:
    tp = page.get_textpage()
    n = tp.count_chars()
    codes = np.array([R.FPDFText_GetUnicode(tp.raw, k) for k in range(n)], np.uint32)
    angles = np.array([R.FPDFText_GetCharAngle(tp.raw, k) for k in range(n)], np.float32)
    boxes = np.zeros((n, 4), np.float64)
    l, r, b, t = (ctypes.c_double() for _ in range(4))
    ok = np.zeros(n, np.uint8)
    for k in range(n):
        ok[k] = bool(R.FPDFText_GetCharBox(tp.raw, k, l, r, b, t))
        boxes[k] = (l.value, r.value, b.value, t.value)
    tp.close()
    objects = [[int(o.type), int(o.level),
                int(R.FPDFTextObj_GetTextRenderMode(o.raw)) if o.type == R.FPDF_PAGEOBJ_TEXT else -1]
               for o in page.get_objects(max_depth=4)]
    renders = []
    for s in scales:
        shape, sha = gray_sha(page, s)
        renders.append({"scale": s, "shape": shape, "sha256": sha})
    return {
        "size": [float(v) for v in page.get_size()],
        "rotation": page.get_rotation(),
        "affine": _device_affine(page).tolist(),
        "chars": n,
        "codes": rec.array(f"{prefix}codes", codes),
        "angles": rec.array(f"{prefix}angles", angles),
        "boxes": rec.array(f"{prefix}boxes", boxes),  # l, r, b, t (FPDFText_GetCharBox order)
        "box_ok": rec.array(f"{prefix}box_ok", ok),
        "objects": objects,  # [type, level, text render mode or -1]
        "renders": renders,
    }


def dump(fx: dict, fixtures: Path, out: Path, recorder_cls, extra_scales: dict) -> None:
    """extra_scales: page -> {(scale, rotation)} that the golden steps rendered.
    A page with a /Rotate also gets ``rotation0``: the same facts after
    set_rotation(0) (document.py reads a sideways page that way)."""
    out.mkdir(parents=True, exist_ok=True)
    doc = pdfium.PdfDocument(str(fixtures / fx["file"]), password=fx.get("password"))
    pages = []
    try:
        for i in range(len(doc)):
            page = doc[i]
            rec = recorder_cls(out, True, False)
            rec.begin(i)
            w, h = page.get_size()
            used = extra_scales.get(i, set())
            rot = page.get_rotation()
            # Default scales only up to 40 MP (fast tests); scales indra actually used always.
            scales = sorted({x for x in SCALES if w * h * x * x <= 40e6} | {s for s, r in used if r == rot})
            entry = {"index": i, **page_facts(page, rec, "", scales)}
            if rot:
                page.set_rotation(0)
                scales0 = sorted({x for x in SCALES if w * h * x * x <= 40e6} | {s for s, r in used if r == 0})
                entry["rotation0"] = page_facts(page, rec, "r0-", scales0)
                page.set_rotation(rot)
            pages.append(entry)
    finally:
        doc.close()
    meta = {"fixture": fx["name"], "file": fx["file"], "password": fx.get("password"), "pages": pages}
    (out / "pdfium.json").write_text(json.dumps(meta, separators=(",", ":")) + "\n")
