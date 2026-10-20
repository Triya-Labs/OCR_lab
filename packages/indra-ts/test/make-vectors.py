"""Test vectors for the indra-ocr 1.1.2 OCR-path port (packages/indra-ts), from
the pinned Python package itself (tools/reference/.venv):

    tools/reference/.venv/bin/python -I packages/indra-ts/test/make-vectors.py

Writes packages/indra-ts/test/data/v11-*.json(.gz): rtl.flip and friends,
display_len, NgramLM.logp / logp_keys / max_logp and beam_search on recorded
recognizer outputs, is_dark_line and the (tall) line crops, the deskew search
(preview, estimate_skew, _row_sharpness, uint8 warpAffine), CPython's set order,
connectedComponentsWithStats(8), picture_boxes, xycut_blocks, line_features,
tidy_lines and page_markdown with pictures. Deterministic (fixed seeds).
"""

from __future__ import annotations

import gzip
import hashlib
import json
import random
import struct
import sys
from pathlib import Path

import cv2
import numpy as np
import pypdfium2 as pdfium

ROOT = Path(__file__).resolve().parents[3]
OUT = ROOT / "packages/indra-ts/test/data"
MODELS = ROOT / "tools/reference/.models"
FIXTURES = ROOT / "tools/fixtures"

import indra_ocr.layout_post as LP  # noqa: E402
import indra_ocr.lm as LM  # noqa: E402
import indra_ocr.order_post as OP  # noqa: E402
import indra_ocr.pipeline as P  # noqa: E402
import indra_ocr.rec_preproc as RP  # noqa: E402
import indra_ocr.rtl as RTL  # noqa: E402
from indra_ocr.line_mask import crop_lines, line_darkness  # noqa: E402


def sha(a: np.ndarray) -> str:
    return hashlib.sha256(np.ascontiguousarray(a).tobytes()).hexdigest()


def f(v) -> float:
    return float(v)


def write(name: str, obj, gz: bool = False) -> None:
    data = json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode()
    p = OUT / (name + (".json.gz" if gz else ".json"))
    if gz:
        p.write_bytes(gzip.compress(data, mtime=0))
    else:
        p.write_bytes(data + b"\n")
    print(f"wrote {p.relative_to(ROOT)} ({p.stat().st_size} bytes)")


def render(fixture: str, index: int = 0, dpi: float = 200.0) -> np.ndarray:
    meta = json.loads((FIXTURES / "fixtures.json").read_text())
    fx = next(x for x in meta["fixtures"] if x["name"] == fixture)
    doc = pdfium.PdfDocument(str(FIXTURES / fx["file"]), password=fx.get("password"))
    arr = doc[index].render(scale=dpi / 72, grayscale=True).to_numpy()
    doc.close()
    return np.ascontiguousarray(arr[..., 0] if arr.ndim == 3 else arr)


# ---------------------------------------------------------------------------
# rtl.py, display_len
# ---------------------------------------------------------------------------


