"""Record golden data from the pinned Python indra-ocr for every fixture PDF.

For each fixture and configuration, this runs the real `indra_ocr` Converter and
records what every pipeline stage receives and returns, by wrapping the
package's own functions and ONNX sessions (the computation is untouched). The
TypeScript port (packages/indra-ts) is tested stage by stage against these
records (docs/indra-pwa/04-python-to-ts-port-map.md §4).

    .venv/bin/python -I make_golden.py                 # regenerate golden/
    .venv/bin/python -I make_golden.py --check         # regenerate to a temp dir, diff against golden/ (same machine)
    .venv/bin/python -I make_golden.py --out /tmp/g    # regenerate elsewhere, then: compare.py /tmp/g
    .venv/bin/python -I make_golden.py --only scan-article --save-renders

Layout:
    golden/manifest.json                               versions, model + fixture hashes, file hashes
    golden/<fixture>/<config>/document.json            options, page count or InputError
    golden/<fixture>/<config>/page-<i>.json            {"final": CLI-JSON page, "steps": [...]}
    golden/<fixture>/<config>/arrays/p<i>-<seq>-<name>.npy.gz

Arrays are referenced from steps as {"dtype", "shape", "sha256", "file"?}; the
sha256 is over the C-contiguous little-endian bytes. Small arrays (and every array
of the FULL fixture/config pairs) are stored; larger ones only by hash.
"""

from __future__ import annotations

import argparse
import gzip
import hashlib
import io
import json
import shutil
import sys
import tempfile
from dataclasses import asdict
from importlib.metadata import version
from pathlib import Path

import cv2
import numpy as np
import onnxruntime
import pypdfium2
import indra_ocr
import indra_ocr.document as idoc
import indra_ocr.line_mask as imask
import indra_ocr.math as imath
import indra_ocr.pipeline as ipipe

sys.path.insert(0, str(Path(__file__).resolve().parent))
from fetch_models import MANIFEST, model_dirs  # noqa: E402

HERE = Path(__file__).resolve().parent
FIXTURES = HERE.parent / "fixtures"
GOLDEN = HERE / "golden"

# name -> (model set, options, level). "full" records every stage, "final" only the
# CLI-equivalent page output.
CONFIGS: dict[str, dict] = {
    "auto": {"models": "core", "mode": "auto", "level": "full"},
    "ocr": {"models": "core", "mode": "ocr", "level": "full"},
    "text": {"models": "core", "mode": "text", "level": "final"},
    "auto-furniture": {"models": "core", "mode": "auto", "furniture": True, "level": "final"},
    "auto-cjk": {"models": "cjk", "mode": "auto", "level": "full"},
    "ocr-cjk": {"models": "cjk", "mode": "ocr", "level": "full"},
    "auto-math": {"models": "math", "mode": "auto", "math": True, "level": "full"},
    "ocr-math": {"models": "math", "mode": "ocr", "math": True, "level": "full"},
    "auto-nopass": {"models": "core", "mode": "auto", "level": "final", "no_password": True},
}
# Pairs whose every array is stored (det maps, crops, recognizer batches), for
# debugging the port at the tensor level. Everything else stores arrays up to SMALL.
FULL = {
    ("digital-article", "auto"),
    ("scan-article", "ocr"),
    ("digital-tables", "auto"),
    ("scan-chinese", "auto-cjk"),
    ("scan-tiny-text", "ocr"),
}
SMALL = 50_000  # elements
# The detector's output map is ~2 MB per page: stored only for these pairs (the port can
# recompute it elsewhere, since onnxruntime-web matches native within 1e-4).
DET_OUT = {("digital-article", "auto"), ("scan-article", "ocr")}


