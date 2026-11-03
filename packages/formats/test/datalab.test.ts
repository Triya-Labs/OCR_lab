// The Datalab formats: the recorded runs still equal the Python reference, the
// JSON and chunk outputs have the shape of a real marker output
// (tools/fixtures/datalab-samples), and snapshots pin every format on a fixture.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { documentMarkdown, type DocumentResult } from '@ocr-lab/engine-api';
import { goldenPages, REPO } from '@ocr-lab/golden';
import {
  assembleHtml,
  datalabMarkdown,
  documentChunks,
  documentHtml,
  documentJson,
  PAGE_SEPARATOR,
  unescapeHtml,
  type JsonBlock,
} from '../src';
import { RESULT_CASES } from './cases';
import { page, recorded, synthetic } from './helpers';

const SHAPE = JSON.parse(
  readFileSync(join(REPO, 'tools/fixtures/datalab-samples/marker-json-shape.json'), 'utf8'),
) as {
  document_model_keys: string[];
  blocks: Record<string, { keys: string[]; html: string | null; id: string }>;
  chunk: { keys: string[]; block_keys: string[]; page_info_keys: string[] };
};

/** HTML with its text (and inline markup) replaced by "…", as make_shape.py templates the sample. */
const template = (html: string) =>
  html
    .replace(/<\/?(?:i|b|a|sup|sub|span)\b[^>]*>/g, '…')
    .replace(/<math([^>]*)>[\s\S]*?<\/math>/g, '<math$1>…</math>')
    .replace(/>[^<]+</g, '>…<')
    .replace(/(…)+/g, '…');

function* walk(b: JsonBlock): Generator<JsonBlock> {
  yield b;
  for (const c of b.children ?? []) yield* walk(c);
}

describe('recorded runs', () => {
  it.each(RESULT_CASES)('%s (%s) still equals the golden pages', (fixture, config) => {
    const doc = recorded(fixture, config);
    const golden = goldenPages(fixture, config);
    expect(doc.pages).toHaveLength(golden.length);
    doc.pages.forEach((p, i) => {
      const g = golden[i]!.final as { markdown: string; lines: { box: number[]; text: string }[] };
      expect(p.markdown).toBe(g.markdown ?? '');
      expect(p.lines.map((l) => [l.box, l.text])).toEqual(g.lines.map((l) => [l.box, l.text]));
    });
  });
});

describe('markdown', () => {
  const doc = recorded('multipage-mixed');

  it('without paginate is indra-ocr --format md', () => {
    const run: DocumentResult = {
      pageCount: 3,
      pages: doc.pages,
      done: 3,
      inOrder: 3,
      cancelled: false,
      ms: 0,
    };
    expect(datalabMarkdown(doc)).toBe(documentMarkdown(run));
  });

  it("with paginate puts marker's delimiter before each page", () => {
    const md = datalabMarkdown(doc, { paginate: true });
    const parts = md.split(/\n\n\{(\d+)\}-{48}\n\n/);
    expect(parts[0]).toBe('');
    expect(parts.filter((_, i) => i % 2 === 1)).toEqual(['0', '1', '2']);
    expect(parts.filter((_, i) => i > 0 && i % 2 === 0)).toEqual(doc.pages.map((p) => p.markdown));
  });

  it('with paginate keeps an empty page as a bare delimiter', () => {
    const d = synthetic([page(4, []), page(5, [{ text: 'b', markdown: 'b' }]), page(6, [])]);
    expect(datalabMarkdown(d, { paginate: true })).toBe(
      `\n\n{4}${PAGE_SEPARATOR}\n\n{5}${PAGE_SEPARATOR}\n\nb\n\n{6}${PAGE_SEPARATOR}\n\n`,
    );
  });
});

