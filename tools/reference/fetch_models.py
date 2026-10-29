"""Download the Indra model files listed in packages/packs/src/packs.json (the app's
own pack manifest), verify their sha256, and lay out one model folder per golden
configuration:

    .models/core     indra-core: det, rec, order, orient, script, lm.npz, meta.json   (the app's default install)
    .models/scripts  core + cjk + rtl + world (rec_<group>, lm_<group>.npz)          (Python's default download)
    .models/math     scripts + mathcls, math_enc, math_dec_*, math_meta.json            (Python's --math download)

Files already in the repo's model cache (.cache/models, from `pnpm models`) are
used when their sha256 matches; the rest are downloaded at the pinned commit.

    .venv/bin/python -I fetch_models.py
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import sys
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
MANIFEST = HERE.parent.parent / "packages" / "packs" / "src" / "packs.json"
STORE = HERE / ".models"
CACHE = HERE.parent.parent / ".cache" / "models"
CORE = ["indra-core@v1.1"]
SCRIPTS = CORE + ["indra-cjk@v1.1", "indra-rtl@v1.1", "indra-world@v1.1"]
LAYOUT = {"core": CORE, "scripts": SCRIPTS, "math": SCRIPTS + ["indra-math@v1.1"]}


def sha256(p: Path) -> str:
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def fetch(url: str, dest: Path, expect: str) -> None:
    if dest.exists() and sha256(dest) == expect:
        return
    cached = CACHE / dest.name
    if cached.is_file() and sha256(cached) == expect:
        shutil.copyfile(cached, dest)
        return
    tmp = dest.with_suffix(dest.suffix + ".part")
    for attempt in range(4):
        try:
            with urllib.request.urlopen(url, timeout=120) as r, open(tmp, "wb") as f:
                while chunk := r.read(1 << 20):
                    f.write(chunk)
            break
        except OSError as e:
            if attempt == 3:
                raise
            print(f"retry {url}: {e}", file=sys.stderr)
    got = sha256(tmp)
    if got != expect:
        tmp.unlink()
        sys.exit(f"{url}: sha256 {got} does not match the manifest {expect}")
    tmp.replace(dest)


def model_dirs() -> dict[str, Path]:
    data = json.loads(MANIFEST.read_text())
    packs = {p["id"]: p for p in data["packs"]}
    files = STORE / "files"
    files.mkdir(parents=True, exist_ok=True)
    for p in packs.values():
        if p["upstream"] != "hf-indra":
            continue  # runtime packs (WASM) and Tesseract data are not Indra models
        base = data["upstreams"][p["upstream"]]["url"]
        for f in p["files"]:
            fetch(f"{base}/{f['name']}", files / f["name"], f["sha256"])
    out = {}
    for name, ids in LAYOUT.items():
        d = STORE / name
        d.mkdir(exist_ok=True)
        want = {f["name"] for i in ids for f in packs[i]["files"]}
        for existing in d.iterdir():
            if existing.name not in want:
                existing.unlink()
        for fn in want:
            link = d / fn
            if not link.exists():
                os.symlink(files / fn, link)
        out[name] = d
    return out


if __name__ == "__main__":
    for k, v in model_dirs().items():
        print(k, v, sorted(x.name for x in v.iterdir()))
