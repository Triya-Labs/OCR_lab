# Output formats

Every exporter is a **pure function** `(DocumentResult, options) → Blob | string`
in `packages/formats`. Exporters never touch models or PDFium; the one exception
is the searchable PDF, which gets a PDFium handle. One `DocumentResult` gives
every format, so switching tabs or exporting never re-runs OCR.

```ts
interface DocumentResult {
  engine: string;                    // "indra-ocr@0.3.1+models-v3.1 (indra-ts)"
  file: { name: string; bytes: number; sha256: string; pageCount: number };
  options: EngineOptions;
  pages: PageResult[];               // see 01-architecture §4
  timings: { total_ms: number; pages_per_s: number };
}
```

Coordinates: Indra boxes are **page pixels at the render scale** (`dpi/72`,
lowered for huge pages). Datalab-style outputs use **PDF points** (divide by
`renderScale`), with the top-left origin of the rendered (rotated, cropped)
page.

## 1. Datalab API formats (first priority)

These are the `output_format` values on Datalab's convert API: `markdown`
(default), `html`, `json`, `chunks`, plus `paginate`. They mirror the open-source
**marker** project's renderers, which the API is built on. Before calling the
schema final, check field names against one real API response (keep a
committed sample in `tools/fixtures/datalab-samples/`).

### 1.1 Markdown (`.md`)
- Per page: Indra's `page.markdown` (headings `##`, paragraphs, lists, tables as
  HTML, `$…$` math when the math pack is on).
- Pages are joined with `\n\n`. With **paginate**, the marker-style delimiter
  goes before each page: `\n\n{<pageIndex>}------------------------------------------------\n\n`
  (`{0}` followed by 48 dashes).
- The page headers/footers option maps to Indra's `furniture`.

### 1.2 HTML (`.html`)
- A standalone document (`<!doctype html>`, minimal CSS, UTF-8).
- One `<div class="page" data-page="i">` per page, and one element per block:

| Indra label | HTML | `block-type` attr |
|---|---|---|
| Section-Header | `<h2>` | SectionHeader |
| Text | `<p>` | Text |
| List-Group | `<ul><li>…` (items from Indra's item split) | ListGroup |
| Table | Indra's `<table>` (`th` first row, `colspan`) | Table |
| Caption | `<p class="caption">` | Caption |
| Footnote | `<p class="footnote">` | Footnote |
| Page-Header / Page-Footer | `<header>` / `<footer>` (only with furniture) | PageHeader / PageFooter |
| Table-Of-Contents | `<nav><p>` lines | TableOfContents |
| Form | `<div class="form">` lines | Form |
| display math | `<math display="block">` (KaTeX-free: keep TeX in `<span class="math">`) | Equation |

- The `add_block_ids` option adds `data-block-id="/page/0/Text/3"` (the same ids as JSON).

### 1.3 JSON (`.json`, Datalab/marker block tree)
```jsonc
{
  "block_type": "Document",
  "children": [
    {
      "id": "/page/0/Page/0",
      "block_type": "Page",
      "bbox": [0, 0, 612, 792],
      "polygon": [[0,0],[612,0],[612,792],[0,792]],
      "html": "<content-ref src='/page/0/SectionHeader/0'></content-ref>…",
      "children": [
        {
          "id": "/page/0/SectionHeader/0",
          "block_type": "SectionHeader",
          "bbox": [x0, y0, x1, y1],                 // points
          "polygon": [[x0,y0],[x1,y0],[x1,y1],[x0,y1]],
          "html": "<h2>Attention Is All You Need</h2>",
          "section_hierarchy": { "1": "/page/0/SectionHeader/0" },
          "children": [ { "id": "/page/0/Line/4", "block_type": "Line", "bbox": […], "polygon": […], "html": "Attention Is All You Need", "confidence": 0.98 } ],
          "images": {}
        }
      ]
    }
  ],
  "metadata": { "engine": "indra-ocr@0.3.1+models-v3.1", "page_stats": [ { "page_id": 0, "source": "hybrid", "rotation": 0, "skew": 0, "note": "…", "timings": { … } } ] }
}
```
- `section_hierarchy` is built by walking blocks in reading order across pages.
  Indra has a single heading level (`##`), so the hierarchy has one level, `"1"`.
- Line children are optional (the `include_lines` option, on by default) and
  carry `confidence`.

### 1.4 Chunks (`.json`, RAG-ready)
A flat list of top-level blocks in reading order, as marker's chunk renderer
emits:
```jsonc
{ "blocks": [ { "id": "/page/0/Text/3", "block_type": "Text", "html": "<p>…</p>", "markdown": "…",
                "page": 0, "bbox": [...], "polygon": [...], "section_hierarchy": { "1": "/page/0/SectionHeader/0" }, "images": {} } ],
  "page_info": { "0": { "bbox": [0,0,612,792], "polygon": [...] } } }
```
Lab extra: an optional token-budget merge (merge adjacent same-section blocks
up to N characters). It is off by default, so the default output matches
Datalab's.

## 2. Native formats

| Format | Content | Matches |
|---|---|---|
| **Indra JSONL** (`.jsonl`) | One object per page: `lines` (`box`, `text`, `conf`), `blocks`, `markdown`, `text`, `source`, `rotation`, `skew`, `timings`, `note` | `indra-ocr --format json`, field for field. This makes it diffable against the Python CLI, and the parity suite uses it |
| **Plain text** (`.txt`) | `page.text` (one detected line per line, reading order), pages separated by a blank line | `indra-ocr --format text` |

## 3. Document formats (popular with PDF users)

| Format | How | Notes |
|---|---|---|
| **Searchable PDF** (`.pdf`) | PDFium: open the original, and for each page whose source is `ocr`/`hybrid`, add one invisible text object per line (`FPDFPageObj_CreateTextObj` with a standard font, `FPDFText_SetText`, render mode 3, scaled to the line box), then `FPDFPage_GenerateContent` and `FPDF_SaveAsCopy` | Pages with `source=text` are left untouched. Boxes are mapped back through rotation and deskew (Indra already reports them on the page as turned). Non-Latin text needs an embedded font (`FPDFText_LoadFont`) → ship a small Noto subset in the runtime pack (Stage 8b) |
| **DOCX** (`.docx`) | `docx` npm library from the block tree: headings, paragraphs, lists, tables | Generated lazily in a worker. Library chunk only downloaded on use (still offline-cached after first use) |
| **CSV / XLSX** (per table) | Parse Indra's table HTML → rows/cols with colspan expansion | CSV: one file per table, zipped. XLSX: one sheet per table (SheetJS CE, lazy chunk) |
| **ZIP "everything"** | `fflate`: md, html, json, chunks, jsonl, txt, searchable pdf | |

## 4. Not possible with Indra (document honestly in the UI)

- **Image/figure extraction** (Datalab's `images` map): Indra has no
  Picture/Figure class. Option for later: extract embedded raster images of
  digital PDFs with PDFium (`FPDFImageObj_GetRenderedBitmap`) and attach each
  one to the nearest caption.
- **Multi-level heading hierarchy**: a single `Section-Header` class.
- **Handwriting, complex tables, vertical text**: see Indra's limitations. The
  lab will show low-confidence lines in the overlay so users can see them.