def rtl_vectors() -> None:
    rng = random.Random(11)
    pools = {
        "arabic": [chr(c) for c in range(0x0621, 0x064B)],
        "harakat": [chr(c) for c in range(0x064B, 0x0653)],
        "hebrew": [chr(c) for c in range(0x05D0, 0x05EB)],
        "niqqud": [chr(c) for c in range(0x05B0, 0x05BD)],
        "latin": list("abcXYZéü"),
        "digits": list("0123456789"),
        "arabic_digits": [chr(c) for c in range(0x0660, 0x066A)] + [chr(c) for c in range(0x06F0, 0x06FA)],
        "space": [" ", " ", " "],
        "punct": list(".,:;!?-%/+=\"'"),
        "brackets": list("()[]{}<>«»‹›"),
        "other": ["‌", "‍", "‎", "‏", "ـ", "ﺍ", "ﻻ", "€", "中", "😀",
                  "ܐ", "ހ", "߀", "́", "⃝"],
    }
    names = list(pools)
    cases = [
        "", "abc", "مرحبا", "مرحبا بالعالم", "שלום עולם", "abc مرحبا def", "مرحبا abc 123 بالعالم",
        "(مرحبا)", "[שלום] (abc)", "سعر 25% فقط", "الصفحة 12 من 30", "بِسْمِ اللَّهِ",
        "Hello (عربي) world", "١٢٣ عربي", "ש\"ח 100", "a(b)ج[د]e", "  مرحبا  ", "«عربي»",
    ]
    for _ in range(3000):
        k = rng.randint(1, 4)
        ps = rng.sample(names, k)
        n = rng.randint(0, 24)
        cases.append("".join(rng.choice(pools[rng.choice(ps)]) for _ in range(n)))
    out = []
    for s in cases:
        out.append({
            "s": s,
            "flip": RTL.flip(s),
            "flip_nomirror": RTL.flip(s, mirror=False),
            "flip_rtl": RTL.flip(s, base_rtl=True),
            "flip_ltr": RTL.flip(s, base_rtl=False),
            "rtl_base": RTL.rtl_base(s),
            "has_rtl": RTL.has_rtl(s),
            "clusters": RTL.clusters(s),
            "display_len": OP.display_len(s),
        })
    # every BMP + astral code point class used by is_rtl / display_len, sampled
    cps = list(range(0, 0x3000, 7)) + list(range(0xFB00, 0x10000, 3)) + list(range(0x1F000, 0x20000, 97))
    chars = [chr(c) for c in cps if not 0xD800 <= c < 0xE000]
    write("v11-rtl", {
        "cases": out,
        "is_rtl": "".join("1" if RTL.is_rtl(c) else "0" for c in chars),
        "wide": "".join("1" if OP.display_len(c) == 2 else "0" for c in chars),
        "chars": "".join(chars),
    }, gz=True)


# ---------------------------------------------------------------------------
# lm.py
# ---------------------------------------------------------------------------


def lm_vectors() -> None:
    rng = np.random.default_rng(5)
    out = {}
    for name, file in [("base", "lm.npz"), ("cjk", "lm_cjk.npz"), ("world", "lm_world.npz")]:
        lm = LM.NgramLM(MODELS / "files" / file)
        N, bits = lm.order, lm.bits
        vmask = (1 << bits) - 1
        keys = []
        for _ in range(3000):
            n = int(rng.integers(0, N))
            tab = lm.k[n]
            key = int(tab[int(rng.integers(0, len(tab)))])
            toks = [(key >> (bits * i)) & vmask for i in range(n + 1)][::-1]  # oldest first
            mode = int(rng.integers(0, 4))
            if mode == 1:  # perturb one token
                j = int(rng.integers(0, len(toks)))
                toks[j] = int(rng.integers(1, min(lm.vocab_size + 1, vmask + 1)))
            elif mode == 2:  # random history in front
                toks = [int(rng.integers(0, min(lm.vocab_size + 1, vmask + 1))) for _ in range(N - len(toks))] + toks
            toks = ([0] * N + toks)[-N:]
            k = 0
            for t in toks:
                k = (k << bits) | t
            keys.append(k)
        for _ in range(500):
            toks = [int(rng.integers(0, min(lm.vocab_size + 1, vmask + 1))) for _ in range(N)]
            k = 0
            for t in toks:
                k = (k << bits) | t
            keys.append(k)
        vals = lm.logp_keys(list(keys))
        hists = []
        for _ in range(500):
            L = int(rng.integers(0, N + 2))
            h = tuple(int(rng.integers(-1, 40)) for _ in range(L))
            t = int(rng.integers(0, 60))
            hists.append([list(h), t, lm.logp(h, t)])
        out[name] = {"order": N, "bits": bits, "vocab_size": lm.vocab_size, "max_logp": lm.max_logp,
                     "keys": [str(k) for k in keys], "logp_keys": vals, "logp": hists}
    write("v11-lm", out, gz=True)


