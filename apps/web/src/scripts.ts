// Indra OCR 1.1's model packs as the app names them: the core pack, the math
// pack, and one pack per script group (docs/indra-pwa/06-indra-1.1-upgrade.md).
// The script lists come from each recognizer's vocabulary in meta.json.

import { SCRIPT_GROUPS, type ScriptGroup } from '@ocr-lab/engine-api';
import { PACKS, packBytes } from '@ocr-lab/packs';

export const INDRA_CORE = 'indra-core@v1.1';
export const INDRA_MATH = 'indra-math@v1.1';

export interface ScriptPack {
  group: ScriptGroup;
  packId: string;
  /** Short name for the options bar and banners. */
  label: string;
  /** What the pack reads, for Settings and the About page. */
  languages: string;
  bytes: number;
}

const INFO: Record<ScriptGroup, { label: string; languages: string }> = {
  cjk: {
    label: 'Chinese, Japanese, Korean',
    languages:
      'Chinese (simplified and traditional), Japanese (kana and kanji, also in vertical columns), Korean (Hangul)',
  },
  rtl: {
    label: 'Arabic, Hebrew, Persian, Urdu',
    languages:
      'right-to-left scripts: Arabic, Persian, Urdu, Pashto, Kurdish (Arabic script) and Hebrew',
  },
  world: {
    label: 'Indic, Thai and other scripts',
    languages:
      'Devanagari, Bengali, Gurmukhi, Gujarati, Odia, Tamil, Telugu, Kannada, Malayalam, Sinhala, Thai, Lao, Khmer, Myanmar, Georgian, Armenian and Ethiopic',
  },
};

export const scriptPackId = (g: ScriptGroup) => `indra-${g}@v1.1`;

export const SCRIPT_PACKS: readonly ScriptPack[] = SCRIPT_GROUPS.map((group) => {
  const pack = PACKS.find((p) => p.id === scriptPackId(group));
  if (!pack) throw new Error(`no pack for script group ${group}`);
  return { group, packId: pack.id, bytes: packBytes(pack), ...INFO[group] };
});

/** What the core pack reads by itself. */
export const CORE_LANGUAGES =
  'Latin-script languages (English, French, German, Spanish, Vietnamese, ...), Cyrillic, Greek, and Devanagari and Bengali';

/** Which script packs are installed, in group order. */
export function installedScripts(complete: (packId: string) => boolean): ScriptGroup[] {
  return SCRIPT_PACKS.filter((s) => complete(s.packId)).map((s) => s.group);
}
