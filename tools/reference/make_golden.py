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
import inspect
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
import indra_ocr.lm as ilm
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
    # core: the app's default install (script.onnx is there but unused: no group recognizer)
    "auto": {"models": "core", "mode": "auto", "level": "full"},
    "ocr": {"models": "core", "mode": "ocr", "level": "full"},
    "text": {"models": "core", "mode": "text", "level": "final"},
    "auto-furniture": {"models": "core", "mode": "auto", "furniture": True, "level": "final"},
    "auto-nopass": {"models": "core", "mode": "auto", "level": "final", "no_password": True},
    # scripts: core + cjk + rtl + world (Python's default download): script routing, group LMs
    "auto-scripts": {"models": "scripts", "mode": "auto", "level": "full"},
    "ocr-scripts": {"models": "scripts", "mode": "ocr", "level": "full"},
    # math: scripts + the math pack (Python's --math download)
    "auto-math": {"models": "math", "mode": "auto", "math": True, "level": "full"},
    "ocr-math": {"models": "math", "mode": "ocr", "math": True, "level": "full"},
}
# Pairs whose every array is stored (det maps, crops, recognizer batches), for
# debugging the port at the tensor level. Everything else stores arrays up to SMALL.
FULL = {
    ("digital-article", "auto"),
    ("scan-article", "ocr"),
    ("digital-tables", "auto"),
    ("scan-tiny-text", "ocr"),
    ("scan-chinese", "auto-scripts"),
    ("scan-arabic", "ocr-scripts"),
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
        self.last_detect = None
        self.steps: list = []
        self.seq = 0
        self.counts: dict[str, int] = {}
        self.stored: dict[str, str] = {}  # sha256 -> file, so an array stored once is referenced again

    def begin(self, index: int) -> None:
        self.page, self.steps, self.seq, self.counts, self.stored = index, [], 0, {}, {}
        self.last_detect = None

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
                # recognize() asks for a subset of the outputs (the LM's only with an LM)
                onames = list(names) if names else [o.name for o in sess.get_outputs()]
                r.step(
                    f"run:{name}",
                    inputs={kk: r.array(f"{name}-in-{kk}", v) for kk, v in feed.items()},
                    outputs={o: r.array(f"{name}-out-{o}", v) for o, v in zip(onames, out)},
                )
        return out

    sess.run = wrapped


LM_NAMES: dict[int, str] = {}  # id(NgramLM) -> base | cjk | world (the run's converter)


def instrument_sessions(ocr) -> None:
    for name in ("det", "rec", "order", "orient", "script", "mask"):
        s = getattr(ocr, name, None)
        if s is not None:
            wrap_session(name, s)
    sess_names = {id(ocr.rec): "base"}
    for g, (s, _) in ocr.groups.items():
        wrap_session(f"rec_{g}", s)
        sess_names[id(s)] = g
    LM_NAMES.clear()
    for sid, (lm, *_rest) in ocr.lms.items():
        LM_NAMES[id(lm)] = sess_names[sid]
    m = getattr(ocr, "math", None)
    if m is not None:
        wrap_session("mathcls", m.cls)
        wrap_session("math_enc", m.enc)
        wrap_session("math_dec_init", m.init)
        wrap_session("math_dec_step", m.step, quiet=True)  # up to 320 steps per batch: counted only


def tok(t) -> list:
    """A token as JSON: (vocab id | char, page x[, content index])."""
    head = t[0] if isinstance(t[0], str) else int(t[0])
    return [head, float(t[1]), *[None if v is None else int(v) for v in t[2:]]]


def run_json(ln) -> dict:
    return {"bbox": [float(v) for v in ln.bbox], "text": ln.text, "quarter": int(ln.quarter), "seq": ln.seq,
            "chars": [[c, *[float(v) for v in b]] for c, b in ln.chars]}


def img_ref(a) -> dict:
    return {"shape": list(a.shape), "sha256": sha256_bytes(arr_bytes(a))}


def hook(owners, name: str, record, pre=None) -> None:
    """Replace ``name`` on each owner (a module or class; the first one holds the
    original) by a wrapper that calls it unchanged, then records the step.
    record(r, out, args, ctx): args are the call's bound arguments (defaults
    applied); ctx is pre(args), taken before the call (for functions that change
    their inputs in place)."""
    owners = owners if isinstance(owners, (list, tuple)) else [owners]
    orig = getattr(owners[0], name)
    sig = inspect.signature(orig)

    def wrapped(*a, **k):
        r = rec()
        if r is None or r.page is None:
            return orig(*a, **k)
        ba = sig.bind(*a, **k)
        ba.apply_defaults()
        ctx = pre(ba.arguments) if pre else None
        out = orig(*a, **k)
        record(r, out, ba.arguments, ctx)
        return out

    for o in owners:
        setattr(o, name, wrapped)


_INSTALLED = False


def install_hooks() -> None:
    global _INSTALLED
    if _INSTALLED:
        return
    _INSTALLED = True
    O = ipipe.OrtOCR

    # ---- document.py: renders, the text layer and its decisions ----
    hook(idoc, "_render", lambda r, g, a, _: r.step(
        "render", scale=float(a["scale"]), rotation=int(a["page"].get_rotation()), shape=list(g.shape),
        sha256=sha256_bytes(arr_bytes(g)), **({"gray": r.array("render", g, store=True)} if r.save_renders else {})))

    def rec_textlayer(r, tl, a, _):
        r.step("textlayer", turn=int(a["turn"]), frame=a["frame"], gray=img_ref(a["gray"]), trusted=tl.trusted,
               reason=tl.reason, size=[float(v) for v in tl.size],
               stats=json.loads(json.dumps(tl.stats)),  # a copy: document.py adds keys later
               runs=[run_json(ln) for ln in tl.lines], rotated=[run_json(ln) for ln in tl.rotated])

    hook(idoc, "read_text_layer", rec_textlayer)
    hook(idoc, "page_turn", lambda r, k, a, _: r.step(
        "page_turn", k=int(k), quarters=list(a["stats"].get("quarters", [])), chars=a["stats"].get("chars", 0)))
    hook(idoc, "vertical_layout", lambda r, v, a, _: r.step(
        "vertical_layout", vertical=bool(v), steps=list(a["stats"].get("steps", []))))
    hook(idoc, "readable", lambda r, v, a, _: r.step(
        "readable", readable=bool(v), letters=sum(c.isalpha() for ln in a["runs"] for c in ln.text)))
    hook(idoc, "assign_runs", lambda r, out, a, _: r.step(
        "assign_runs", k=float(a["k"]), lost=out[1], tokens=[[tok(t) for t in line] for line in out[0]]))
    hook(idoc, "layer_agrees", lambda r, v, a, _: r.step("layer_agrees", agree=[bool(x) for x in a["agree"]],
                                                         verdict=bool(v)))

    # ---- pipeline.py: page geometry ----
    hook(ipipe, "preview", lambda r, g, a, _: r.step(
        "preview", side=int(a["side"]), input_shape=list(a["gray"].shape), **img_ref(g)))
    hook(ipipe, "estimate_skew", lambda r, ang, a, _: r.step(
        "estimate_skew", side=int(a["side"]), input=img_ref(a["gray"]), angle=float(ang)))
    hook(O, "orientation_probs", lambda r, p, a, _: r.step(
        "orientation_probs", input=img_ref(a["gray"]), p=None if p is None else [f32(v) for v in p]))
    hook(O, "orientation", lambda r, k, a, _: r.step("orientation", k=int(k), shape=list(a["gray"].shape)))
    hook(O, "upright", lambda r, out, a, _: r.step(  # not called by 1.1.2's own paths; kept for completeness
        "upright", turn=bool(a["turn"]), k=int(out[1]), skew=float(out[2]), **img_ref(out[0])))
    hook(O, "_turn", lambda r, out, a, _: r.step(
        "turn", k=int(a["k"]), angle_in=float(a["a"]), preview=a["small"] is not None, input_shape=list(a["gray"].shape),
        skew=float(out[2]), **img_ref(out[0])))

    # ---- detection ----
    def rec_detect(r, out, a, _):
        r.last_detect = np.array(out, copy=True)
        r.step("detect", shape=list(a["gray"].shape), boxes=[box_list(b) for b in out])

    hook(O, "_detect_at", lambda r, out, a, _: r.step(
        "detect_at", long_side=int(a["long_side"]), scale=float(out[1]), boxes=[box_list(b) for b in out[0]]))
    hook(O, "detect", rec_detect)
    hook(O, "detect_all", lambda r, out, a, _: r.step("detect_all", pictures=[box_list(b) for b in out[1]]))
    hook(ipipe, "picture_boxes", lambda r, out, a, _: r.step(
        "picture_boxes", scale=float(a["s"]), page_hw=[int(v) for v in a["page_hw"]], boxes=[box_list(b) for b in out]))

    # ---- line crops and routing ----
    hook([imask, ipipe], "line_darkness", lambda r, d, a, _: r.step(
        "line_darkness", boxes=[box_list(b[:4]) for b in a["boxes"]], dark=[bool(x) for x in d]))
    hook([imask, ipipe, imath], "crop_lines", lambda r, crops, a, _: r.step(
        "crop_lines", height=int(a["height"]), window=int(a["window"]), masked=a["sess"] is not None,
        dark=None if a["dark"] is None else [bool(x) for x in a["dark"]],
        boxes=[box_list(b[:4]) for b in a["boxes"]],
        # The pixels themselves are in the recognizer's input batches (run:rec).
        crops=[{"width": int(c.shape[1]), "height": int(c.shape[0]), "sha256": sha256_bytes(arr_bytes(c))}
               for c in crops]))
    hook(O, "line_groups", lambda r, out, a, _: r.step(
        "line_groups", groups=list(out[0]), sure=[bool(x) for x in out[1]]))

    def rec_box_groups(r, out, a, _):
        boxes = np.asarray(a["boxes"])
        det = getattr(r, "last_detect", None)
        pick = []
        for b in boxes:  # rows of the page's detected boxes (document._text_page: boxes[pick])
            hit = np.flatnonzero((det == b).all(1)) if det is not None and len(det) else []
            pick.append(int(hit[0]) if len(hit) else None)
        r.step("box_groups", pick=pick, boxes=[box_list(b[:4]) for b in boxes], groups=list(out[0]),
               sure=[bool(x) for x in out[1]])

    hook(O, "box_groups", rec_box_groups)

    # ---- recognition ----
    hook(O, "recognize", lambda r, out, a, _: r.step(
        "recognize", vertical=bool(a["vertical"]), boxes=[box_list(b[:4]) for b in a["boxes"]],
        lines=[{"text": t, "conf": float(c), "tokens": [tok(t_) for t_ in toks]} for t, c, toks in out]))
    hook(ilm, "beam_search", lambda r, out, a, _: r.step(
        "beam_search", lm=LM_NAMES.get(id(a["lm"]), "?"), alpha=float(a["alpha"]), beta=float(a["beta"]),
        beam=int(a["beam"]), blank_skip=float(a["blank_skip"]), cand_floor=float(a["cand_floor"]),
        blank=r.array("lm-blank", a["blank"], store=True), topv=r.array("lm-topv", a["topv"], store=True),
        topi=r.array("lm-topi", a["topi"], store=True),
        ids=[int(i) for i in out[0]], steps=[int(t) for t in out[1]]))

    # ---- assembly: lines, order, layout ----
    hook(O, "gutter_cuts", lambda r, out, a, _: r.step("gutter_cuts", cuts=[[float(x) for x in c] for c in out]))

    def lines_json(boxes, rec_) -> dict:
        return {"boxes": [box_list(b[:4]) for b in boxes], "texts": [x[0] for x in rec_],
                "conf": [float(x[1]) for x in rec_], "tokens": [[tok(t) for t in x[2]] for x in rec_]}

    hook(ipipe, "tidy_lines",
         lambda r, out, a, before: r.step("tidy_lines", rtl=bool(a["rtl"]),
                                          space=None if a["space"] is None else int(a["space"]),
                                          input=before, output=lines_json(*out)),
         pre=lambda a: lines_json(np.array(a["boxes"], copy=True), a["rec"]))  # tidy_lines changes boxes in place
    hook(ipipe, "xycut_blocks", lambda r, out, a, _: r.step(
        "xycut_blocks", boxes=[box_list(b[:4]) for b in a["boxes"]], min_gap=float(a["min_gap"]),
        blocks=[[int(i) for i in b] for b in out]))

    def rec_order(r, out, a, _):
        order, layout, logits = out
        d = {"boxes": [box_list(b[:4]) for b in a["boxes"]], "texts": list(a["texts"]),
             "wh": [int(v) for v in a["wh"]], "order": [int(i) for i in order]}
        if logits is not None:
            d["a"] = r.array("order-a", logits)
        if layout is not None:
            d["cls"] = r.array("order-cls", layout[0])
            d["same"] = r.array("order-same", layout[1])
            if layout[2] is not None:
                d["tab"] = r.array("order-tab", layout[2])
        r.step("reading_order", **d)

    hook(O, "reading_order", rec_order)
    hook(O, "assemble", lambda r, page, a, _: r.step(
        "assemble", wh=[int(v) for v in a["wh"]], vertical=bool(a["vertical"]),
        page_rtl=bool(a["self"]._page_rtl), lines_in=len(a["boxes"]), lines_out=len(page.lines),
        pictures=None if a["pictures"] is None else [box_list(b) for b in a["pictures"]], note=page.note))

    # ---- math ----
    M = imath.MathReader
    hook(M, "flags", lambda r, out, a, _: r.step("math_flags", flags=[bool(x) for x in out]))
    hook(M, "read", lambda r, out, a, _: r.step(
        "math_read", boxes=[box_list(b[:4]) for b in a["boxes"]], lines=[{"text": t, "conf": float(c)} for t, c in out]))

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
        "vertical": page.vertical,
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
                    scales.setdefault(i, set()).add((st["scale"], st["rotation"]))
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