def beam_vectors() -> None:
    """beam_search on every line the recognizers read on some fixture pages
    (the recorded blank / topv / topi), with each recognizer's LM parameters."""
    ocr = P.OrtOCR(MODELS / "scripts", threads=1)
    lms = {}
    names = {id(ocr.rec): "base", **{id(s): g for g, (s, _) in ocr.groups.items()}}
    for sid, v in ocr.lms.items():
        lms[names[sid]] = v
    cases = []
    blobs = []
    off = 0
    rng = np.random.default_rng(9)
    per = {"base": 0, "cjk": 0, "world": 0}
    group_fx = {"cjk": {"scan-korean", "scan-chinese", "scan-vertical-ja"}, "world": {"scan-world", "scan-multiscript"}}
    for fx in ["scan-article", "scan-skew", "scan-world", "scan-korean", "scan-chinese", "scan-multiscript",
               "scan-tiny-text", "scan-vertical-ja", "scan-arabic"]:
        gray = render(fx)
        small = P.preview(gray)
        a = P.estimate_skew(small)
        k = ocr.orientation(P.rotate_page(small, a) if abs(a) >= P.DESKEW_MIN else small)
        gray, k, _ = ocr._turn(gray, k, a, small)
        boxes = ocr.detect(gray)
        if not len(boxes):
            continue
        dark = line_darkness(gray, boxes[:, :4]) if ocr.window > 1 else None
        crops = crop_lines(gray, boxes[:, :4], ocr.height, dark=dark)
        tall = crop_lines(gray, boxes[:, :4], ocr.height, window=ocr.window, dark=dark)
        for gname, sess, src in [("base", ocr.rec, tall)] + [
            (g, s, crops) for g, (s, _) in ocr.groups.items() if g in lms
        ]:
            if gname != "base" and fx not in group_fx.get(gname, ()):
                continue
            sel = list(range(len(crops)))
            for part in RP.width_batches([crops[j].shape[1] for j in sel]):
                idx = [sel[i] for i in part]
                arr, widths = RP.pad_batch([src[j] for j in idx])
                res = sess.run(P.OUT_GREEDY + P.OUT_LM, {"x": arr, "widths": widths})
                best, pmax, lengths, blank, topv, topi = res
                for kk, j in enumerate(idx):
                    n = int(lengths[kk])
                    seq, pm = best[kk, :n], pmax[kk, :n]
                    keep = (seq != 0) & np.concatenate([[True], seq[1:] != seq[:-1]])
                    conf = float(pm[keep].mean()) if keep.any() else 0.0
                    lm, alpha, beta, gate = lms[gname]
                    unsure = P.MIN_CONF <= conf < gate
                    if per[gname] >= 70 or (gname == "base" and not unsure and rng.random() > 0.3):
                        continue
                    b, tv, ti = blank[kk, :n], topv[kk, :n], topi[kk, :n]
                    if not unsure and rng.random() < 0.5:
                        # a flattened copy: more candidates per step, more beam work
                        tv = (tv * np.float32(rng.uniform(0.3, 0.7))).astype(np.float32)
                        b = (b * np.float32(1.5) - np.float32(0.5)).astype(np.float32)
                    ids, steps = LM.beam_search(b, tv, ti, lm, alpha, beta, P.LM_BEAM, cand_floor=P.LM_CAND_FLOOR)
                    K = tv.shape[1]
                    blobs.append(np.ascontiguousarray(b, np.float32).tobytes())
                    blobs.append(np.ascontiguousarray(tv, np.float32).tobytes())
                    blobs.append(np.ascontiguousarray(ti, np.int32).tobytes())
                    cases.append({"fixture": fx, "lm": gname, "alpha": alpha, "beta": beta, "T": n, "K": K,
                                  "offset": off, "conf": conf, "greedy": seq[keep].tolist(),
                                  "ids": [int(i) for i in ids], "steps": [int(t) for t in steps]})
                    off += n * 4 + n * K * 4 + n * K * 4
                    per[gname] += 1
    (OUT / "v11-beam.bin.gz").write_bytes(gzip.compress(b"".join(blobs), mtime=0))
    write("v11-beam", {"cases": cases}, gz=True)
    print("beam cases", per)


