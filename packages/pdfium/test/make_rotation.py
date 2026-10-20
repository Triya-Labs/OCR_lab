"""Write test/data/rotation.json: what pypdfium2 (the reference) reports for
fixture pages after page.set_rotation(r), for every r (document.py reads
sideways pages without their /Rotate). rotation.test.ts checks the wrapper's
setRotation against it.

    tools/reference/.venv/bin/python -I packages/pdfium/test/make_rotation.py  # then pnpm format
"""

import ctypes
import hashlib
import json
from pathlib import Path

import numpy as np
import pypdfium2 as pdfium
import pypdfium2.raw as R

REPO = Path(__file__).resolve().parents[3]
FIXTURES = ["digital-sideways", "digital-rotated", "digital-cropbox"]


def affine(page):
    W, H = page.get_size()
    S = 1000

    def dev(x, y):
        dx, dy = ctypes.c_int(), ctypes.c_int()
        R.FPDF_PageToDevice(page.raw, 0, 0, round(W * S), round(H * S), 0, x, y, dx, dy)
        return [dx.value, dy.value]

    return [dev(0.0, 0.0), dev(1.0, 0.0), dev(0.0, 1.0)]


def facts(page) -> dict:
    arr = page.render(scale=1.0, grayscale=True).to_numpy()
    arr = np.ascontiguousarray(arr[..., 0] if arr.ndim == 3 else arr)
    tp = page.get_textpage()
    n = tp.count_chars()
    codes = np.array([R.FPDFText_GetUnicode(tp.raw, k) for k in range(n)], "<u4")
    l, r, b, t = (ctypes.c_double() for _ in range(4))
    boxes = np.zeros((n, 4), "<f8")
    for k in range(n):
        R.FPDFText_GetCharBox(tp.raw, k, l, r, b, t)
        boxes[k] = (l.value, r.value, b.value, t.value)
    tp.close()
    return {
        "rotation": page.get_rotation(),
        "size": list(page.get_size()),
        "device": affine(page),
        "render": {"shape": list(arr.shape), "sha256": hashlib.sha256(arr.tobytes()).hexdigest()},
        "chars": n,
        "codes": hashlib.sha256(codes.tobytes()).hexdigest(),
        "boxes": hashlib.sha256(boxes.tobytes()).hexdigest(),
    }


fx = {f["name"]: f for f in json.loads((REPO / "tools/fixtures/fixtures.json").read_text())["fixtures"]}
out = {"pypdfium2": pdfium.PYPDFIUM_INFO.version, "pdfium": str(pdfium.PDFIUM_INFO.version), "fixtures": {}}
for name in FIXTURES:
    doc = pdfium.PdfDocument(str(REPO / "tools/fixtures" / fx[name]["file"]))
    pages = []
    for i in range(len(doc)):
        page = doc[i]
        rot = page.get_rotation()
        steps = []
        for r in (0, 90, 180, 270, rot):
            page.set_rotation(r)
            steps.append(facts(page))
        pages.append({"index": i, "rotation": rot, "set": steps})
    doc.close()
    out["fixtures"][name] = {"sha256": fx[name]["sha256"], "pages": pages}
path = Path(__file__).resolve().parent / "data/rotation.json"
path.parent.mkdir(exist_ok=True)
path.write_text(json.dumps(out, indent=2) + "\n")
print(f"wrote {path}")
