// Datalab API formats (docs/indra-pwa/03-output-formats.md §1), in the shapes of
// the open-source marker renderers the API is built on (marker-pdf 2.0.0:
// renderers/{markdown,html,json,chunk}.py; a real output's shape is committed in
// tools/fixtures/datalab-samples/). Indra's blocks map onto marker's block
// types; each block's HTML is made from its own part of Indra's page markdown,
// so every format says what the markdown says.

import type { PageResult } from '@ocr-lab/engine-api';
import { hasRtl, isListItem } from '@ocr-lab/indra-ts';
import { pageSizePt, type ExportDoc } from './doc';
import { escapeHtml, parseTable, tableHtml } from './tables';

/** Indra's layout classes as marker block types. */
export const BLOCK_TYPES: Record<string, string> = {
  Text: 'Text',
  'Section-Header': 'SectionHeader',
  'Page-Header': 'PageHeader',
  'Page-Footer': 'PageFooter',
  'List-Group': 'ListGroup',
  Table: 'Table',
  Caption: 'Caption',
  Footnote: 'Footnote',
  'Table-Of-Contents': 'TableOfContents',
  Form: 'Form',
  // A figure region (indra-ocr 1.1 with a det.onnx that has a picture channel):
  // no lines, empty text, `![](picture-<k>)` in the page markdown.
  Picture: 'Picture',
};

/** Indra has one heading class, written as `##`: heading level 2 (marker keys hierarchies by level). */
export const HEADING_LEVEL = 2;

export type Polygon = [number, number][];

/** A block of marker's JSON tree (JSONBlockOutput: these keys, in this order). */
export interface JsonBlock {
  id: string;
  block_type: string;
  html: string;
  polygon: Polygon;
  bbox: number[];
  children: JsonBlock[] | null;
  section_hierarchy: Record<string, string>;
  images: Record<string, string> | null;
  /** Line blocks only (the `lines` option): the recognizer's confidence. Lab extra. */
  confidence?: number;
}

export interface DatalabOptions {
  /** `add_block_ids`: data-block-id on each block's outermost tag (HTML). */
  blockIds?: boolean;
  /** Line children with their confidence under each block (JSON). Lab extra, off by default. */
  lines?: boolean;
  /** `paginate`: page delimiters (markdown), one div per page (HTML). */
  paginate?: boolean;
}

const r2 = (v: number) => Math.round(v * 100) / 100;

/** A box in render pixels → PDF points (rounded to 0.01 pt). */
function toPoints(box: number[], scale: number): number[] {
  return scale > 0 ? box.slice(0, 4).map((v) => r2(v / scale)) : [0, 0, 0, 0];
}

export function polygon(b: number[]): Polygon {
  const [x0, y0, x1, y1] = b as [number, number, number, number];
  return [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ];
}

function union(boxes: number[][]): number[] {
  return [
    Math.min(...boxes.map((b) => b[0]!)),
    Math.min(...boxes.map((b) => b[1]!)),
    Math.max(...boxes.map((b) => b[2]!)),
    Math.max(...boxes.map((b) => b[3]!)),
  ];
}

const isMath = (md: string) => md.split('\n').every((l) => /^\$\$[\s\S]*\$\$$/.test(l));

/** marker strips the bullet glyph off list items (ListItem replace_bullets). */
const stripBullet = (s: string) => s.replace(/^[•●○◦■▪▫–—\-*·→]\s+/u, '');

/** The block type of a page's block k: its class, or Equation for display math. */
export function blockType(p: PageResult, k: number): string {
  const b = p.blocks[k]!;
  if (b.markdown && isMath(b.markdown)) return 'Equation';
  return BLOCK_TYPES[b.label] ?? b.label.replace(/-/g, '');
}

/** marker's block id: /page/<page>/<BlockType>/<n>, n unique on the page. */
export const blockId = (page: number, type: string, n: number) => `/page/${page}/${type}/${n}`;

/** The Page block's id. The last part is the page index, as marker's chunk renderer reads it. */
export const pageId = (page: number) => blockId(page, 'Page', page);