# ---------------------------------------------------------------------------
# rec_preproc / line_mask
# ---------------------------------------------------------------------------


def crop_vectors() -> None:
    ocr = P.OrtOCR(MODELS / "core", threads=1)
    out = []
    for fx in ["digital-toc", "scan-article", "digital-tables"]:
        gray = render(fx)
        boxes = ocr.detect(gray)
        dark = line_darkness(gray, boxes[:, :4])
        c1 = crop_lines(gray, boxes[:, :4], 32)
        c1d = crop_lines(gray, boxes[:, :4], 32, dark=dark)
        c3 = crop_lines(gray, boxes[:, :4], 32, window=3, dark=dark)
        assert all(sha(a) == sha(b) for a, b in zip(c1, c1d))
        out.append({"fixture": fx, "boxes": [[f(v) for v in b[:4]] for b in boxes],
                    "dark": [bool(d) for d in dark],
                    "pct": [RP._percentiles(gray[max(0, int(b[1])):min(gray.shape[0], int(b[3]) + 1),
                                                 max(0, int(b[0])):min(gray.shape[1], int(b[2]) + 1)])
                            for b in boxes[:5]],
                    "crop1": [[c.shape[1], sha(c)] for c in c1], "crop3": [[c.shape[1], c.shape[0], sha(c)] for c in c3]})
    # synthetic: odd boxes (outside the page, negative, degenerate), random gray
    rng = np.random.default_rng(3)
    g = rng.integers(0, 256, (120, 200), dtype=np.uint8)
    g[40:60, 20:180] = 30  # a dark band
    g[45:55, 30:170:3] = 240
    sboxes = [[20, 40, 180, 60], [-10.5, -3.2, 50.7, 12.9], [190.2, 100.1, 230.0, 130.5], [0, 0, 0, 0],
              [10.6, 20.4, 10.7, 20.5], [-50, -40, -5, -2], [5.5, 110.5, 300.0, 119.99]]
    syn = []
    for b in sboxes:
        b = np.array(b, np.float32)
        d = RP.is_dark_line(g, b)
        syn.append({"box": [f(v) for v in b], "dark": bool(d),
                    "crop1": sha(RP.crop_line(g, b, 32)), "crop3": sha(RP.crop_line(g, b, 32, window=3)),
                    "crop3w": RP.crop_line(g, b, 32, window=3).shape[1]})
    # _percentiles on random sizes
    pct = []
    for _ in range(200):
        n = int(rng.integers(1, 400))
        a = rng.integers(0, 256, n, dtype=np.uint8)
        if rng.random() < 0.3:
            a[:] = a[0]
        pct.append({"a": a.tolist(), "p": RP._percentiles(a), "np": [f(v) for v in np.percentile(a, (2, 50, 98))]})
    write("v11-crops", {"pages": out, "gray": g.tolist(), "synthetic": syn, "percentiles": pct}, gz=True)


# ---------------------------------------------------------------------------
# pipeline geometry: preview, estimate_skew, set order, warp, CC8, pictures
# ---------------------------------------------------------------------------


