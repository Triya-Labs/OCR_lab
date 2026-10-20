// The searchable PDF on the fixtures: PDFium (and pdftotext where installed)
// reads every OCR line back from inside its box, in every script; text pages
// stay untouched; hybrid pages only get the lines their text layer lacks; the
// page still renders exactly as before.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import type { PageResult } from '@ocr-lab/engine-api';
import { fixtureBytes, fixtures, sha256 } from '@ocr-lab/golden';
import { Pdfium, type PdfDocument } from '@ocr-lab/pdfium';
import { glyphlessFont } from '../src/glyphless';
import { drawnText, needsLayer, searchablePdf, unturn } from '../src/searchable';
import { RESULT_CASES } from './cases';
import { page as synthPage, recorded } from './helpers';

const require = createRequire(import.meta.url);
let pdfium: Pdfium;
beforeAll(async () => {
  const fromPdfium = createRequire(require.resolve('@ocr-lab/pdfium'));
  pdfium = await Pdfium.load(readFileSync(fromPdfium.resolve('@embedpdf/pdfium/pdfium.wasm')));
});

// PDFium drops a line-end hyphen when it extracts text (a soft break).
const squash = (s: string) => s.replace(/-$/, '').replace(/\s+/g, '');

function open(fixture: string, bytes = fixtureBytes(fixture)): PdfDocument {
  const fx = fixtures().find((f) => f.name === fixture)!;
  return pdfium.open(bytes, fx.password ?? null);
}

function pageText(doc: PdfDocument, i: number): string {
  const page = doc.page(i);
  const tp = page.textPage();
  try {
    let s = '';
    for (let k = 0; k < tp.count(); k++) s += String.fromCodePoint(tp.unicode(k));
    return s;
  } finally {
    page.close();
  }
}

/** A line's box in page points: its corners mapped one by one (the writer maps a matrix). */
function lineRect(
  doc: PdfDocument,
  p: PageResult,
  box: number[],
): [number, number, number, number] {
  const page = doc.page(p.index);
  try {
    const [W, H] = page.size();
    const s = p.size.renderScale;
    const w = Math.ceil(W * s);
    const h = Math.ceil(H * s);
    const [x0, y0, x1, y1] = box as [number, number, number, number];
    const m = page.deviceToPageMatrix(w, h);
    const corners = [
      unturn(x0, y0, p.rotation / 90, w, h),
      unturn(x1, y1, p.rotation / 90, w, h),
    ].map(([x, y]) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]] as const);
    const xs = corners.map((c) => c[0]);
    const ys = corners.map((c) => c[1]);
    return [Math.min(...xs), Math.max(...ys), Math.max(...xs), Math.min(...ys)];
  } finally {
    page.close();
  }
}

function render(doc: PdfDocument, i: number): string {
  const page = doc.page(i);
  try {
    return sha256(page.renderGray(1).data);
  } finally {
    page.close();
  }
}

describe('glyph-less font', () => {
  it('maps every character used to its own glyph (BMP and beyond)', () => {
    const ttf = glyphlessFont(['ab', 'Ω中😀', 'a']);
    const view = new DataView(ttf.buffer);
    const tables = new Map<string, number>();
    for (let i = 0; i < view.getUint16(4); i++) {
      const at = 12 + 16 * i;
      tables.set(String.fromCharCode(...ttf.slice(at, at + 4)), view.getUint32(at + 8));
    }
    expect([...tables.keys()]).toEqual([
      'OS/2',
      'cmap',
      'glyf',
      'head',
      'hhea',
      'hmtx',
      'loca',
      'maxp',
      'name',
      'post',
    ]);
    expect(view.getUint16(tables.get('maxp')! + 4)).toBe(7); // .notdef + space a b Ω 中 😀
    // The format 12 subtable: one group per run of consecutive code points.
    const cmap = tables.get('cmap')!;
    const f12 = cmap + view.getUint32(cmap + 4 + 8 + 4);
    expect(view.getUint16(f12)).toBe(12);
    const groups = Array.from({ length: view.getUint32(f12 + 12) }, (_, g) =>
      [0, 4, 8].map((o) => view.getUint32(f12 + 16 + 12 * g + o)),
    );
    expect(groups).toEqual([
      [0x20, 0x20, 1],
      [0x61, 0x62, 2],
      [0x3a9, 0x3a9, 4],
      [0x4e2d, 0x4e2d, 5],
      [0x1f600, 0x1f600, 6],
    ]);
    // The whole-font checksum is the magic number.
    let sum = 0;
    for (let i = 0; i < ttf.length; i += 4) sum = (sum + view.getUint32(i)) >>> 0;
    expect(sum).toBe(0xb1b0afba);
  });
});