def sha256_bytes(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def arr_bytes(a: np.ndarray) -> bytes:
    a = np.ascontiguousarray(a)
    if a.dtype.byteorder == ">":
        a = a.astype(a.dtype.newbyteorder("<"))
    return a.tobytes()


def f32(v) -> float:
    """A float32 value as the exact Python float (json writes it losslessly)."""
    return float(np.float32(v))


def box_list(b) -> list:
    return [float(v) for v in np.asarray(b, np.float32).ravel()]


class Recorder:
    def __init__(self, out: Path, full_arrays: bool, save_renders: bool, det_out: bool = False):
        self.out, self.full, self.save_renders, self.det_out = out, full_arrays, save_renders, det_out
        self.page: int | None = None
        self.steps: list = []
        self.seq = 0
        self.counts: dict[str, int] = {}
        self.stored: dict[str, str] = {}  # sha256 -> file, so an array stored once is referenced again

    def begin(self, index: int) -> None:
        self.page, self.steps, self.seq, self.counts, self.stored = index, [], 0, {}, {}

    def step(self, name: str, **data) -> None:
        if self.page is not None:
            self.steps.append({"step": name, **data})

    def array(self, name: str, a, store: bool | None = None) -> dict:
        a = np.asarray(a)
        ref = {"dtype": str(a.dtype), "shape": list(a.shape), "sha256": sha256_bytes(arr_bytes(a))}
        if store is None:
            store = (self.full or a.size <= SMALL) and (self.det_out or not name.startswith("det-out"))
        if store and self.page is not None and ref["sha256"] in self.stored:
            ref["file"] = self.stored[ref["sha256"]]
        elif store and self.page is not None:
            self.seq += 1
            fn = f"p{self.page}-{self.seq:03d}-{name}.npy.gz"
            buf = io.BytesIO()
            np.save(buf, np.ascontiguousarray(a), allow_pickle=False)
            (self.out / "arrays").mkdir(parents=True, exist_ok=True)
            (self.out / "arrays" / fn).write_bytes(gzip.compress(buf.getvalue(), compresslevel=9, mtime=0))
            ref["file"] = f"arrays/{fn}"
            self.stored[ref["sha256"]] = ref["file"]
        return ref


REC: Recorder | None = None


def rec() -> Recorder | None:
    return REC


# ---------------------------------------------------------------------------
# Instrumentation: wrap the package's functions (behaviour unchanged)
# ---------------------------------------------------------------------------


def wrap_session(name: str, sess, quiet: bool = False):
    run = sess.run

    def wrapped(names, feed, *a, **k):
        out = run(names, feed, *a, **k)
        r = rec()
        if r is not None:
            r.counts[name] = r.counts.get(name, 0) + 1
            if not quiet:
                outs = sess.get_outputs()
                r.step(
                    f"run:{name}",
                    inputs={kk: r.array(f"{name}-in-{kk}", v) for kk, v in feed.items()},
                    outputs={o.name: r.array(f"{name}-out-{o.name}", v) for o, v in zip(outs, out)},
                )
        return out

    sess.run = wrapped


def instrument_sessions(ocr) -> None:
    for name in ("det", "rec", "order", "orient", "script", "rec_cjk", "mask"):
        s = getattr(ocr, name, None)
        if s is not None:
            wrap_session(name, s)
    m = getattr(ocr, "math", None)
    if m is not None:
        wrap_session("mathcls", m.cls)
        wrap_session("math_enc", m.enc)
        wrap_session("math_dec_init", m.init)
        wrap_session("math_dec_step", m.step, quiet=True)  # up to 320 steps per batch: counted only


_INSTALLED = False


def install_hooks() -> None:
    global _INSTALLED
    if _INSTALLED:
        return
    _INSTALLED = True

    orig_render = idoc._render

    def _render(page, scale):
        g = orig_render(page, scale)
        r = rec()
        if r is not None:
            r.step("render", scale=float(scale), shape=list(g.shape), sha256=sha256_bytes(arr_bytes(g)),
                   **({"gray": r.array("render", g, store=True)} if r.save_renders else {}))
        return g

    idoc._render = _render

    orig_rtl = idoc.read_text_layer

    def read_text_layer(page, gray, scale):
        tl = orig_rtl(page, gray, scale)
        r = rec()
        if r is not None:
            r.step(
                "textlayer",
                trusted=tl.trusted,
                reason=tl.reason,
                size=[float(v) for v in tl.size],
                stats=tl.stats,
                runs=[
                    {"bbox": [float(v) for v in ln.bbox], "text": ln.text,
                     "chars": [[c, *[float(v) for v in b]] for c, b in ln.chars]}
                    for ln in tl.lines
                ],
            )
        return tl

    idoc.read_text_layer = read_text_layer

    orig_assign = idoc.assign_runs

    def assign_runs(runs, boxes, k):
        toks, lost = orig_assign(runs, boxes, k)
        r = rec()
        if r is not None:
            r.step("assign_runs", k=float(k), lost=lost,
                   tokens=[[[t[0], float(t[1]), t[2]] for t in line] for line in toks])
        return toks, lost

    idoc.assign_runs = assign_runs

    orig_skew = ipipe.estimate_skew

    def estimate_skew(gray, side=800):
        a = orig_skew(gray, side)
        r = rec()
        if r is not None:
            r.step("estimate_skew", angle=float(a))
        return a

    ipipe.estimate_skew = estimate_skew

    orig_crop = imask.crop_lines

    def crop_lines(gray, boxes, height, sess=None):
        crops = orig_crop(gray, boxes, height, sess)
        r = rec()
        if r is not None:
            r.step("crop_lines", height=int(height), boxes=[box_list(b[:4]) for b in boxes],
                   # The pixels themselves are in the recognizer's input batches (run:rec).
                   crops=[{"width": int(c.shape[1]), "sha256": sha256_bytes(arr_bytes(c))} for c in crops])
        return crops

    imask.crop_lines = crop_lines
    ipipe.crop_lines = crop_lines
    imath.crop_lines = crop_lines

    O = ipipe.OrtOCR

    def wrap_method(name, record):
        orig = getattr(O, name)

        def m(self, *a, **k):
            out = orig(self, *a, **k)
            r = rec()
            if r is not None:
                record(r, out, *a, **k)
            return out

        setattr(O, name, m)

    wrap_method("orientation", lambda r, out, gray: r.step("orientation", k=int(out), shape=list(gray.shape)))
    wrap_method(
        "upright",
        lambda r, out, gray, turn=True: r.step(
            "upright", turn=bool(turn), k=int(out[1]), skew=float(out[2]), shape=list(out[0].shape),
            sha256=sha256_bytes(arr_bytes(out[0]))),
    )
    wrap_method(
        "_detect_at",
        lambda r, out, gray, long_side: r.step("detect_at", long_side=int(long_side), scale=float(out[1]),
                                               boxes=[box_list(b) for b in out[0]]),
    )
    wrap_method("detect", lambda r, out, gray: r.step("detect", shape=list(gray.shape), boxes=[box_list(b) for b in out]))
    wrap_method("hanzi_lines", lambda r, out, crops, batch=64: r.step("hanzi_lines", flags=[bool(x) for x in out]))
    wrap_method(
        "recognize",
        lambda r, out, gray, boxes, batch=64: r.step(
            "recognize",
            boxes=[box_list(b[:4]) for b in boxes],
            lines=[{"text": t, "conf": float(c), "tokens": [[tk[0], float(tk[1])] for tk in toks]} for t, c, toks in out],
        ),
    )
    wrap_method(
        "gutter_cuts",
        lambda r, out, boxes, rec_: r.step("gutter_cuts", cuts=[[float(x) for x in c] for c in out]),
    )

    def rec_order(r, out, boxes, texts, wh):
        order, layout, logits = out
        d = {"boxes": [box_list(b[:4]) for b in boxes], "texts": list(texts), "wh": [int(v) for v in wh],
             "order": [int(i) for i in order]}
        if logits is not None:
            d["a"] = r.array("order-a", logits)
        if layout is not None:
            d["cls"] = r.array("order-cls", layout[0])
            d["same"] = r.array("order-same", layout[1])
            if layout[2] is not None:
                d["tab"] = r.array("order-tab", layout[2])
        r.step("reading_order", **d)

    wrap_method("reading_order", rec_order)

    M = imath.MathReader
    of, orr = M.flags, M.read

    def flags(self, crops, batch=64):
        out = of(self, crops, batch)
        r = rec()
        if r is not None:
            r.step("math_flags", flags=[bool(x) for x in out])
        return out

    def read(self, gray, boxes, batch=64):
        out = orr(self, gray, boxes, batch)
        r = rec()
        if r is not None:
            r.step("math_read", boxes=[box_list(b[:4]) for b in boxes],
                   lines=[{"text": t, "conf": float(c)} for t, c in out])
        return out

    M.flags, M.read = flags, read

    # Page boundaries.
    C = idoc.Converter
    orig_pdf_page = C.pdf_page

    def pdf_page(self, pdf_path, doc, index):
        r = rec()
        if r is not None:
            r.begin(index)
        return orig_pdf_page(self, pdf_path, doc, index)

    C.pdf_page = pdf_page


def final_page(i: int, page) -> dict:
    """The page as `indra-ocr --format json` writes it, minus file and timing values."""
    return {
        "page": i,
        "source": page.source,
        "rotation": page.rotation,
        "skew": page.skew,
        "note": page.note,
        "lines": [asdict(ln) for ln in page.lines],
        "markdown": page.markdown,
        "blocks": page.blocks,
        "text": page.text,
        "timing_keys": sorted(page.timings),  # which stages ran (values are not deterministic)
    }


def run_one(fx: dict, cfg_name: str, out: Path, dirs: dict, save_renders: bool) -> None:
    global REC
    cfg = CONFIGS[cfg_name]
    out.mkdir(parents=True, exist_ok=True)
    conv = indra_ocr.load(
        path=dirs[cfg["models"]], threads=1, mode=cfg["mode"], furniture=cfg.get("furniture", False),
        math=cfg.get("math", False),
    )
    instrument_sessions(conv.ocr)
    password = None if cfg.get("no_password") else fx.get("password")
    doc = {"fixture": fx["name"], "config": cfg_name, "options": {k: v for k, v in cfg.items() if k != "level"},
           "password": password, "pdf_sha256": fx["sha256"]}
    full = cfg["level"] == "full"
    key = (fx["name"], cfg_name)
    REC = Recorder(out, key in FULL, save_renders, key in DET_OUT) if full else None
    pages = 0
    try:
        for i, page in conv.convert(FIXTURES / fx["file"], password=password):
            rec_ = {"final": final_page(i, page)}
            if REC is not None:
                rec_["steps"] = REC.steps
                rec_["session_runs"] = REC.counts
            (out / f"page-{i}.json").write_text(json.dumps(rec_, ensure_ascii=False, separators=(",", ":")) + "\n")
            pages += 1
            if REC is not None:
                REC.page = None
    except indra_ocr.InputError as e:
        doc["error"] = {"type": "InputError", "message": str(e).replace(str(FIXTURES) + "/", "")}
    finally:
        REC = None
    doc["pages"] = pages
    (out / "document.json").write_text(json.dumps(doc, indent=1, ensure_ascii=False) + "\n")


def tree_hashes(root: Path) -> dict[str, str]:
    return {str(p.relative_to(root)): sha256_bytes(p.read_bytes())
            for p in sorted(root.rglob("*")) if p.is_file() and p.name != "manifest.json"}


def generate(dest: Path, only: list[str] | None, save_renders: bool) -> None:
    install_hooks()
    dirs = model_dirs()
    meta = json.loads((FIXTURES / "fixtures.json").read_text())
    if dest.exists() and not only:
        shutil.rmtree(dest)
    dest.mkdir(parents=True, exist_ok=True)
    for fx in meta["fixtures"]:
        if only and fx["name"] not in only:
            continue
        for cfg in fx["configs"]:
            out = dest / fx["name"] / cfg
            if out.exists():
                shutil.rmtree(out)
            print(f"{fx['name']:24s} {cfg}", flush=True)
            run_one(fx, cfg, out, dirs, save_renders)
    # Raw PDFium facts for the TS wrapper, including every render scale the steps used.
    from pdfium_dump import dump as dump_pdfium

    for fx in meta["fixtures"]:
        if only and fx["name"] not in only:
            continue
        scales: dict[int, set] = {}
        for page_file in (dest / fx["name"]).glob("*/page-*.json"):
            i = int(page_file.stem.split("-")[1])
            for st in json.loads(page_file.read_text()).get("steps", []):
                if st["step"] == "render":
                    scales.setdefault(i, set()).add(st["scale"])
        dump_pdfium(fx, FIXTURES, dest / "_pdfium" / fx["name"], Recorder, scales)
    if not only:
        from imgops_vectors import generate as imgops_vectors

        imgops_vectors(FIXTURES, dest, dest / "_imgops", Recorder)
    packs = json.loads(MANIFEST.read_text())
    manifest = {
        "generator": "tools/reference/make_golden.py",
        "versions": {
            "indra_ocr": indra_ocr.__version__,
            "onnxruntime": onnxruntime.__version__,
            "numpy": np.__version__,
            "opencv": cv2.__version__,
            "pypdfium2": version("pypdfium2"),
            "pdfium": str(pypdfium2.PDFIUM_INFO),
        },
        "threads": 1,
        "models": {f["name"]: f["sha256"] for p in packs["packs"] for f in p["files"]},
        "fixtures": {fx["name"]: fx["sha256"] for fx in meta["fixtures"]},
        "configs": CONFIGS,
        "files": tree_hashes(dest),
    }
    (dest / "manifest.json").write_text(json.dumps(manifest, indent=1) + "\n")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true", help="regenerate into a temp dir and compare with golden/")
    ap.add_argument("--only", nargs="*", help="fixture names")
    ap.add_argument("--save-renders", action="store_true", help="also store page renders (large; debugging)")
    ap.add_argument("--out", type=Path, help="write here instead of golden/ (e.g. to score a run with compare.py)")
    a = ap.parse_args()
    if a.check:
        with tempfile.TemporaryDirectory() as t:
            tmp = Path(t) / "golden"
            generate(tmp, None, False)
            want = json.loads((GOLDEN / "manifest.json").read_text())["files"]
            got = json.loads((tmp / "manifest.json").read_text())["files"]
            diff = sorted(k for k in set(want) | set(got) if want.get(k) != got.get(k))
            if diff:
                print(f"{len(diff)} golden files differ, e.g.:", *diff[:20], sep="\n  ")
                sys.exit(1)
            print(f"golden data reproduced exactly ({len(got)} files)")
        return
    generate(a.out or GOLDEN, a.only, a.save_renders)


if __name__ == "__main__":
    main()