def geometry_vectors() -> None:
    pages = []
    for fx, idx in [("scan-article", 0), ("scan-skew", 0), ("scan-tilt30", 0), ("scan-rot90", 0),
                    ("scan-vertical-ja", 0), ("blank-and-image", 0), ("scan-arabic", 0), ("huge-page", 0)]:
        gray = render(fx, idx, 200.0 if fx != "huge-page" else 100.0)
        small = P.preview(gray)
        a = P.estimate_skew(small)
        coarse = P._ink_thumb(small, 400)
        rs = {str(x): P._row_sharpness(coarse, x) for x in (-45.0, -13.0, 0.0, 1.0, 29.0)}
        rot = small if abs(a) < P.DESKEW_MIN else P.rotate_page(small, a)
        q = [P.estimate_skew(np.ascontiguousarray(np.rot90(small, kk))) for kk in (1, -1)]
        pages.append({"fixture": fx, "index": idx, "dpi": 200.0 if fx != "huge-page" else 100.0,
                      "shape": list(gray.shape), "preview": [list(small.shape), sha(small)],
                      "angle": a, "angle_rot90": q, "coarse": [list(coarse.shape), sha(coarse)],
                      "row_sharpness": rs, "rotated": sha(rot)})
    # warpAffine uint8 BORDER_CONSTANT on noise and on a thumbnail
    rng = np.random.default_rng(1)
    noise = rng.integers(0, 256, (97, 131), dtype=np.uint8)
    warps = []
    for ang in (-45.0, -30.5, -1.1102230246251565e-16, 0.3, 7.0, 44.9, 90.0):
        size = (noise.shape[1], noise.shape[0])
        r = cv2.warpAffine(noise, cv2.getRotationMatrix2D((size[0] / 2, size[1] / 2), ang, 1.0), size)
        warps.append({"angle": ang, "sha": sha(r), "rows": r.sum(1, dtype=np.int64).tolist()})
    # CPython set iteration order
    grid = np.arange(-P.DESKEW_MAX, P.DESKEW_MAX + 1e-6, 2.0)
    sets = []
    for i in range(len(grid)):
        for j in range(len(grid)):
            vals = [0.0, float(grid[i]), float(grid[j])]
            sets.append([vals, list({0.0, *vals[1:]})])
    # connected components (8) and picture_boxes
    ccs = []
    for (h, w, p) in [(37, 53, 0.3), (64, 64, 0.5), (50, 81, 0.6), (9, 200, 0.45), (120, 7, 0.5), (1, 1, 1.0)]:
        m = (rng.random((h, w)) < p).astype(np.uint8)
        n, labels, stats, _ = cv2.connectedComponentsWithStats(m, connectivity=8)
        ccs.append({"mask": m.ravel().tolist(), "w": w, "h": h, "n": int(n), "labels": sha(labels.astype(np.int32)),
                    "stats": stats.astype(int).tolist()})
    pics = []
    for (h, w, s, hw) in [(64, 48, 0.4651, (2200, 1700)), (40, 30, 0.6, (500, 400))]:
        logit = (rng.normal(-2, 1, (h, w))).astype(np.float32)
        logit[5:30, 4:20] += 4
        logit[40:60, 10:45] += 4 if h > 40 else 0
        logit[2:4, 25:27] += 5
        pics.append({"logit": [f(v) for v in logit.ravel()], "w": w, "h": h, "s": s, "page_hw": list(hw),
                     "boxes": [[f(v) for v in b] for b in P.picture_boxes(logit, s, hw)]})
    write("v11-geometry", {"pages": pages, "warps": warps, "noise": noise.ravel().tolist(),
                           "noise_shape": list(noise.shape), "sets": sets, "cc8": ccs, "pictures": pics}, gz=True)


# ---------------------------------------------------------------------------
# order_post / layout_post / tidy_lines
# ---------------------------------------------------------------------------


