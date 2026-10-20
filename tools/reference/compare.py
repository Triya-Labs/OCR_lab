"""Score a candidate output tree against the golden data (the parity gates).

The candidate has the same layout as golden/ (`<fixture>/<config>/page-<i>.json`
with at least a "final" object, plus `document.json`). The TypeScript port writes
that layout in S4/S5, and the lab bench uses this script too.

    .venv/bin/python -I compare.py CANDIDATE_DIR [--golden golden] [--configs ocr,ocr-scripts] [--json report.json]
    .venv/bin/python -I compare.py golden --self-test        # golden vs itself, then vs a degraded copy

Gates per page (docs/indra-pwa/01-architecture.md §10):
    chars     character agreement of the page text (reading order)      >= 0.995
    boxes     share of golden lines matched by a candidate box, IoU>=0.98 >= 0.99
    labels    share of matched lines with the same block label           >= 0.98
    markdown  similarity of whitespace-normalized markdown               >= 0.98
    exact     source, rotation, vertical and note identical (and the same InputError)
"""

from __future__ import annotations

import argparse
import copy
import json
import re
import sys
from difflib import SequenceMatcher
from pathlib import Path

HERE = Path(__file__).resolve().parent
GATES = {"chars": 0.995, "boxes": 0.99, "labels": 0.98, "markdown": 0.98}


def similarity(a: str, b: str) -> float:
    if a == b:
        return 1.0
    if not a and not b:
        return 1.0
    return SequenceMatcher(None, a, b, autojunk=False).ratio()


def iou(a, b) -> float:
    ix = max(0.0, min(a[2], b[2]) - max(a[0], b[0]))
    iy = max(0.0, min(a[3], b[3]) - max(a[1], b[1]))
    inter = ix * iy
    union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / union if union > 0 else (1.0 if a == b else 0.0)


def match_lines(gold: list, cand: list) -> list[tuple[int, int, float]]:
    """Greedy one-to-one matching of line boxes by IoU (best pairs first)."""
    pairs = []
    for i, g in enumerate(gold):
        for j, c in enumerate(cand):
            v = iou(g["box"], c["box"])
            if v > 0:
                pairs.append((v, i, j))
    pairs.sort(reverse=True)
    used_g, used_c, out = set(), set(), []
    for v, i, j in pairs:
        if i not in used_g and j not in used_c:
            used_g.add(i)
            used_c.add(j)
            out.append((i, j, v))
    return out


def line_labels(page: dict) -> list[str | None]:
    """Each line's block label: the smallest block whose box holds the line's centre."""
    out = []
    for ln in page["lines"]:
        x0, y0, x1, y1 = ln["box"]
        cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
        best, area = None, float("inf")
        for b in page.get("blocks") or []:
            bx0, by0, bx1, by1 = b["bbox"]
            if bx0 - 0.5 <= cx <= bx1 + 0.5 and by0 - 0.5 <= cy <= by1 + 0.5:
                a = (bx1 - bx0) * (by1 - by0)
                if a < area:
                    best, area = b["label"], a
        out.append(best)
    return out


def norm_md(md: str | None) -> str:
    return re.sub(r"\s+", " ", md or "").strip()


def score_page(g: dict, c: dict) -> dict:
    m = match_lines(g["lines"], c["lines"])
    good = [x for x in m if x[2] >= 0.98]
    gl, cl = line_labels(g), line_labels(c)
    same_label = sum(gl[i] == cl[j] for i, j, _ in good)
    return {
        "chars": similarity(g.get("text", "\n".join(ln["text"] for ln in g["lines"])),
                            c.get("text", "\n".join(ln["text"] for ln in c["lines"]))),
        "boxes": len(good) / len(g["lines"]) if g["lines"] else (1.0 if not c["lines"] else 0.0),
        "labels": same_label / len(good) if good else 1.0,
        "markdown": similarity(norm_md(g.get("markdown")), norm_md(c.get("markdown"))),
        "exact": g["source"] == c["source"] and g["rotation"] == c["rotation"] and g["note"] == c["note"]
        and g.get("vertical", False) == c.get("vertical", False),
        "lines": [len(g["lines"]), len(c["lines"])],
    }


