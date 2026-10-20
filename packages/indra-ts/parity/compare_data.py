"""Write test/data/compare-degraded.json: tools/reference/compare.py's rows on the
golden data, which test/e2e.test.ts checks score.ts (the TS port) against.
Run it after the golden data changes (then pnpm format):

    tools/reference/.venv/bin/python -I packages/indra-ts/parity/compare_data.py
"""

import json
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(REPO / "tools/reference"))
import compare as C  # noqa: E402

golden = C.load_tree(REPO / "tools/reference/golden")
rows_deg = C.compare(golden, C.degrade(golden))


def pick(suffix: str, as_: str) -> dict:
    return {k[: -len(suffix)] + as_: v for k, v in golden.items() if k.endswith(suffix)}


rows_avo = C.compare(pick("/ocr", "/ocr"), pick("/auto", "/ocr"))
out = {
    "generator": "tools/reference/compare.py: compare(golden, degrade(golden)) and "
    "compare(golden ocr, golden auto as ocr) (packages/indra-ts/parity/compare_data.py)",
    "degraded": {"ok": rows_deg[1], "rows": rows_deg[0]},
    "auto_vs_ocr": {"ok": rows_avo[1], "rows": rows_avo[0]},
}
path = REPO / "packages/indra-ts/test/data/compare-degraded.json"
path.write_text(json.dumps(out, indent=2, ensure_ascii=False) + "\n")
print(f"wrote {path}: {len(rows_deg[0])} + {len(rows_avo[0])} rows")