def layout_vectors() -> None:
    rng = np.random.default_rng(17)
    xy = []
    for _ in range(300):
        n = int(rng.integers(0, 25))
        if rng.random() < 0.5:  # columns of lines
            cols = int(rng.integers(1, 4))
            bs = []
            for i in range(n):
                c = i % cols
                r = i // cols
                x0 = 50 + c * 300 + rng.normal(0, 3)
                y0 = 40 + r * 25 + rng.normal(0, 2) + (rng.integers(0, 3) * 40 if rng.random() < 0.1 else 0)
                bs.append([x0, y0, x0 + rng.uniform(50, 250), y0 + rng.uniform(10, 20)])
        else:
            bs = [[x, y, x + rng.uniform(5, 300), y + rng.uniform(5, 30)]
                  for x, y in zip(rng.uniform(0, 900, n), rng.uniform(0, 1200, n))]
        b = np.array(bs, np.float32).reshape(-1, 4)
        if rng.random() < 0.2 and n > 2:
            b[1] = b[0]  # a duplicate
        xy.append({"boxes": [[f(v) for v in r] for r in b], "blocks": OP.xycut_blocks(b),
                   "min_gap": 1.0})
    feats = []
    texts_pool = ["中文句子。", "日本語の文章です", "한국어 문장입니다.", "Latin text.", "１２３", "ﾊﾝｶｸ", "混合 mixed：",
                  "• item", "12. Title", "end-", "?", "", "  ", "Ａｂｃ！", "表格", "x；"]
    for _ in range(40):
        n = int(rng.integers(1, 12))
        b = np.array([[x, y, x + rng.uniform(5, 300), y + rng.uniform(5, 30)]
                      for x, y in zip(rng.uniform(0, 900, n), rng.uniform(0, 1200, n))], np.float32)
        texts = [str(rng.choice(texts_pool)) * int(rng.integers(1, 4)) for _ in range(n)]
        ft = OP.line_features(b, (1000, 1400), texts)
        feats.append({"boxes": [[f(v) for v in r] for r in b], "texts": texts, "sha": sha(ft),
                      "feats": [f(v) for v in ft.ravel()]})
    # tidy_lines
    tidy = []
    marks = ["•", "1.", "(a)", "(iv)", "B)", "12)", "-", "—", "...", "_", ".", "·", "=====", "*", "a.", "(12)", "١.", "(x)"]
    words = ["Item one", "second item", "Total", "مرحبا", "x", "Name:", "...", "—"]
    for case in range(250):
        n = int(rng.integers(1, 9))
        boxes, rec = [], []
        rtl = bool(rng.random() < 0.3)
        kind = rng.random()
        for i in range(n):
            y = 30 * int(rng.integers(0, 4)) + float(rng.normal(0, 2))
            x = float(rng.uniform(0, 400))
            hgt = float(rng.uniform(10, 20))
            text = str(rng.choice(marks)) if rng.random() < 0.5 else str(rng.choice(words))
            wd = float(rng.uniform(5, 200)) if len(text) > 2 else float(rng.uniform(4, 60))
            boxes.append([x, y, x + wd, y + hgt])
            if kind < 0.4:  # recognizer ids
                toks = [(int(rng.integers(1, 90)), x + 2 + 3 * k) for k in range(len(text))]
            elif kind < 0.8:  # text layer chars
                toks = [(c, x + 2 + 3 * k, int(rng.integers(0, 500))) for k, c in enumerate(text)]
            else:  # group chars
                toks = [(c, x + 2 + 3 * k) for k, c in enumerate(text)]
            rec.append((text, float(rng.uniform(0.5, 1.0)), toks))
        b = np.array(boxes, np.float32).reshape(-1, 4)
        inp = {"boxes": [[f(v) for v in r] for r in b], "rec": [[t, c, [list(tk) for tk in k]] for t, c, k in rec]}
        space = None if rng.random() < 0.2 else 1
        ob, orec = P.tidy_lines(b.copy(), list(rec), rtl, space)
        tidy.append({"input": inp, "rtl": rtl, "space": space, "boxes": [[f(v) for v in r] for r in ob],
                     "rec": [[t, c, [[x if not isinstance(x, (np.floating,)) else float(x) for x in tk] for tk in k]]
                             for t, c, k in orec]})
    # page_markdown with pictures
    md = []
    C = len(OP.BLOCK_CLASSES)
    for _ in range(80):
        n = int(rng.integers(1, 10))
        b = np.array(sorted([[x, y, x + rng.uniform(50, 300), y + rng.uniform(10, 20)]
                             for x, y in zip(rng.uniform(0, 600, n), rng.uniform(0, 1200, n))], key=lambda r: r[1]),
                     np.float32)
        texts = [f"line {i}" for i in range(n)]
        order = list(range(n))
        cls = rng.normal(0, 1, (n, C)).astype(np.float32)
        cls[:, OP.BLOCK_CLASSES.index("Text")] += 1.5
        same = rng.normal(0, 2, (n, n)).astype(np.float32)
        npic = int(rng.integers(0, 4))
        pics = np.array([[x, y, x + rng.uniform(20, 400), y + rng.uniform(20, 300)]
                         for x, y in zip(rng.uniform(0, 600, npic), rng.uniform(0, 1300, npic))], np.float32).reshape(-1, 4)
        fur = bool(rng.random() < 0.3)
        out = LP.page_markdown(b, texts, order, cls, same, keep_furniture=fur, pictures=pics if npic else None)
        md.append({"boxes": [[f(v) for v in r] for r in b], "texts": texts, "order": order,
                   "cls": [f(v) for v in cls.ravel()], "same": [f(v) for v in same.ravel()],
                   "pictures": [[f(v) for v in r] for r in pics], "furniture": fur, "markdown": out})
    write("v11-layout", {"xycut": xy, "features": feats, "tidy": tidy, "markdown": md}, gz=True)