describe('searchable PDF', () => {
  it.each(RESULT_CASES)(
    '%s (%s): OCR lines found in their boxes; other pages untouched',
    (fixture, config) => {
      const run = recorded(fixture, config);
      const before = open(fixture);
      const renders = run.pages.map((p) => render(before, p.index));
      const texts = run.pages.map((p) => pageText(before, p.index));
      const { pdf, stats } = searchablePdf(before, run.pages);
      before.close();
      const after = open(fixture, pdf);
      try {
        expect(after.pageCount).toBe(fixtures().find((f) => f.name === fixture)!.pages);
        let lines = 0;
        run.pages.forEach((p, i) => {
          // Invisible text: the page looks exactly as it did.
          expect(render(after, p.index), `page ${p.index} render`).toBe(renders[i]);
          const text = pageText(after, p.index);
          if (!needsLayer(p)) {
            expect(text).toBe(texts[i]);
            return;
          }
          const page = after.page(p.index);
          const tp = page.textPage();
          try {
            for (const l of p.lines) {
              if (!l.text.trim()) continue;
              const [left, top, right, bottom] = lineRect(after, p, l.box);
              const inBox = tp.boundedText(left - 1, top + 1, right + 1, bottom - 1);
              if (p.source === 'hybrid' && squash(texts[i]!).includes(squash(l.text))) continue;
              expect(squash(inBox), `"${l.text}"`).toContain(squash(l.text));
              lines++;
            }
          } finally {
            page.close();
          }
        });
        expect(stats.lines).toBe(lines);
      } finally {
        after.close();
      }
    },
  );

  it('adds only the OCR lines of a hybrid page', () => {
    const run = recorded('hybrid-image-text');
    const doc = open('hybrid-image-text');
    const { stats } = searchablePdf(doc, run.pages);
    doc.close();
    expect(stats).toEqual({ pages: 1, lines: 3, covered: 10 });
  });

  it('leaves a PDF read from its text layer as it was', () => {
    const doc = open('digital-two-column');
    const { pdf, stats } = searchablePdf(
      doc,
      recorded('digital-two-column', 'auto-furniture').pages,
    );
    doc.close();
    expect(stats).toEqual({ pages: 0, lines: 0, covered: 0 });
    expect(pdf.length).toBeGreaterThan(0);
  });
});

describe('searchable PDF: right-to-left and vertical lines', () => {
  /** An OCR page of scan-article with these lines (render pixels at scale 2). */
  function run(lines: { box: number[]; text: string }[], vertical = false): PageResult {
    const doc = open('scan-article');
    const pg = doc.page(0);
    const [widthPt, heightPt] = pg.size();
    pg.close();
    doc.close();
    return synthPage(0, [], {
      size: { widthPt, heightPt, renderScale: 2 },
      vertical,
      lines: lines.map((l) => ({ ...l, conf: 0.9 })),
    });
  }

  function readBack(p: PageResult): string[] {
    const doc = open('scan-article');
    const { pdf, stats } = searchablePdf(doc, [p]);
    doc.close();
    expect(stats.lines).toBe(p.lines.length);
    const after = open('scan-article', pdf);
    try {
      return p.lines.map((l) => {
        const [left, top, right, bottom] = lineRect(after, p, l.box);
        const pg = after.page(0);
        const tp = pg.textPage();
        try {
          return tp.boundedText(left - 1, top + 1, right + 1, bottom - 1);
        } finally {
          pg.close();
        }
      });
    } finally {
      after.close();
    }
  }

  it('writes RTL lines in visual order; PDFium reads them back in logical order', () => {
    const texts = [
      'مرحبا بالعالم',
      'السعر 120 دينار (تقريبا)',
      'שלום עולם',
      'abc عربي def',
      'Plain Latin line',
    ];
    expect(drawnText('abc')).toBe('abc');
    expect(drawnText('שלום')).toBe('םולש');
    const p = run(texts.map((text, k) => ({ box: [100, 100 + 60 * k, 900, 140 + 60 * k], text })));
    expect(readBack(p).map(squash)).toEqual(texts.map(squash));
  });

  it('runs the text of a vertical page down each column', () => {
    const texts = ['縦書きの文章です', '二行目の列'];
    // Columns right to left, as vertical Japanese reads: tall, narrow boxes.
    const p = run(
      texts.map((text, k) => ({
        box: [700 - 60 * k, 100, 740 - 60 * k, 100 + 50 * text.length],
        text,
      })),
      true,
    );
    expect(readBack(p).map(squash)).toEqual(texts);
  });
});

let pdftotext = false;
try {
  execFileSync('pdftotext', ['-v'], { stdio: 'ignore' });
  pdftotext = true;
} catch {
  // not installed (CI): PDFium's own extraction is checked above
}

describe.skipIf(!pdftotext)('pdftotext reads the layer', () => {
  it('recovers every OCR line, in every script', () => {
    const dir = mkdtempSync(join(tmpdir(), 'searchable-'));
    try {
      for (const fixture of ['scan-multiscript', 'scan-rot90', 'multipage-mixed']) {
        const run = recorded(fixture);
        const doc = open(fixture);
        const { pdf } = searchablePdf(doc, run.pages);
        doc.close();
        writeFileSync(join(dir, 'out.pdf'), pdf);
        const text = squash(
          execFileSync('pdftotext', ['-raw', join(dir, 'out.pdf'), '-'], { encoding: 'utf8' }),
        );
        for (const p of run.pages.filter(needsLayer))
          for (const l of p.lines)
            expect(text, `${fixture}: "${l.text}"`).toContain(squash(l.text));
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