describe('JSON block tree', () => {
  it.each(RESULT_CASES)('%s (%s): marker keys, ids and HTML shapes', (fixture, config) => {
    const doc = recorded(fixture, config);
    const tree = documentJson(doc);
    expect(Object.keys(tree)).toEqual(SHAPE.document_model_keys);
    expect(tree.block_type).toBe('Document');
    expect(tree.children).toHaveLength(doc.pages.length);
    for (const pg of tree.children)
      for (const b of walk(pg)) {
        const shape = SHAPE.blocks[b.block_type];
        expect(Object.keys(b)).toEqual(
          shape?.keys ?? SHAPE.blocks.Text!.keys, // TableOfContents, Form: not in the sample
        );
        expect(b.id).toMatch(/^\/page\/\d+\/[A-Za-z]+\/\d+$/);
        expect(b.polygon).toEqual([
          [b.bbox[0], b.bbox[1]],
          [b.bbox[2], b.bbox[1]],
          [b.bbox[2], b.bbox[3]],
          [b.bbox[0], b.bbox[3]],
        ]);
        if (!b.html || !shape?.html) continue;
        // The sample's SectionHeader is level 1; Indra's one heading class is level 2.
        const want = template(shape.html.replace(/<(\/?)h1>/g, '<$1h2>'));
        if (['Text', 'SectionHeader', 'ListItem'].includes(b.block_type))
          expect(template(b.html)).toBe(want);
        if (b.block_type === 'Table')
          expect(template(b.html)).toMatch(
            /^<table><tbody>(<tr>(<t[hd]( colspan="\d+")?>…?<\/t[hd]>)+<\/tr>)+<\/tbody><\/table>$/,
          );
        if (b.block_type === 'ListGroup')
          expect(b.html).toMatch(
            /^<p block-type='ListGroup'><ul>(<content-ref src='[^']+'><\/content-ref>)+<\/ul><\/p>$/,
          );
      }
  });

  it('places blocks in PDF points inside the page as Indra read it', () => {
    for (const [fixture, config] of RESULT_CASES) {
      const doc = recorded(fixture, config);
      documentJson(doc).children.forEach((pg, i) => {
        const p = doc.pages[i]!;
        const [w, h] =
          p.rotation % 180 ? [p.size.heightPt, p.size.widthPt] : [p.size.widthPt, p.size.heightPt];
        expect(pg.bbox).toEqual([0, 0, Math.round(w * 100) / 100, Math.round(h * 100) / 100]);
        for (const b of pg.children!) {
          expect(b.bbox[0]).toBeGreaterThanOrEqual(-1);
          expect(b.bbox[1]).toBeGreaterThanOrEqual(-1);
          expect(b.bbox[2]).toBeLessThanOrEqual(pg.bbox[2]! + 1);
          expect(b.bbox[3]).toBeLessThanOrEqual(pg.bbox[3]! + 1);
        }
      });
    }
    // The landscape scan of a portrait page is read turned: a portrait page.
    const rot = documentJson(recorded('scan-rot90')).children[0]!;
    expect(rot.bbox).toEqual([0, 0, 612, 792]);
  });

  it('says what the markdown says (block by block, text unescaped)', () => {
    const doc = recorded('multipage-mixed');
    const tree = documentJson(doc);
    tree.children.forEach((pg, i) => {
      const p = doc.pages[i]!;
      pg.children!.forEach((b, k) => {
        const md = p.blocks[k]!.markdown;
        const text = unescapeHtml(assembleHtml(b).replace(/<[^>]+>/g, ' '))
          .replace(/\s+/g, ' ')
          .trim();
        const want = md
          .replace(/^## /, '')
          .replace(/<[^>]+>/g, ' ')
          .replace(/^[•\-] /gm, '');
        expect(text).toBe(unescapeHtml(want).replace(/\s+/g, ' ').trim());
      });
    });
  });

  it('carries the section hierarchy across pages, and lists headings as the table of contents', () => {
    const doc = recorded('multipage-mixed');
    const tree = documentJson(doc);
    let last: string | null = null;
    for (const pg of tree.children)
      for (const b of pg.children!) {
        if (b.block_type === 'SectionHeader') last = b.id;
        expect(b.section_hierarchy).toEqual(last ? { 2: last } : {});
      }
    // The last page opens with blocks under a heading from an earlier page.
    expect(tree.children[2]!.children![0]!.section_hierarchy['2']).toMatch(/^\/page\/[01]\//);
    const toc = tree.metadata.table_of_contents;
    expect(toc.map((t) => t.title)).toEqual(
      doc.pages.flatMap((p) =>
        p.blocks.filter((b) => b.label === 'Section-Header').map((b) => b.markdown.slice(3)),
      ),
    );
  });

  it('keeps dropped furniture as empty blocks, and shows it with the furniture option', () => {
    const off = documentJson(recorded('multipage-mixed')).children[0]!.children!;
    const hdr = off.filter((b) => b.block_type === 'PageHeader');
    expect(hdr.length).toBeGreaterThan(0);
    for (const b of hdr) expect(b.html).toBe('');
    const on = documentJson(recorded('digital-two-column', 'auto-furniture')).children[0]!
      .children!;
    expect(on.find((b) => b.block_type === 'PageHeader')!.html).toMatch(
      /^<header block-type="PageHeader">.+<\/header>$/,
    );
  });

  it('splits lists into items with their own boxes; lines carry confidence when asked', () => {
    const doc = recorded('multipage-mixed');
    const tree = documentJson(doc, { lines: true });
    const lists = tree.children[0]!.children!.filter((b) => b.block_type === 'ListGroup');
    expect(lists).toHaveLength(2);
    expect(lists[1]!.children!.map((c) => c.html)).toEqual([
      '<li block-type="ListItem">1. Calibrate each sensor against formazin standards.</li>',
      '<li block-type="ListItem">2. Record depth along fixed transects at spring tide.</li>',
      expect.stringMatching(/^<li block-type="ListItem">3\. Sieve/),
    ]);
    const ids = new Set<string>();
    for (const pg of tree.children)
      for (const b of walk(pg)) {
        expect(ids.has(b.id)).toBe(false);
        ids.add(b.id);
        if (b.block_type === 'Line') {
          expect(b.confidence).toBeGreaterThan(0);
          expect(b.children).toBeNull();
        }
      }
    const p0 = doc.pages[0]!;
    const lines = [...walk(tree.children[0]!)].filter((b) => b.block_type === 'Line');
    expect(lines).toHaveLength(p0.blocks.reduce((n, b) => n + b.lineIdx.length, 0));
  });

  it('writes math, contents and forms; escapes OCR text', () => {
    const doc = synthetic([
      page(0, [
        { label: 'Text', text: 'a\nb', markdown: '$$x^2$$\n$$y<1$$' },
        {
          label: 'Table-Of-Contents',
          text: '1 Intro 3\n2 Methods 5',
          markdown: '1 Intro 3 2 Methods 5',
        },
        { label: 'Form', text: 'Name: ____', markdown: 'Name: ____' },
        {
          label: 'Text',
          text: '<script>alert(1)</script> & "q"',
          markdown: '<script>alert(1)</script> & "q"',
        },
      ]),
    ]);
    const blocks = documentJson(doc).children[0]!.children!;
    expect(blocks.map((b) => b.block_type)).toEqual([
      'Equation',
      'TableOfContents',
      'Form',
      'Text',
    ]);
    expect(blocks[0]!.html).toBe(
      '<p block-type="Equation"><math display="block">x^2</math><math display="block">y&lt;1</math></p>',
    );
    expect(blocks[1]!.html).toBe(
      '<nav block-type="TableOfContents"><p>1 Intro 3</p><p>2 Methods 5</p></nav>',
    );
    expect(blocks[2]!.html).toBe('<div block-type="Form" class="form"><p>Name: ____</p></div>');
    expect(blocks[3]!.html).toBe(
      '<p block-type="Text">&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;q&quot;</p>',
    );
    expect(documentHtml(doc)).not.toContain('<script>');
  });
});

describe('chunks', () => {
  it.each(RESULT_CASES)(
    '%s (%s): the top-level blocks, flat, with page info',
    (fixture, config) => {
      const doc = recorded(fixture, config);
      const tree = documentJson(doc);
      const ch = documentChunks(doc);
      expect(Object.keys(ch)).toEqual(SHAPE.chunk.keys);
      expect(ch.blocks).toHaveLength(tree.children.reduce((n, p) => n + p.children!.length, 0));
      for (const b of ch.blocks) {
        expect(Object.keys(b)).toEqual(SHAPE.chunk.block_keys);
        expect(b.html).not.toContain('content-ref');
      }
      expect(Object.keys(ch.page_info).map(Number)).toEqual(doc.pages.map((p) => p.index));
      for (const v of Object.values(ch.page_info))
        expect(Object.keys(v)).toEqual(SHAPE.chunk.page_info_keys);
    },
  );

  it('assembles list items into their group', () => {
    const ch = documentChunks(recorded('multipage-mixed'));
    const list = ch.blocks.find((b) => b.block_type === 'ListGroup')!;
    expect(list.html).toMatch(
      /^<p block-type='ListGroup'><ul>(<li block-type="ListItem">[^<]+<\/li>){3}<\/ul><\/p>$/,
    );
    expect(list.page).toBe(0);
  });
});

describe('HTML', () => {
  it('is one standalone document, one div per page, block ids on request', () => {
    const doc = recorded('multipage-mixed');
    const html = documentHtml(doc, { blockIds: true });
    expect(html.startsWith('<!DOCTYPE html>\n<html>\n<head>\n<meta charset="utf-8" />')).toBe(true);
    expect(html.match(/<div class="page" data-page-id="\d+"/g)).toHaveLength(3);
    const tree = documentJson(doc);
    for (const pg of tree.children)
      for (const b of pg.children!) if (b.html) expect(html).toContain(`data-block-id="${b.id}"`);
    expect(documentHtml(doc)).not.toContain('data-block-id');
  });

  it('splices children literally: `$` in OCR text is not a replacement pattern', () => {
    const leaf = (id: string, html: string) => ({
      id,
      block_type: 'ListItem',
      html,
      polygon: [] as never,
      bbox: [],
      children: null,
      section_hierarchy: {},
      images: null,
    });
    const items = ["<li>Revenue ($'000)</li>", '<li>a $& b $` c $$ d</li>'];
    const group = {
      ...leaf('/page/0/ListGroup/0', ''),
      block_type: 'ListGroup',
      html:
        "<p><ul><content-ref src='/page/0/ListItem/1'></content-ref>" +
        "<content-ref src='/page/0/ListItem/2'></content-ref></ul></p>",
      children: [leaf('/page/0/ListItem/1', items[0]!), leaf('/page/0/ListItem/2', items[1]!)],
    };
    expect(assembleHtml(group)).toBe(`<p><ul>${items[0]}${items[1]}</ul></p>`);
  });
});

describe('Picture blocks and right-to-left text', () => {
  // A figure region between two paragraphs, as indra-ocr 1.1 slots it into the markdown.
  const pic = (index: number) =>
    page(index, [
      { text: 'Before the figure', markdown: 'Before the figure' },
      { label: 'Picture', text: '', markdown: '![](picture-0)', lineIdx: [] },
      { text: 'After', markdown: 'After' },
      { label: 'Picture', text: '', markdown: '', lineIdx: [] },
    ]);

  it('are marker Picture blocks named as in the markdown', () => {
    const doc = synthetic([pic(0)]);
    expect(datalabMarkdown(doc)).toBe('Before the figure\n\n![](picture-0)\n\nAfter');
    const blocks = documentJson(doc, { lines: true }).children[0]!.children!;
    expect(blocks.map((b) => b.block_type)).toEqual(['Text', 'Picture', 'Text', 'Picture']);
    expect(blocks[1]!.id).toBe('/page/0/Picture/1');
    expect(blocks[1]!.html).toBe('<p block-type="Picture"><img src="picture-0" alt="" /></p>');
    // A picture without its markdown part is named by its place among the page's pictures.
    expect(blocks[3]!.html).toContain('src="picture-1"');
    expect(blocks[1]!.children).toEqual([]); // no lines
    expect(Object.keys(blocks[1]!)).toEqual(SHAPE.blocks.Figure!.keys);
    const chunks = documentChunks(doc).blocks;
    expect(chunks.map((c) => c.block_type)).toContain('Picture');
    expect(documentHtml(doc)).toContain('<img src="picture-0" alt="" />');
  });

  it('gives blocks with Arabic or Hebrew dir="auto" in the HTML document only', () => {
    const doc = synthetic([
      page(0, [
        { text: 'مرحبا بالعالم', markdown: 'مرحبا بالعالم' },
        { text: 'Latin', markdown: 'Latin' },
      ]),
    ]);
    const html = documentHtml(doc);
    expect(html).toContain('<p dir="auto" block-type="Text">مرحبا بالعالم</p>');
    expect(html).toContain('<p block-type="Text">Latin</p>');
    expect(documentJson(doc).children[0]!.children![0]!.html).toBe(
      '<p block-type="Text">مرحبا بالعالم</p>',
    );
  });
});

describe('snapshots', () => {
  const doc = recorded('multipage-mixed');
  const dir = join(REPO, 'packages/formats/test/__snapshots__');
  it('multipage-mixed in every Datalab format', async () => {
    await expect(datalabMarkdown(doc, { paginate: true })).toMatchFileSnapshot(
      join(dir, 'multipage-mixed.paginated.md'),
    );
    await expect(documentHtml(doc)).toMatchFileSnapshot(join(dir, 'multipage-mixed.html'));
    await expect(JSON.stringify(documentJson(doc), null, 1) + '\n').toMatchFileSnapshot(
      join(dir, 'multipage-mixed.json'),
    );
    await expect(JSON.stringify(documentChunks(doc), null, 1) + '\n').toMatchFileSnapshot(
      join(dir, 'multipage-mixed.chunks.json'),
    );
  });
});
