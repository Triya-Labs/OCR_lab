"""Summarize which pipeline branches the golden data exercises (per fixture/config/page).

    .venv/bin/python -I coverage.py            # table
    .venv/bin/python -I coverage.py --assert   # fail if a branch listed in REQUIRED is not hit
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

GOLDEN = Path(__file__).resolve().parent / "golden"


def page_facts(rec: dict) -> dict:
    f = rec["final"]
    steps = rec.get("steps", [])
    names = [s["step"] for s in steps]
    tl = next((s for s in steps if s["step"] == "textlayer"), None)
    renders = [s for s in steps if s["step"] == "render"]
    facts = {
        "source": f["source"],
        "note": f["note"],
        "rotation": f["rotation"],
        "skew": f["skew"],
        "lines": len(f["lines"]),
        "blocks": sorted({b["label"] for b in f["blocks"]}),
        "adaptive_det": names.count("detect_at") > 1,
        "hanzi": any(any(s["flags"]) for s in steps if s["step"] == "hanzi_lines"),
        "math": any("$" in ln["text"] for ln in f["lines"]),
        "tables": "<table>" in (f["markdown"] or ""),
        "trusted": tl["trusted"] if tl else None,
        "tl_reason": tl["reason"] if tl else None,
        "off_page": (tl or {}).get("stats", {}).get("off_page", 0),
        "rotated_chars": (tl or {}).get("stats", {}).get("rotated", 0),
        "max_render_scale": max((s["scale"] for s in renders), default=None),
        "order_pdf": "order=pdf" in f["note"],
        "table_resplit": names.count("reading_order") > 1,
        "empty_line_conf": any(ln["text"] == "" for ln in f["lines"]),
    }
    return facts


def collect() -> dict:
    out = {}
    for doc in sorted(GOLDEN.glob("*/*/document.json")):
        d = json.loads(doc.read_text())
        key = f"{d['fixture']}/{d['config']}"
        pages = []
        for p in sorted(doc.parent.glob("page-*.json"), key=lambda p: int(p.stem.split("-")[1])):
            pages.append(page_facts(json.loads(p.read_text())))
        out[key] = {"error": d.get("error"), "pages": pages}
    return out


# branch -> predicate over (key, page facts); each must be true for at least one page.
REQUIRED = {
    "text layer trusted": lambda k, p: p["trusted"] is True and p["source"] == "text",
    "hybrid (OCR inside images)": lambda k, p: p["source"] == "hybrid",
    "no text layer -> OCR": lambda k, p: p["tl_reason"] == "no text layer",
    "invisible text (OCR layer)": lambda k, p: (p["tl_reason"] or "").startswith("invisible text"),
    "broken font map": lambda k, p: p["tl_reason"] == "broken font map",
    "orient 180": lambda k, p: p["rotation"] == 180,
    "orient 90/270": lambda k, p: p["rotation"] in (90, 270),
    "deskew": lambda k, p: abs(p["skew"]) > 0.3,
    "adaptive detection pass": lambda k, p: p["adaptive_det"],
    "CJK routing": lambda k, p: p["hanzi"],
    "math LaTeX": lambda k, p: p["math"],
    "tables": lambda k, p: p["tables"],
    # Not reachable with indra_ocr.load(): the table re-split needs OrtOCR(table_heads=True).
    "PDF content order kept": lambda k, p: p["order_pdf"],
    "crop box drops chars": lambda k, p: p["off_page"] > 0,
    "rotated chars dropped": lambda k, p: p["rotated_chars"] > 0,
    # Upstream quirk (port it as is): PDFium's char angle is clockwise, the upright test
    # treats it as counter-clockwise, so /Rotate 90 pages with compensating content are OCR'd.
    "/Rotate 90 compensated page OCR'd": lambda k, p: k.startswith("digital-rotated/auto") and p["rotated_chars"] > 0 and p["lines"] > 0,
    "huge page lower dpi": lambda k, p: p["max_render_scale"] is not None and p["max_render_scale"] < 200 / 72 - 1e-6,
    "low-confidence line kept without text": lambda k, p: p["empty_line_conf"],
    "section headers": lambda k, p: "Section-Header" in p["blocks"],
    "lists": lambda k, p: "List-Group" in p["blocks"],
    "page header/footer blocks": lambda k, p: "Page-Header" in p["blocks"] or "Page-Footer" in p["blocks"],
}


def main() -> None:
    data = collect()
    for key, v in data.items():
        if v["error"]:
            print(f"{key:36s} ERROR {v['error']['message']}")
        for i, p in enumerate(v["pages"]):
            flags = [n for n in ("adaptive_det", "hanzi", "math", "tables", "order_pdf", "table_resplit") if p[n]]
            print(f"{key:36s} p{i} {p['source']:6s} rot={p['rotation']:<3} skew={p['skew']:<5} lines={p['lines']:<3} "
                  f"{(p['tl_reason'] or '')[:28]:28s} {' '.join(flags)}")
    missing = [name for name, pred in REQUIRED.items()
               if not any(pred(k, p) for k, v in data.items() for p in v["pages"])]
    errors = [k for k, v in data.items() if v["error"]]
    print(f"\nbranches hit: {len(REQUIRED) - len(missing)}/{len(REQUIRED)}; InputError cases: {errors}")
    if missing:
        print("NOT HIT:", *missing, sep="\n  ")
        if "--assert" in sys.argv:
            sys.exit(1)


if __name__ == "__main__":
    main()