def load_tree(root: Path) -> dict:
    out = {}
    for doc in sorted(root.glob("*/*/document.json")):
        d = json.loads(doc.read_text())
        pages = {}
        for p in doc.parent.glob("page-*.json"):
            pages[int(p.stem.split("-")[1])] = json.loads(p.read_text())["final"]
        out[f"{doc.parent.parent.name}/{doc.parent.name}"] = {"error": d.get("error"), "pages": pages}
    return out


def compare(golden: dict, cand: dict) -> tuple[list[dict], bool]:
    rows, ok = [], True
    for key, g in golden.items():
        c = cand.get(key)
        if c is None:
            rows.append({"key": key, "missing": True, "pass": False})
            ok = False
            continue
        if g["error"] or c["error"]:
            same = (g["error"] or {}).get("type") == (c["error"] or {}).get("type")
            rows.append({"key": key, "error": True, "pass": same})
            ok &= same
            continue
        for i, gp in sorted(g["pages"].items()):
            cp = c["pages"].get(i)
            if cp is None:
                rows.append({"key": key, "page": i, "missing": True, "pass": False})
                ok = False
                continue
            s = score_page(gp, cp)
            s["pass"] = s["exact"] and all(s[k] >= v for k, v in GATES.items())
            ok &= s["pass"]
            rows.append({"key": key, "page": i, **s})
    return rows, ok


def print_rows(rows: list[dict]) -> None:
    print(f"{'fixture/config':36s} pg  chars  boxes  labels  md     exact lines(g/c)")
    for r in rows:
        if r.get("missing"):
            print(f"{r['key']:36s} {r.get('page', '-'):<3} MISSING")
        elif r.get("error"):
            print(f"{r['key']:36s} -   InputError {'ok' if r['pass'] else 'MISMATCH'}")
        else:
            mark = "" if r["pass"] else "  <-- FAIL"
            print(f"{r['key']:36s} {r['page']:<3} {r['chars']:.4f} {r['boxes']:.4f} {r['labels']:.4f}  "
                  f"{r['markdown']:.4f} {'yes' if r['exact'] else 'NO ':5s} {r['lines'][0]}/{r['lines'][1]}{mark}")


def degrade(tree: dict) -> dict:
    """A plausibly wrong candidate: one character changed per line, boxes shifted 3 px on one page."""
    bad = copy.deepcopy(tree)
    first = True
    for v in bad.values():
        for p in v["pages"].values():
            for ln in p["lines"]:
                if ln["text"]:
                    ln["text"] = "#" + ln["text"][1:]
                if first:
                    ln["box"] = [ln["box"][0] + 3, ln["box"][1], ln["box"][2] + 3, ln["box"][3]]
            p["text"] = "\n".join(ln["text"] for ln in p["lines"])
            first = False
    return bad


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("candidate", type=Path)
    ap.add_argument("--golden", type=Path, default=HERE / "golden")
    ap.add_argument("--json", type=Path, help="write the per-page report here")
    ap.add_argument("--self-test", action="store_true")
    ap.add_argument("--configs", help="comma-separated configs to score, e.g. ocr,ocr-scripts (default: all)")
    a = ap.parse_args()
    golden = load_tree(a.golden)
    if a.configs:
        keep = set(a.configs.split(","))
        golden = {k: v for k, v in golden.items() if k.split("/")[1] in keep}
    if a.self_test:
        rows, ok = compare(golden, golden)
        assert ok and all(r["pass"] for r in rows), "golden must pass against itself"
        rows, ok = compare(golden, degrade(golden))
        assert not ok, "a degraded copy must fail"
        failed = sum(not r["pass"] for r in rows)
        print(f"self-test ok: golden passes against itself ({len(rows)} rows); degraded copy fails {failed} rows")
        return
    rows, ok = compare(golden, load_tree(a.candidate))
    print_rows(rows)
    if a.json:
        a.json.write_text(json.dumps(rows, indent=1) + "\n")
    print(f"\n{'PASS' if ok else 'FAIL'}: {sum(r['pass'] for r in rows)}/{len(rows)} rows pass the parity gates")
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
