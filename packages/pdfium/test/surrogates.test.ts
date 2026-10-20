// Characters above U+FFFF in a text layer: FPDFText_GetUnicode returns UTF-16
// code units, so such a character takes two text-page indices (a surrogate
// pair), in PDFium WASM as in pypdfium2 (PDFium 156 both). indra-ocr 1.1's
// textlayer.code_point joins them. The PDF is written here: Helvetica with a
// ToUnicode map from byte codes to astral characters and lone surrogates.

import { describe, expect, it } from 'vitest';
import { loadPdfium } from './load';

/** code -> UTF-16BE hex of its ToUnicode string */
const MAP: Record<string, string> = {
  a: 'D835DC4E', // U+1D44E mathematical italic small a
  b: 'D835DC4F', // U+1D44F
  A: 'D835DC00', // U+1D400 mathematical bold capital A
  E: 'D83DDE00', // U+1F600 emoji
  G: 'D840DC00', // U+20000 CJK extension B
  L: 'D835', // a lone high surrogate
  M: 'DC00', // a lone low surrogate
};
for (const ch of 'xyz=+0123456789 ')
  MAP[ch] ??= ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0');

function astralPdf(lines: string[]): Uint8Array {
  const entries = Object.entries(MAP).sort(([a], [b]) => a.charCodeAt(0) - b.charCodeAt(0));
  const cmap =
    '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n' +
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n' +
    '/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n' +
    '1 begincodespacerange\n<00> <FF>\nendcodespacerange\n' +
    `${entries.length} beginbfchar\n` +
    entries
      .map(([k, v]) => `<${k.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}> <${v}>\n`)
      .join('') +
    'endbfchar\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n';
  let content = 'BT /F1 14 Tf\n';
  lines.forEach((ln, i) => (content += `1 0 0 1 72 ${720 - 24 * i} Tm (${ln}) Tj\n`));
  content += 'ET\n';
  const stream = (s: string) => `<< /Length ${s.length} >>\nstream\n${s}\nendstream`;
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding /ToUnicode 6 0 R >>',
    stream(content),
    stream(cmap),
  ];
  let pdf = '%PDF-1.7\n';
  const offs: number[] = [];
  objs.forEach((o, i) => {
    offs.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offs) pdf += `${String(off).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}

describe('characters above U+FFFF', () => {
  it('come as surrogate pairs, one text-page index per code unit (as in pypdfium2)', async () => {
    const pdfium = await loadPdfium();
    const doc = pdfium.open(astralPdf(['x = a + b', 'A + E = G 12', 'L M x']));
    try {
      const tp = doc.page(0).textPage();
      const units: number[] = [];
      for (let i = 0; i < tp.count(); i++) units.push(tp.unicode(i));
      // pypdfium2 5.14.0 (PDFium 156) on the same PDF: FPDFText_GetUnicode per index
      // prettier-ignore
      expect(units).toEqual([
        0x78, 0x20, 0x3d, 0x20, 0xd835, 0xdc4e, 0x20, 0x2b, 0x20, 0xd835, 0xdc4f, 0xd, 0xa,
        0xd835, 0xdc00, 0x20, 0x2b, 0x20, 0xd83d, 0xde00, 0x20, 0x3d, 0x20, 0xd840, 0xdc00, 0x20,
        0x31, 0x32, 0xd, 0xa, 0xd835, 0x20, 0xdc00, 0x20, 0x78,
      ]);
      // both halves of a pair carry the character's box
      expect(tp.charBox(4)).toEqual(tp.charBox(5));
      expect(tp.charBox(4)![1]).toBeGreaterThan(tp.charBox(4)![0]);
    } finally {
      doc.close();
    }
  });
});
