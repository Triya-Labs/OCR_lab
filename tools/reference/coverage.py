"""Summarize which pipeline branches the golden data exercises (per fixture/config/page).

    .venv/bin/python -I coverage.py            # table
    .venv/bin/python -I coverage.py --assert   # fail if a branch listed in REQUIRED is not hit
    .venv/bin/python -I coverage.py --golden /tmp/g   # another tree (make_golden.py --out)
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

GOLDEN = Path(__file__).resolve().parent / "golden"

# indra_ocr.pipeline (tidy_lines) and textlayer / document constants, restated so
# this script reads golden data without importing the package.
LEADER_CHARS = set(".·…‥_-–—=")
BULLETS = set("•◦▪▫●○■□‣⁃∙*")
ENUMERATOR = re.compile(r"(\d{1,3}|[A-Za-z])[.)]|\((\d{1,3}|[A-Za-z]|[ivxlcIVXLC]{1,5})\)")
VISUAL_RTL = "right-to-left text in visual order"
NOT_THE_PAGE = "text layer does not match the page"


def is_marker(t: str) -> bool:
    t = t.strip()
    return t in BULLETS or bool(ENUMERATOR.fullmatch(t))


def tidy_facts(steps: list) -> dict:
    out = {"tidy_drop": False, "join_chars": False, "join_ids": False, "join_rtl": False}
    for s in steps:
        if s["step"] != "tidy_lines":
            continue
        tin, tout = s["input"]["texts"], s["output"]
        if any(t.replace(" ", "") and set(t.replace(" ", "")) <= LEADER_CHARS for t in tin) and len(tout["texts"]) < len(tin):
            out["tidy_drop"] = True
        for text, toks in zip(tout["texts"], tout["tokens"]):
            head = text.split(" ", 1)[0]
            if " " in text and is_marker(head) and any(is_marker(t) and t.strip() == head for t in tin):
                if s["rtl"]:
                    out["join_rtl"] = True
                elif toks and isinstance(toks[0][0], str):
                    out["join_chars"] = True
                elif toks:
                    out["join_ids"] = True
    return out


def page_facts(rec: dict) -> dict:
    f = rec["final"]
    steps = rec.get("steps", [])
    names = [s["step"] for s in steps]
    tls = [s for s in steps if s["step"] == "textlayer"]
    tl = tls[0] if tls else None
    renders = [s for s in steps if s["step"] == "render"]
    groups = [(g, su) for s in steps if s["step"] == "line_groups" for g, su in zip(s["groups"], s["sure"])]
    beams = [s["lm"] for s in steps if s["step"] == "beam_search"]
    facts = {
        "source": f["source"],
        "note": f["note"],
        "rotation": f["rotation"],
        "skew": f["skew"],
        "vertical": f.get("vertical", False),
        "lines": len(f["lines"]),
        "blocks": sorted({b["label"] for b in f["blocks"]}),
        "adaptive_det": names.count("detect_at") > 1,
        "routed": sorted({g for g, _ in groups}),
        "read_twice": any(g != "base" and not su for g, su in groups),
        "beams": sorted(set(beams)),
        "math": any("$" in ln["text"] for ln in f["lines"]),
        "tables": "<table>" in (f["markdown"] or ""),
        "trusted": tl["trusted"] if tl else None,
        "tl_reason": tl["reason"] if tl else None,
        "tl_reasons": [s["reason"] for s in tls],
        "tl_turns": [s["turn"] for s in tls],
        "rotated_runs": any(s["rotated"] for s in tls),
        "surrogates": any(ord(ch[0]) > 0xFFFF for s in tls for r in s["runs"] for ch in r["chars"] if len(ch[0]) == 1),
        "off_page": (tl or {}).get("stats", {}).get("off_page", 0),
        "rotated_chars": (tl or {}).get("stats", {}).get("rotated", 0),
        "page_rotation": renders[0]["rotation"] if renders else None,
        "unrotated_render": any(r["rotation"] == 0 for r in renders) and any(r["rotation"] != 0 for r in renders),
        "max_render_scale": max((s["scale"] for s in renders), default=None),
        "page_rtl": any(s["page_rtl"] for s in steps if s["step"] == "assemble"),
        "dark_lines": any(any(s["dark"]) for s in steps if s["step"] == "line_darkness"),
        "hangul": any("가" <= c <= "힣" for c in f["text"]),
        "layer_checked": any(s["step"] == "layer_agrees" for s in steps),
        "table_resplit": names.count("reading_order") > 1,
        "empty_line_conf": any(ln["text"] == "" for ln in f["lines"]),
        **tidy_facts(steps),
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
    "orient 180": lambda k, p: p["rotation"] == 180 and p["source"] == "ocr",
    "orient 90/270": lambda k, p: p["rotation"] in (90, 270) and p["source"] == "ocr",
    "deskew": lambda k, p: 0.3 <= abs(p["skew"]) < 5,
    "deskew beyond the old range (+-45 search)": lambda k, p: abs(p["skew"]) > 15,
    "adaptive detection pass": lambda k, p: p["adaptive_det"],
    "route cjk": lambda k, p: "cjk" in p["routed"],
    "route rtl": lambda k, p: "rtl" in p["routed"],
    "route world": lambda k, p: "world" in p["routed"],
    "unsure line read by base and its group": lambda k, p: p["read_twice"],
    "LM beam search (base)": lambda k, p: "base" in p["beams"],
    "LM beam search (group LM)": lambda k, p: bool(set(p["beams"]) - {"base"}),
    "jamo decoded to Hangul syllables (NFC)": lambda k, p: p["hangul"] and "cjk" in p["routed"],
    "vertical OCR page (orient class 4)": lambda k, p: p["vertical"] and p["source"] == "ocr",
    "vertical text layer (vertical_layout)": lambda k, p: p["vertical"] and p["source"] == "text",
    "RTL page (order on mirrored boxes), OCR": lambda k, p: p["page_rtl"] and p["source"] == "ocr",
    "RTL page (order on mirrored boxes), text layer": lambda k, p: p["page_rtl"] and p["source"] == "text",
    "RTL text in visual order (VISUAL_RTL)": lambda k, p: VISUAL_RTL in p["tl_reasons"],
    "tidy_lines drops leader lines": lambda k, p: p["tidy_drop"],
    "tidy_lines joins a marker (text-layer tokens)": lambda k, p: p["join_chars"],
    "tidy_lines joins a marker (recognizer tokens)": lambda k, p: p["join_ids"],
    "tidy_lines joins a marker (right-to-left page)": lambda k, p: p["join_rtl"],
    "light-on-dark line (is_dark_line)": lambda k, p: p["dark_lines"],
    "page_turn: /Rotate removed (set_rotation(0))": lambda k, p: p["unrotated_render"] and p["source"] == "text" and p["rotation"] != 0,
    "page_turn: layer read turned (no /Rotate)": lambda k, p: any(t for t in p["tl_turns"]) and p["source"] == "text" and not p["unrotated_render"],
    "sideways runs as their own lines": lambda k, p: p["rotated_runs"] and p["source"] == "text",
    "surrogate pairs in the text layer": lambda k, p: p["surrogates"] and p["source"] == "text",
    "layer check against the page (box_groups)": lambda k, p: p["layer_checked"],
    "legacy font: NOT_THE_PAGE": lambda k, p: p["note"].startswith(NOT_THE_PAGE) and p["source"] == "ocr",
    "math LaTeX": lambda k, p: p["math"],
    "tables": lambda k, p: p["tables"],
    "crop box drops chars": lambda k, p: p["off_page"] > 0,
    "rotated chars dropped": lambda k, p: p["rotated_chars"] > 0,
    # Fixed upstream in 1.1 (the F L F char-angle fix): /Rotate 90 pages with compensating
    # content are read from their text layer (0.3.1 OCR'd them).
    "/Rotate 90 compensated page read from its layer": lambda k, p: k.startswith("digital-rotated/auto") and p["page_rotation"] == 90 and p["source"] == "text"
    and p["lines"] > 0,
    "huge page lower dpi": lambda k, p: p["max_render_scale"] is not None and p["max_render_scale"] < 200 / 72 - 1e-6,
    "low-confidence line kept without text": lambda k, p: p["empty_line_conf"],
    "section headers": lambda k, p: "Section-Header" in p["blocks"],
    "lists": lambda k, p: "List-Group" in p["blocks"],
    "page header/footer blocks": lambda k, p: "Page-Header" in p["blocks"] or "Page-Footer" in p["blocks"],
}


def main() -> None:
    global GOLDEN
    if "--golden" in sys.argv:
        GOLDEN = Path(sys.argv[sys.argv.index("--golden") + 1])
    data = collect()
    for key, v in data.items():
        if v["error"]:
            print(f"{key:38s} ERROR {v['error']['message']}")
        for i, p in enumerate(v["pages"]):
            flags = [n for n in ("adaptive_det", "vertical", "page_rtl", "read_twice", "dark_lines", "tidy_drop", "math", "tables",
                                 "table_resplit") if p[n]]
            flags += [f"route={'/'.join(p['routed'])}"] if p["routed"] else []
            flags += [f"lm={'/'.join(p['beams'])}"] if p["beams"] else []
            print(f"{key:38s} p{i} {p['source']:6s} rot={p['rotation']:<3} skew={p['skew']:<6} lines={p['lines']:<3} "
                  f"{(p['tl_reason'] or '')[:28]:28s} {' '.join(flags)}")
    hits = {name: [f"{k}/p{i}" for k, v in data.items() for i, p in enumerate(v["pages"]) if pred(k, p)]
            for name, pred in REQUIRED.items()}
    missing = [name for name, h in hits.items() if not h]
    errors = [k for k, v in data.items() if v["error"]]
    print()
    for name, h in hits.items():
        print(f"{'MISSING' if not h else 'ok':8s}{name:52s} {', '.join(h[:3])}{' ...' if len(h) > 3 else ''}")
    print(f"\nbranches hit: {len(REQUIRED) - len(missing)}/{len(REQUIRED)}; InputError cases: {errors}")
    if missing:
        print("NOT HIT:", *missing, sep="\n  ")
        if "--assert" in sys.argv:
            sys.exit(1)


if __name__ == "__main__":
    main()