/** A List-Group block's items: line indices and text (Indra's split, marker's bullet strip). */
function listItems(p: PageResult, k: number): { lines: number[]; text: string }[] {
  const b = p.blocks[k]!;
  const texts = b.markdown.split('\n');
  const groups: number[][] = [];
  for (const li of b.lineIdx) {
    if (!groups.length || isListItem(p.lines[li]!.text)) groups.push([li]);
    else groups[groups.length - 1]!.push(li);
  }
  // Indra makes the items from the same split; fall back to one item per markdown line.
  if (groups.length !== texts.length)
    return texts.map((t) => ({ lines: [], text: stripBullet(t) }));
  return texts.map((t, i) => ({ lines: groups[i]!, text: stripBullet(t) }));
}

/**
 * The name a Picture block has in the page markdown (`![](picture-<k>)`, k
 * counting the page's pictures in reading order).
 */
export function pictureName(p: PageResult, k: number): string {
  const m = /^!\[[^\]]*\]\(([^)\s]+)\)$/.exec(p.blocks[k]!.markdown.trim());
  if (m) return m[1]!;
  return `picture-${p.blocks.slice(0, k).filter((b) => b.label === 'Picture').length}`;
}

/** A leaf block's HTML (marker's tags; `<p block-type="…">` for paragraphs). */
function leafHtml(p: PageResult, k: number, type: string): string {
  const b = p.blocks[k]!;
  const md = b.markdown;
  // marker writes a picture as an image of the region; the lab has no pixels to
  // export, so the image is named as in the markdown.
  if (type === 'Picture')
    return `<p block-type="Picture"><img src="${escapeHtml(pictureName(p, k))}" alt="" /></p>`;
  if (!md) return ''; // dropped furniture (marker: ignore_for_output)
  switch (type) {
    case 'SectionHeader':
      return `<h${HEADING_LEVEL}>${escapeHtml(md.replace(/^#+ /, ''))}</h${HEADING_LEVEL}>`;
    case 'Equation':
      return (
        '<p block-type="Equation">' +
        md
          .split('\n')
          .map((l) => `<math display="block">${escapeHtml(l.slice(2, -2))}</math>`)
          .join('') +
        '</p>'
      );
    case 'Table': {
      const t = parseTable(md);
      if (!t) return `<p block-type="Table">${escapeHtml(md)}</p>`;
      return (t.title ? `<p block-type="Caption">${escapeHtml(t.title)}</p>` : '') + tableHtml(t);
    }
    case 'TableOfContents':
      return (
        '<nav block-type="TableOfContents">' +
        b.text
          .split('\n')
          .map((l) => `<p>${escapeHtml(l)}</p>`)
          .join('') +
        '</nav>'
      );
    case 'Form':
      return (
        '<div block-type="Form" class="form">' +
        b.text
          .split('\n')
          .map((l) => `<p>${escapeHtml(l)}</p>`)
          .join('') +
        '</div>'
      );
    case 'PageHeader':
      return `<header block-type="PageHeader">${escapeHtml(md)}</header>`;
    case 'PageFooter':
      return `<footer block-type="PageFooter">${escapeHtml(md)}</footer>`;
    default:
      return `<p block-type="${type}">${escapeHtml(md)}</p>`;
  }
}

const ref = (id: string) => `<content-ref src='${id}'></content-ref>`;

/**
 * marker's JSON block tree (JSONOutput) of the document: Page blocks with their
 * top-level blocks as children; ListGroup blocks hold ListItem children.
 * section_hierarchy is carried across pages in reading order.
 */
