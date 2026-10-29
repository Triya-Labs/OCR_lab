// The conversion options a user chooses in the toolbar (the engine and its
// languages are settings: they are remembered).

import type { EngineOptions, ScriptGroup } from '@ocr-lab/engine-api';

export type UiOptions = Pick<EngineOptions, 'mode' | 'dpi' | 'math' | 'furniture' | 'imageOcr'> & {
  /**
   * Indra's script recognizers to use when their pack is installed (all by
   * default, as indra-ocr uses every recognizer it has downloaded).
   */
  scripts: Record<ScriptGroup, boolean>;
  /** "1-3, 5" (1-based); empty for every page. */
  pages: string;
};

export const DEFAULT_UI_OPTIONS: UiOptions = {
  mode: 'auto',
  dpi: 200,
  scripts: { cjk: true, rtl: true, world: true },
  math: false,
  furniture: false,
  imageOcr: true,
  pages: '',
};

/** The script groups a run uses: chosen and installed. */
export const runScripts = (o: UiOptions, installed: readonly ScriptGroup[]): ScriptGroup[] =>
  installed.filter((g) => o.scripts[g]);

export const PDF_ACCEPT = 'application/pdf,.pdf';

export const isPdf = (f: File) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name);

/** Render quality, in plain words. */
export const QUALITY: { dpi: number; label: string; hint: string }[] = [
  { dpi: 150, label: 'Fast', hint: 'Good for clean, large print' },
  { dpi: 200, label: 'Standard', hint: 'Recommended for most documents' },
  { dpi: 300, label: 'High', hint: 'Small print and dense pages; slower' },
];
