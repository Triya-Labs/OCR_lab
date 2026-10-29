// What each engine needs before it reads an English document: the starter set,
// downloaded once (automatically when a PDF is opened) and kept offline. More
// languages are optional packs (Settings → Languages).

import type { EngineId } from '@ocr-lab/engine-api';
import { PACKS, packBytes, type Pack } from '@ocr-lab/packs';
import { INDRA_CORE } from './scripts';
import { RUNTIME_ORT, RUNTIME_PDFIUM, RUNTIME_TESSERACT, TESSDATA_ENG } from './runtime/pack-files';

const pack = (id: string) => PACKS.find((p) => p.id === id)!;

/** PDFium: needed to show any PDF, whichever engine reads it. */
export const VIEWER: readonly Pack[] = [pack(RUNTIME_PDFIUM)];

export const STARTER: Record<EngineId, readonly Pack[]> = {
  indra: [pack(RUNTIME_PDFIUM), pack(RUNTIME_ORT), pack(INDRA_CORE)],
  tesseract: [pack(RUNTIME_PDFIUM), pack(RUNTIME_TESSERACT), pack(TESSDATA_ENG)],
};

export const ENGINES: Record<EngineId, { name: string; blurb: string }> = {
  indra: {
    name: 'Indra OCR',
    blurb: 'Recommended. Keeps headings, lists and tables; reads 90+ languages and math.',
  },
  tesseract: {
    name: 'Tesseract',
    blurb: 'The classic open-source OCR. Plain paragraphs, no table detection; small download.',
  },
};

export const starterBytes = (e: EngineId, complete: (id: string) => boolean) =>
  STARTER[e].filter((p) => !complete(p.id)).reduce((s, p) => s + packBytes(p), 0);
