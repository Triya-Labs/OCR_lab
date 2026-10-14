// The 30-page document of the pool tests (stage S6), built at test time from
// fixture pages with our own PDFium WASM (nothing binary is committed). Every
// page is a fixture page, so its expected result is that fixture's golden page.
// Page 0 is the slowest scan: later pages finish first.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { Pdfium, type PdfDocument } from '../packages/pdfium/src/index';
import { FIXTURES, ROOT } from './helpers';

const DIGITAL: [string, number][] = [
  ['digital-article', 0],
  ['digital-two-column', 0],
  ['digital-two-column', 1],
  ['digital-tables', 0],
  ['multipage-mixed', 0],
  ['multipage-mixed', 2],
  ['digital-multiscript', 0],
  ['form', 0],
  ['math', 0],
];

export const LONG_PAGES: [string, number][] = [
  ['scan-tiny-text', 0],
  ...DIGITAL,
  ['multipage-mixed', 1],
  ...DIGITAL,
  ['scan-article', 0],
  ['hybrid-image-text', 0],
  ...DIGITAL.slice(0, 8),
];

/** Write the document under test-results/ and return its path. */
export async function buildLongDoc(): Promise<string> {
  const require = createRequire(join(ROOT, 'packages/pdfium/package.json'));
  const pdfium = await Pdfium.load(readFileSync(require.resolve('@embedpdf/pdfium/pdfium.wasm')));
  const docs = new Map<string, PdfDocument>();
  const open = (name: string) => {
    if (!docs.has(name)) docs.set(name, pdfium.open(readFileSync(join(FIXTURES, `${name}.pdf`))));
    return docs.get(name)!;
  };
  const bytes = pdfium.merge(LONG_PAGES.map(([name, index]) => ({ doc: open(name), index })));
  for (const d of docs.values()) d.close();
  const dir = join(ROOT, 'test-results');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, 'long-30.pdf');
  writeFileSync(path, bytes);
  return path;
}
