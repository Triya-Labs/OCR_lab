# Output formats

Every exporter is a **pure function** of the run's page results, in
`packages/formats` (S8). Exporters never touch models; the one exception is the
searchable PDF, which gets a PDFium document. One input gives every format, so
switching tabs or exporting never re-runs OCR.

```ts
interface ExportDoc {                // packages/formats/src/doc.ts
  file: string;                      // the PDF's name
  engine: string;                    // "indra-ocr@1.1.2+models-v1.1.0"
  options: EngineOptions;
  pages: PageResult[];               // done pages in the run's order (01-architecture §4)
}
```

`exportDoc(run, file, engine, options)` takes the pages of a run so far (its
order, up to the first page not done: a page range keeps its order).

Coordinates: Indra boxes are **page pixels at the render scale** (`dpi/72`,
lowered for huge pages). Datalab-style outputs use **PDF points** (divide by
`renderScale`, rounded to 0.01 pt), with the top-left origin of the page as
Indra read it: rendered (/Rotate and crop box applied) and turned upright by
`rotation` (a quarter turn swaps width and height).

## 1. Datalab API formats (first priority)

These are the `output_format` values on Datalab's convert API: `markdown`
(default), `html`, `json`, `chunks`, plus `paginate`. They mirror the open-source
**marker** renderers the API is built on (marker-pdf 2.0.0,
`renderers/{markdown,html,json,chunk}.py`). The field names are checked against
a real output: `tools/fixtures/datalab-samples/marker-json-shape.json` is the
text-free shape of marker's own committed example (`multicolcnn.json`; see that
folder's README). `packages/formats/src/datalab.ts` implements them.

### 1.1 Markdown (`.md`)
- Per page: Indra's `page.markdown` (headings `##`, paragraphs, lists, tables as
  HTML, `$…$` math when the math pack is on). Pages are joined with `\n\n`,
  empty pages left out: exactly `indra-ocr --format md`.
- With **paginate**, marker's delimiter goes before each page (empty pages
  included): `\n\n{<pageIndex>}------------------------------------------------\n\n`
  (`{0}` followed by 48 dashes); a document ending on an empty page ends with the
  delimiter and `\n\n`, as marker's cleanup leaves it.
- The page headers/footers option maps to Indra's `furniture`.

### 1.2 Block types and HTML
Each block's HTML is made from its own part of Indra's page markdown (the
lab-only `PageResult.blocks[k].markdown`), so every format says what the
markdown says. OCR text is escaped (`& < > "`).