def libm_vectors() -> None:
    """Python's math.exp / math.log (glibc 2.39 on x86-64 with FMA)."""
    import math

    rng = random.Random(23)
    ex = [-rng.random() * 40 for _ in range(4000)] + [(rng.random() - 0.5) * 1000 for _ in range(1000)]
    ex += [0.0, -0.0, 1e-300, -1e-17, 5.551115123125783e-17, -5.551115123125783e-17, 1.0, -1.0, 511.9, -511.9]
    lg = [1 + rng.random() for _ in range(3000)] + [0.93 + rng.random() * 0.14 for _ in range(1500)]
    lg += [math.exp((rng.random() - 0.5) * 1400) for _ in range(500)]
    lg += [1.0, 0.9375, 1.064697265625, 1678.0, 11750.0, 2936.0, 0.999, 3e-3, 1e-3, 2.0]
    write("v11-libm", {"exp": [[x, math.exp(x)] for x in ex], "log": [[x, math.log(x)] for x in lg],
                       "log1p": [[float(n), math.log1p(n) / 5.0] for n in range(0, 600)]}, gz=True)


def vocab_vectors() -> None:
    """Vocab.decode of the group vocabularies (jamo composed with NFC)."""
    from indra_ocr.vocab import Vocab

    meta = json.loads((MODELS / "files/meta.json").read_text())
    rng = np.random.default_rng(29)
    out = {}
    for g in ("cjk", "rtl", "world"):
        v = Vocab.from_json(meta[f"vocab_{g}"])
        jamo = [i + 1 for i, c in enumerate(v.chars) if 0x1100 <= ord(c[0]) <= 0x11FF or 0x3130 <= ord(c[0]) <= 0x318F]
        cases = []
        for _ in range(400):
            n = int(rng.integers(0, 20))
            pool = jamo if (jamo and rng.random() < 0.7) else list(range(0, len(v.chars) + 2))
            ids = [int(pool[int(rng.integers(0, len(pool)))]) for _ in range(n)]
            cases.append([ids, v.decode(ids)])
        out[g] = {"jamo": v.jamo, "n": len(v.chars), "cases": cases}
    write("v11-vocab", out, gz=True)


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    which = sys.argv[1:] or ["rtl", "lm", "beam", "crop", "geometry", "layout", "libm", "vocab"]
    for w in which:
        globals()[f"{w}_vectors"]()


if __name__ == "__main__":
    main()