export function documentJson(doc: ExportDoc, opts: DatalabOptions = {}) {
  let hierarchy: Record<string, string> = {};
  const toc: { title: string; heading_level: number; page_id: number; polygon: Polygon }[] = [];
  const children = doc.pages.map((p): JsonBlock => {
    const s = p.size.renderScale;
    const pt = (b: number[]) => toPoints(b, s);
    let n = p.blocks.length; // ids for list items and lines follow the block indices
    const lineBlocks = (idx: number[]): JsonBlock[] =>
      idx.map((li) => {
        const l = p.lines[li]!;
        const bbox = pt(l.box);
        return {
          id: blockId(p.index, 'Line', n++),
          block_type: 'Line',
          html: escapeHtml(l.text),
          polygon: polygon(bbox),
          bbox,
          children: null,
          section_hierarchy: { ...hierarchy },
          images: {},
          confidence: l.conf,
        };
      });
    const blocks = p.blocks.map((b, k): JsonBlock => {
      const type = blockType(p, k);
      const id = blockId(p.index, type, k);
      const bbox = pt(b.bbox);
      if (type === 'SectionHeader' && b.markdown) {
        hierarchy = { [HEADING_LEVEL]: id };
        toc.push({
          title: b.markdown.replace(/^#+ /, ''),
          heading_level: HEADING_LEVEL,
          page_id: p.index,
          polygon: polygon(bbox),
        });
      }
      if (type === 'ListGroup' && b.markdown) {
        const items = listItems(p, k).map((it): JsonBlock => {
          const ib = it.lines.length ? pt(union(it.lines.map((li) => p.lines[li]!.box))) : bbox;
          return {
            id: blockId(p.index, 'ListItem', n++),
            block_type: 'ListItem',
            html: `<li block-type="ListItem">${escapeHtml(it.text)}</li>`,
            polygon: polygon(ib),
            bbox: ib,
            children: opts.lines ? lineBlocks(it.lines) : null,
            section_hierarchy: { ...hierarchy },
            images: {},
          };
        });
        return {
          id,
          block_type: type,
          html: `<p block-type='ListGroup'><ul>${items.map((c) => ref(c.id)).join('')}</ul></p>`,
          polygon: polygon(bbox),
          bbox,
          children: items,
          section_hierarchy: { ...hierarchy },
          images: null,
        };
      }
      return {
        id,
        block_type: type,
        html: leafHtml(p, k, type),
        polygon: polygon(bbox),
        bbox,
        children: opts.lines ? lineBlocks(b.lineIdx) : null,
        section_hierarchy: { ...hierarchy },
        images: {},
      };
    });
    const [w, h] = pageSizePt(p);
    const bbox = [0, 0, r2(w), r2(h)];
    return {
      id: pageId(p.index),
      block_type: 'Page',
      html: blocks.map((b) => ref(b.id)).join(''),
      polygon: polygon(bbox),
      bbox,
      children: blocks,
      section_hierarchy: { ...hierarchy },
      images: null,
    };
  });
  return {
    children,
    block_type: 'Document',
    metadata: {
      engine: doc.engine,
      table_of_contents: toc,
      page_stats: doc.pages.map((p, i) => pageStats(p, children[i]!)),
    },
  };
}

/** marker's page_stats entry, with Indra's page facts. */
function pageStats(p: PageResult, page: JsonBlock) {
  const counts = new Map<string, number>();
  for (const b of page.children ?? [])
    counts.set(b.block_type, (counts.get(b.block_type) ?? 0) + 1);
  return {
    page_id: p.index,
    text_extraction_method: p.source,
    // Counter.most_common(): by count, ties in first-seen order
    block_counts: [...counts].sort((a, b) => b[1] - a[1]),
    rotation: p.rotation,
    skew: p.skew,
    note: p.note,
    timings: p.timings,
  };
}

/** A block's HTML with its children's content-refs filled in (marker's splice). */
export function assembleHtml(b: JsonBlock, blockIds = false): string {
  let html = b.html;
  if (b.children && b.block_type !== 'Line')
    for (const c of b.children)
      if (c.block_type !== 'Line') {
        // A function, so `$` sequences in OCR text are not replacement patterns.
        const inner = assembleHtml(c, blockIds);
        html = html.replace(ref(c.id), () => inner);
      }
  if (blockIds && html) html = html.replace(/^<([a-z0-9]+)/, `<$1 data-block-id="${b.id}"`);
  return html;
}

/** marker's chunk output: the top-level blocks of every page, flat, in reading order. */
export function documentChunks(doc: ExportDoc, opts: DatalabOptions = {}) {
  const tree = documentJson(doc, opts);
  const blocks = tree.children.flatMap((page, i) =>
    (page.children ?? []).map((b) => ({
      id: b.id,
      block_type: b.block_type,
      html: assembleHtml(b),
      page: doc.pages[i]!.index,
      polygon: b.polygon,
      bbox: b.bbox,
      section_hierarchy: b.section_hierarchy,
      images: {},
    })),
  );
  const page_info = Object.fromEntries(
    tree.children.map((page, i) => [
      doc.pages[i]!.index,
      { bbox: page.bbox, polygon: page.polygon },
    ]),
  );
  return { blocks, page_info, metadata: tree.metadata };
}

/** marker's page delimiter for paginated markdown: {<page>} and 48 dashes. */
export const PAGE_SEPARATOR = '-'.repeat(48);

/**
 * The document's markdown: Indra's page markdown, pages joined by a blank line
 * (indra-ocr --format md). With paginate, marker's delimiter goes before each page.
 */
export function datalabMarkdown(doc: ExportDoc, opts: DatalabOptions = {}): string {
  if (!opts.paginate)
    return doc.pages
      .map((p) => p.markdown)
      .filter(Boolean)
      .join('\n\n');
  const out =
    '\n\n' +
    doc.pages
      .map((p) => `{${p.index}}${PAGE_SEPARATOR}` + (p.markdown ? '\n\n' + p.markdown : ''))
      .join('\n\n');
  return out.endsWith(PAGE_SEPARATOR) ? out + '\n\n' : out;
}

/**
 * A block with right-to-left text gets dir="auto" on its outermost tag, so a
 * browser lays out each Arabic or Hebrew paragraph right to left (the text is
 * stored in logical order). Other blocks keep marker's exact HTML.
 */
function withDirAuto(html: string): string {
  return html && hasRtl(html) ? html.replace(/^<([a-z0-9]+)/, '<$1 dir="auto"') : html;
}

const STYLE = `body{font:16px/1.5 system-ui,sans-serif;max-width:52rem;margin:2rem auto;padding:0 1rem;color:#1b1f2a}
.page{border-top:1px solid #d5d9e4;padding-top:1rem;margin-top:1rem}
table{border-collapse:collapse;margin:1rem 0}th,td{border:1px solid #b9bfcc;padding:.25rem .5rem;text-align:left}
p[block-type=Caption],p[block-type=Footnote]{font-size:.9em;color:#4a5164}
header,footer{font-size:.85em;color:#6a7184}math{display:block;font-family:monospace;white-space:pre-wrap}`;

/**
 * A standalone HTML document (marker's HTML renderer): every page's blocks in
 * reading order, each page in a `<div class="page" data-page-id="…">`.
 */
export function documentHtml(doc: ExportDoc, opts: DatalabOptions = {}): string {
  const tree = documentJson(doc, { ...opts, lines: false });
  const pages = tree.children.map((page, i) => {
    const body = (page.children ?? [])
      .map((b) => withDirAuto(assembleHtml(b, opts.blockIds)))
      .filter(Boolean)
      .join('\n');
    const idAttr = opts.blockIds ? ` data-block-id="${page.id}"` : '';
    return `<div class="page" data-page-id="${doc.pages[i]!.index}"${idAttr}>\n${body}\n</div>`;
  });
  return [
    '<!DOCTYPE html>',
    '<html>',
    '<head>',
    '<meta charset="utf-8" />',
    '<meta name="viewport" content="width=device-width, initial-scale=1" />',
    `<meta name="generator" content="${escapeHtml(doc.engine)}" />`,
    `<title>${escapeHtml(doc.file)}</title>`,
    `<style>${STYLE}</style>`,
    '</head>',
    '<body>',
    ...pages,
    '</body>',
    '</html>',
    '',
  ].join('\n');
}
