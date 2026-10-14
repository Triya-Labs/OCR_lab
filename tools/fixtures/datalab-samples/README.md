# Datalab / marker output samples

The lab's Datalab-style formats (`packages/formats/src/datalab.ts`) follow the
open-source **marker** renderers that Datalab's convert API is built on. Their
field names are checked against a real output here, without its text:

- `marker-json-shape.json`: made by `make_shape.py` from marker's own committed
  example output `data/examples/json/multicolcnn.json` at
  [datalab-to/marker@e7c67f1](https://github.com/datalab-to/marker/tree/e7c67f1d239ea6a805cbf4ed6c6b2056d435e22d/data/examples/json).
  It keeps the key order of the document and of each block type, the value
  types, an id pattern and each block type's HTML with its text replaced by `…`.
  The chunk keys and the paginate separator come from marker's code
  (marker-pdf 2.0.0, `renderers/chunk.py`, `renderers/markdown.py`); marker
  commits no chunk example.

Regenerate:

```sh
git clone --depth 1 --filter=blob:none --sparse https://github.com/datalab-to/marker m
git -C m sparse-checkout set data/examples
python3 -I tools/fixtures/datalab-samples/make_shape.py m/data/examples/json/multicolcnn.json "$(git -C m rev-parse HEAD)"
```

What the sample settled (see docs/indra-pwa/03-output-formats.md §1):

- Leaf blocks have `children: null` and `images: {}`; group blocks (Page,
  ListGroup) have `images: null`. Line children are therefore a lab option, off
  by default.
- Paragraph-like blocks are `<p block-type="…">`; headings are `<h{level}>` with
  the hierarchy keyed by that level; lists are
  `<p block-type='ListGroup'><ul>` of `<li block-type="ListItem">`; tables are
  `<table><tbody>`; display math is `<p block-type="Equation"><math display="block">`.
- Chunks carry no markdown field (FlatBlockOutput has none).
