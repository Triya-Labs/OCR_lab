"""OpenCV/numpy test vectors for packages/indra-ts imgops (the cv2 calls indra-ocr makes).

Written by make_golden.py into golden/_imgops/: cases.json plus .npy.gz arrays.
Every case is an input, the exact cv2 call indra-ocr would make, and cv2's output.
"""

from __future__ import annotations

import json
from pathlib import Path

import cv2
import numpy as np
import pypdfium2 as pdfium


def page_gray(fixtures: Path, name: str, scale: float) -> np.ndarray:
    doc = pdfium.PdfDocument(str(fixtures / "pdf" / f"{name}.pdf"))
    arr = doc[0].render(scale=scale, grayscale=True).to_numpy()
    doc.close()
    return np.ascontiguousarray(arr[..., 0] if arr.ndim == 3 else arr)


def generate(fixtures: Path, golden: Path, out: Path, recorder_cls) -> None:
    out.mkdir(parents=True, exist_ok=True)
    rec = recorder_cls(out, True, False)
    rec.begin(0)
    arr = rec.array
    rng = np.random.default_rng(1234)
    cases: list[dict] = []

    page = page_gray(fixtures, "scan-article", 200 / 72)  # 1700 x 2200, the OCR render of a scan
    small_page = page_gray(fixtures, "digital-article", 0.6)  # upscale source
    noise = rng.integers(0, 256, (193, 257), dtype=np.uint8)
    noise_even = rng.integers(0, 256, (192, 256), dtype=np.uint8)
    inputs = {"page": page, "small_page": small_page, "noise": noise, "noise_even": noise_even}
    input_refs = {k: arr(f"in-{k}", v) for k, v in inputs.items()}

    def resize(src: str, w: int, h: int, interp: str, why: str, crop=None):
        a = inputs[src]
        if crop is not None:
            x0, y0, x1, y1 = crop
            a = a[y0:y1, x0:x1]
        flag = {"area": cv2.INTER_AREA, "linear": cv2.INTER_LINEAR}[interp]
        o = cv2.resize(np.ascontiguousarray(a), (w, h), interpolation=flag)
        cases.append({"op": "resize", "src": src, "crop": crop, "w": w, "h": h, "interp": interp, "why": why,
                      "out": arr("resize", o)})

    H, W = page.shape
    s = 1024 / max(H, W)
    resize("page", round(W * s), round(H * s), "area", "page_to_input long side 1024")
    s = 768 / max(H, W)
    resize("page", max(1, round(W * s)), max(1, round(H * s)), "area", "orient_input 768")
    s = 800 / max(H, W)
    resize("page", max(1, round(W * s)), max(1, round(H * s)), "area", "estimate_skew thumbnail 800")
    resize("page", W // 2, H // 2, "area", "integer 2x area (fast path, +2>>2)")
    resize("page", 500, 700, "area", "integer 3x area (fast path, float scale)", crop=[0, 0, 1500, 2100])
    resize("page", W // 2, H // 2, "linear", "linear at exactly 2x down becomes fast area")
    sh, sw = small_page.shape
    s = 1024 / max(sh, sw)
    resize("small_page", round(sw * s), round(sh * s), "linear", "page_to_input upscale (linear)")
    resize("noise", 300, 150, "linear", "linear, up in x, down in y")
    resize("noise", 120, 90, "linear", "linear down (non-integer)")
    resize("noise", 514, 386, "linear", "linear 2x up")
    resize("noise", 300, 150, "area", "area mode emulated (x up, y down)")
    resize("noise", 100, 300, "area", "area mode emulated (x down, y up)")
    resize("noise", 600, 450, "area", "area mode emulated (both up)")
    resize("noise_even", 128, 96, "linear", "linear 2x down exact -> fast area")
    resize("noise", 64, 48, "area", "true area, non-integer")
    resize("noise", 1, 1, "area", "area to 1x1")
    # Line crops, as crop_line makes them: height 32, width round(cw * 32 / ch), at least 8.
    for _ in range(40):
        ch = int(rng.integers(6, 90))
        cw = int(rng.choice([int(rng.integers(2, 12)), int(rng.integers(12, 1400))]))
        x0 = int(rng.integers(0, W - cw))
        y0 = int(rng.integers(0, H - ch))
        out_w = max(8, min(4096, round(cw * 32 / ch)))
        resize("page", out_w, 32, "area" if ch > 32 else "linear", f"crop_line {cw}x{ch}", crop=[x0, y0, x0 + cw, y0 + ch])

    # warpAffine, as estimate_skew (float32 ink, constant 0) and rotate_page (uint8, replicate) call it.
    thumb_case = next(c for c in cases if c["why"] == "estimate_skew thumbnail 800")
    th, tw = thumb_case["h"], thumb_case["w"]
    thumb = cv2.resize(page, (tw, th), interpolation=cv2.INTER_AREA)
    ink = (255.0 - thumb.astype(np.float32)) / 255.0
    inputs["ink"] = ink
    input_refs["ink"] = arr("in-ink", ink)
    crop = page[300:1100, 200:900].copy()  # 700 x 800 uint8
    inputs["crop"] = crop
    input_refs["crop"] = arr("in-crop", crop)
    for angle in [-2.5, 0.3, 4.9]:
        c = (tw / 2, th / 2)
        M = cv2.getRotationMatrix2D(c, angle, 1.0)
        o = cv2.warpAffine(ink, M, (tw, th))
        cases.append({"op": "warp_f32_const", "src": "ink", "center": list(c), "angle": angle,
                      "M": M.tolist(), "out": arr("warp-f32", o)})
    for angle in [-4.1, -2.5, 0.3, 0.9, 2.5]:
        h, w = crop.shape
        M = cv2.getRotationMatrix2D((w / 2, h / 2), angle, 1.0)
        o = cv2.warpAffine(crop, M, (w, h), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
        cases.append({"op": "warp_u8_replicate", "src": "crop", "center": [w / 2, h / 2], "angle": angle,
                      "M": M.tolist(), "out": arr("warp-u8", o)})

    # connectedComponentsWithStats(mask, connectivity=4), on real detector masks and random blobs.
    for fixture, config in (("digital-article", "auto"), ("scan-article", "ocr")):
        page_json = json.loads((golden / fixture / config / "page-0.json").read_text())
        run = next(st for st in page_json["steps"] if st["step"] == "run:det")
        ref = run["outputs"]["out"]
        import gzip, io
        det = np.load(io.BytesIO(gzip.decompress((golden / fixture / config / ref["file"]).read_bytes())))
        prob = 1.0 / (1.0 + np.exp(-det[0, 0]))
        mask = (prob > 0.5).astype(np.uint8)
        inputs[f"mask-{fixture}"] = mask
        input_refs[f"mask-{fixture}"] = arr(f"in-mask-{fixture}", mask)
    blobs = (cv2.GaussianBlur(rng.random((240, 320)).astype(np.float32), (0, 0), 3) > 0.5).astype(np.uint8)
    inputs["mask-blobs"] = blobs
    input_refs["mask-blobs"] = arr("in-mask-blobs", blobs)
    for key in ("mask-digital-article", "mask-scan-article", "mask-blobs"):
        n, lab, stats, _ = cv2.connectedComponentsWithStats(inputs[key], connectivity=4)
        cases.append({"op": "cc4", "src": key, "n": int(n), "labels": arr("cc-labels", lab.astype(np.int32)),
                      "stats": arr("cc-stats", stats.astype(np.int32))})

    (out / "cases.json").write_text(json.dumps({"inputs": input_refs, "cases": cases}, separators=(",", ":")) + "\n")
