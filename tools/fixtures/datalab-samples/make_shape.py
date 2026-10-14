"""The shape of a real marker/Datalab JSON output, without its text.

Reads one of marker's committed example outputs (data/examples/json/*.json in
github.com/datalab-to/marker) and writes marker-json-shape.json: the key order
of the document and of each block type, the value types, and each block type's
HTML with its text replaced by "…". The format tests check the lab's JSON and
chunk outputs against it. The chunk keys come from marker's code (FlatBlockOutput
in marker-pdf 2.0.0, renderers/chunk.py): marker commits no chunk example.

  python3 -I make_shape.py <marker checkout>/data/examples/json/multicolcnn.json <commit>
"""

import json
import re
import sys

src, commit = sys.argv[1], sys.argv[2]
doc = json.load(open(src))


def kind(v):
    if v is None:
        return "null"
    if isinstance(v, bool):
        return "bool"
    if isinstance(v, (int, float)):
        return "number"
    if isinstance(v, str):
        return "string"
    if isinstance(v, list):
        return "array"
    return "object"


def html_template(html):
    html = re.sub(r"<math([^>]*)>.*?</math>", r"<math\1>…</math>", html, flags=re.S)
    html = re.sub(r">[^<]+<", ">…<", html)
    html = re.sub(r"^[^<]+", "…", html)
    html = re.sub(r"[^>]+$", "…", html)
    html = re.sub(r"(<span id=\"[^\"]*\"></span>)", "", html)
    html = re.sub(r"(…)+", "…", html)
    return html


blocks = {}


def walk(b):
    t = b["block_type"]
    if t not in blocks:
        blocks[t] = {
            "keys": list(b.keys()),
            "types": {k: kind(v) for k, v in b.items() if k != "html"},
            "html": html_template(b["html"]) if t not in ("Page", "Figure", "Picture") else None,
            "id": re.sub(r"\d+", "N", b["id"]),
        }
    for c in b.get("children") or []:
        walk(c)


for page in doc["children"]:
    walk(page)

out = {
    "source": {
        "repo": "https://github.com/datalab-to/marker",
        "commit": commit,
        "file": "data/examples/json/" + src.rsplit("/", 1)[-1],
        "note": "marker's own committed output (the renderer behind Datalab's API); text removed",
    },
    "document_keys": list(doc.keys()),
    "document_model_keys": ["children", "block_type", "metadata"],
    "blocks": dict(sorted(blocks.items())),
    "chunk": {
        "source": "marker-pdf 2.0.0 renderers/chunk.py (FlatBlockOutput, ChunkOutput)",
        "keys": ["blocks", "page_info", "metadata"],
        "block_keys": ["id", "block_type", "html", "page", "polygon", "bbox", "section_hierarchy", "images"],
        "page_info_keys": ["bbox", "polygon"],
    },
    "markdown_paginate": {
        "source": "marker-pdf 2.0.0 renderers/markdown.py",
        "separator": "\n\n{<page_id>}" + "-" * 48 + "\n\n",
    },
}
json.dump(out, open(__file__.rsplit("/", 1)[0] + "/marker-json-shape.json", "w"), indent=1, ensure_ascii=False)
print(len(blocks), "block types")
