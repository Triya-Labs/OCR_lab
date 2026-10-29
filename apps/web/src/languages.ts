// Tesseract's language packs (tessdata_best, integerized, from @tesseract.js-data):
// English is part of the Tesseract starter set, the others are optional packs.
// Tesseract reads the languages it is told to; Indra picks scripts by itself
// (scripts.ts).

import { PACKS, packBytes } from '@ocr-lab/packs';

export interface TessLanguage {
  /** traineddata name, as tesseract.js takes it ('eng', 'chi_sim'). */
  code: string;
  label: string;
  packId: string;
  bytes: number;
}

const LABELS: [string, string][] = [
  ['eng', 'English'],
  ['hin', 'Hindi'],
  ['spa', 'Spanish'],
  ['fra', 'French'],
  ['ara', 'Arabic'],
  ['chi_sim', 'Chinese (simplified)'],
];

export const TESS_LANGUAGES: readonly TessLanguage[] = LABELS.map(([code, label]) => {
  const pack = PACKS.find((p) => p.id === `tess-${code}@4.0.0`);
  if (!pack) throw new Error(`no pack for Tesseract language ${code}`);
  return { code, label, packId: pack.id, bytes: packBytes(pack) };
});

/** The languages a run reads: chosen and installed, English when none is. */
export function runLanguages(chosen: readonly string[], installed: (id: string) => boolean) {
  const ok = TESS_LANGUAGES.filter((l) => chosen.includes(l.code) && installed(l.packId));
  return ok.length ? ok.map((l) => l.code) : ['eng'];
}
