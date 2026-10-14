"""Reference timings: the pinned Python indra-ocr (native onnxruntime, 1 thread)
over the same fixture pages as packages/indra-ts/parity/bench.ts.

    tools/reference/.venv/bin/python -I lab/bench/python_ref.py [--mode auto] [--runs 3]

Each document runs once to warm up, then --runs times; per page the median of
indra-ocr's own timings (render_ms, text_ms, orient_ms, det_ms, rec_ms, order_ms).
"""

from __future__ import annotations

import argparse
import json
import platform
import statistics
from pathlib import Path

import indra_ocr
import onnxruntime

ROOT = Path(__file__).resolve().parents[2]
FIXTURES = ROOT / "tools/fixtures"
MODELS = ROOT / "tools/reference/.models/core"
KEYS = ["render_ms", "text_ms", "orient_ms", "det_ms", "rec_ms", "order_ms"]


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--mode", default="ocr", choices=["auto", "ocr", "text"])
    ap.add_argument("--runs", type=int, default=3)
    ap.add_argument("--out", type=Path)
    a = ap.parse_args()
    out_path = a.out or ROOT / f"lab/bench/{a.mode}-python-native.json"
    conv = indra_ocr.load(path=MODELS, threads=1, mode=a.mode)
    meta = json.loads((FIXTURES / "fixtures.json").read_text())
    pages = []
    for fx in meta["fixtures"]:
        if a.mode not in fx["configs"]:
            continue
        pdf = FIXTURES / fx["file"]
        run = lambda: [p.timings for _, p in conv.convert(pdf, password=fx.get("password"))]  # noqa: E731
        run()
        runs = [run() for _ in range(a.runs)]
        for i in range(len(runs[0])):
            pages.append({"page": f"{fx['name']}/p{i}",
                          **{k: statistics.median(r[i].get(k, 0.0) for r in runs) for k in KEYS}})
        print(".", end="", flush=True)
    print()
    out = {"generator": "lab/bench/python_ref.py", "mode": a.mode, "machine": {"cpu": platform.processor() or platform.machine(),
           "python": platform.python_version()}, "runtime": {"onnxruntime": onnxruntime.__version__, "threads": 1},
           "runs": a.runs, "pages": pages,
           "totals": {"pages": len(pages), **{k: sum(p[k] for p in pages) for k in KEYS}}}
    out_path.write_text(json.dumps(out, indent=1) + "\n")
    for p in pages:
        print(f"{p['page']:28s}" + "".join(f"{p[k]:10.0f}" for k in KEYS) + f"{sum(p[k] for k in KEYS):10.0f}")
    print("totals", {k: round(v) for k, v in out["totals"].items()})


if __name__ == "__main__":
    main()
