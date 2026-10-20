// What every exporter reads: a run's done pages in reading order, plus what
// produced them. One ExportDoc gives every format, so switching tabs or
// exporting never re-runs OCR.

import {
  donePages,
  type DocumentResult,
  type EngineOptions,
  type PageResult,
} from '@ocr-lab/engine-api';

export interface ExportDoc {
  /** The PDF's file name. */
  file: string;
  /** "indra-ocr@1.1.2+models-v1.1.0" */
  engine: string;
  options: EngineOptions;
  /** Done pages in the run's reading order (a page range keeps its order). */
  pages: PageResult[];
}

/** The pages of a run so far (in order, up to the first page not done yet). */
export function exportDoc(
  run: DocumentResult,
  file: string,
  engine: string,
  options: EngineOptions,
): ExportDoc {
  return { file, engine, options, pages: donePages(run) };
}

/** The PDF's name without its extension, for output file names. */
export const baseName = (file: string) => file.replace(/\.pdf$/i, '') || 'document';

/**
 * A page's size in PDF points as Indra read it: turned upright by `rotation`,
 * so a quarter turn swaps width and height.
 */
export function pageSizePt(p: PageResult): [number, number] {
  const { widthPt, heightPt } = p.size;
  return p.rotation % 180 ? [heightPt, widthPt] : [widthPt, heightPt];
}