| Indra label | marker `block_type` | HTML |
|---|---|---|
| Section-Header | SectionHeader | `<h2>` (Indra writes `##`: heading level 2) |
| Text | Text | `<p block-type="Text">` |
| List-Group | ListGroup + ListItem children | `<p block-type='ListGroup'><ul>` of `<li block-type="ListItem">` (items from Indra's split, bullet glyph stripped as marker does; numbers kept) |
| Table | Table | `<table><tbody>`, `<th>` first row, `colspan` (Indra's table, re-emitted); a title Indra put before it becomes `<p block-type="Caption">`; a one-line table is `<p block-type="Table">` |
| Caption / Footnote | Caption / Footnote | `<p block-type="Caption">` / `<p block-type="Footnote">` |
| Page-Header / Page-Footer | PageHeader / PageFooter | `""` unless furniture is kept, then `<header>` / `<footer>` |
| Table-Of-Contents | TableOfContents | `<nav block-type="TableOfContents">` with a `<p>` per line |
| Form | Form | `<div block-type="Form" class="form">` with a `<p>` per line |
| display math (`$$…$$` lines) | Equation | `<p block-type="Equation"><math display="block">TeX</math></p>` (KaTeX-free: the TeX as text) |

Ids are marker's: `/page/<page>/<BlockType>/<n>`, `n` unique on the page (block
index; list items and lines numbered after the blocks). The Page block is
`/page/<p>/Page/<p>`: marker's chunk renderer reads the page number from the
id's last part.

### 1.3 HTML (`.html`)
- A standalone document (`<!DOCTYPE html>`, UTF-8, title, minimal CSS), one
  `<div class="page" data-page-id="i">` per page (marker's paginate markup), the
  blocks spliced in reading order.
- `blockIds` (marker's `add_block_ids`) adds `data-block-id="/page/0/Text/3"` on
  each block's outermost tag (the same ids as JSON).

### 1.4 JSON (`.json`, Datalab/marker block tree)
```jsonc
{
  "children": [
    {
      "id": "/page/0/Page/0",
      "block_type": "Page",
      "html": "<content-ref src='/page/0/PageHeader/0'></content-ref>…",
      "polygon": [[0,0],[612,0],[612,792],[0,792]],
      "bbox": [0, 0, 612, 792],
      "children": [
        {
          "id": "/page/0/SectionHeader/3",
          "block_type": "SectionHeader",
          "html": "<h2>Sediment Transport in a Small Tidal Delta</h2>",
          "polygon": [[x0,y0],[x1,y0],[x1,y1],[x0,y1]],   // points
          "bbox": [x0, y0, x1, y1],
          "children": null,
          "section_hierarchy": { "2": "/page/0/SectionHeader/3" },
          "images": {}
        }
      ],
      "section_hierarchy": { "2": "/page/0/SectionHeader/12" },
      "images": null
    }
  ],
  "block_type": "Document",
  "metadata": {
    "engine": "indra-ocr@1.1.2+models-v1.1.0",
    "table_of_contents": [ { "title": "…", "heading_level": 2, "page_id": 0, "polygon": [...] } ],
    "page_stats": [ { "page_id": 0, "text_extraction_method": "text", "block_counts": [["Text", 5], …],
                      "rotation": 0, "skew": 0, "note": "…", "timings": { … } } ]
  }
}
```
- Keys and their order are marker's (`JSONBlockOutput`, `JSONOutput`). As in the
  sample, leaf blocks have `children: null` and `images: {}`; group blocks (Page,
  ListGroup) have `images: null`. Dropped furniture stays as a block with
  `html: ""`.
- `section_hierarchy` is built by walking blocks in reading order across pages
  and keyed by heading level, as marker does; Indra has a single heading class
  (level 2), so it has one key, `"2"`. The Page block carries the hierarchy at
  its end.
- Lab option `lines` (off by default, since marker's leaf blocks have no
  children): Line children with the recognizer's `confidence`.
- Differences from marker: tables have no TableCell children (Indra has no cell
  boxes), no images (§4), `page_stats` carries Indra's page facts instead of
  marker's `block_metadata`.

### 1.5 Chunks (`.json`, RAG-ready)
marker's chunk renderer: the top-level blocks of every page, flat, in reading
order, each with its children's HTML spliced in:
```jsonc
{ "blocks": [ { "id": "/page/0/Text/4", "block_type": "Text", "html": "<p block-type=\"Text\">…</p>",
                "page": 0, "polygon": [...], "bbox": [...], "section_hierarchy": { "2": "/page/0/SectionHeader/3" }, "images": {} } ],
  "page_info": { "0": { "bbox": [0,0,612,792], "polygon": [...] } },
  "metadata": { … } }
```
marker's `FlatBlockOutput` has no markdown field, so neither do these (each
block's markdown is in Indra's page markdown). marker unescapes the HTML of group
blocks after splicing (a BeautifulSoup round trip); the lab keeps it escaped.
Not done: the optional token-budget merge (a lab extra, off by default anyway).

## 2. Native formats

| Format | Content | Matches |
|---|---|---|
| **Indra JSONL** (`.jsonl`) | One object per page: `file`, `page`, `source`, `rotation`, `skew`, `note`, `lines` (`box`, `text`, `conf`), `markdown`, `blocks`, `timings` | `indra-ocr --format json`, field for field. This makes it diffable against the Python CLI, and the parity suite uses it |
| **Plain text** (`.txt`) | `page.text` (one detected line per line, reading order), pages separated by a blank line | `indra-ocr --format text` |

## 3. Document formats (popular with PDF users)

| Format | How | Notes |
|---|---|---|
| **Searchable PDF** (`.pdf`) | PDFium (`packages/formats/src/searchable.ts`, in the viewer worker on its own copy of the PDF): for each page whose source is `ocr`/`hybrid`, one text object per line (`FPDFPageObj_CreateTextObj`, `FPDFText_SetText`, render mode 3), its matrix stretching the text over the line box; then `FPDFPage_GenerateContent` and `FPDF_SaveAsCopy` | Boxes go back through Indra's quarter turn (`np.rot90` undone), then device → page space (`FPDF_DeviceToPage` at three corners: /Rotate and crop box). Deskew needs nothing: Indra already reports boxes on the page before the deskew. **Any script**: the font is generated per document (`glyphless.ts`): one empty glyph per character used, loaded as a CID font, so PDFium writes a ToUnicode map for every character; no font ships (this replaced the Noto subset planned for 8b). Pages with `source=text` are untouched; on hybrid pages only lines without text-layer characters get a layer. The page renders exactly as before. An encrypted PDF stays encrypted (same password) |
| **DOCX** (`.docx`) | A minimal WordprocessingML package (`office.ts`): Heading 2, paragraphs, bulleted lists (numbered items keep their numbers), tables (`gridSpan`, bold repeated header row), captions, footnotes, kept furniture; a page break between PDF pages | Written in the lab and zipped with fflate instead of the `docx` library (five runtime dependencies on caret ranges). Lazy chunk |
| **CSV / XLSX** (per table) | Indra's table HTML parsed back into rows; spans: CSV leaves the spanned cells empty, XLSX merges them | CSV: RFC 4180, UTF-8 with a BOM (Excel), one file per table, zipped when several. XLSX: one sheet per table, bold header row, numbers stored as numbers only when they read back the same (`44.0` stays text). Hand-written SpreadsheetML (SheetJS CE is not on npm). Lazy chunk |
| **ZIP "everything"** | fflate: md, paginated md, html, json, chunks, jsonl, txt, docx, xlsx, CSVs, searchable PDF | Entries that do not apply (no tables, no OCR page) are left out |

The lazy chunk (`@ocr-lab/formats/office`, ~20 kB) is in the service worker's
precache like every built script, so exports work offline even before first use.

## 4. Not possible with Indra (document honestly in the UI)

- **Image/figure extraction** (Datalab's `images` map): Indra has no
  Picture/Figure class. Option for later: extract embedded raster images of
  digital PDFs with PDFium (`FPDFImageObj_GetRenderedBitmap`) and attach each
  one to the nearest caption.
- **Multi-level heading hierarchy**: a single `Section-Header` class.
- **Handwriting, complex tables, vertical text**: see Indra's limitations. The
  lab shows low-confidence lines in the overlay so users can see them.
