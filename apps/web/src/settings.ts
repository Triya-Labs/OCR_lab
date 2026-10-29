// User settings kept in this browser (localStorage). Nothing here is a document
// or a result; history, when enabled, lives in IndexedDB (history.ts).

import { useSyncExternalStore } from 'react';
import type { EngineId } from '@ocr-lab/engine-api';

export type Theme = 'light' | 'dark' | 'system';

export interface Settings {
  /** Colour theme (light by default). */
  theme: Theme;
  /** The engine the next conversion uses. */
  engine: EngineId;
  /** Tesseract languages to read (traineddata names; only installed ones are used). */
  tessLanguages: string[];
  /** The format the Download button saves (an ExportKind, see export.ts). */
  download: string;
  /** Show technical details: line and timing tabs, overlays, the pool in the status bar. */
  technical: boolean;
  /** Page workers; null = the device default (architecture §5). */
  workers: number | null;
  /** ONNX Runtime threads per worker; null = the device default. */
  threads: number | null;
  /** Keep finished runs (results, not the PDF) in this browser's history. */
  history: boolean;
  /** What the page viewer draws over the page. */
  overlays: Overlays;
}

export interface Overlays {
  blocks: boolean;
  labels: boolean;
  lines: boolean;
  order: boolean;
  lowConf: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  theme: 'light',
  engine: 'indra',
  tessLanguages: ['eng'],
  download: 'docx',
  technical: false,
  workers: null,
  threads: null,
  history: false,
  overlays: { blocks: true, labels: true, lines: false, order: false, lowConf: true },
};

const KEY = 'ocr-lab.settings';
let current: Settings | null = null;
const listeners = new Set<() => void>();

function read(): Settings {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const v = JSON.parse(raw) as Partial<Settings>;
      return {
        ...DEFAULT_SETTINGS,
        ...v,
        overlays: { ...DEFAULT_SETTINGS.overlays, ...v.overlays },
      };
    }
  } catch {
    // storage blocked or corrupt: defaults
  }
  return DEFAULT_SETTINGS;
}

export function getSettings(): Settings {
  return (current ??= read());
}

export function updateSettings(patch: Partial<Settings>): void {
  current = { ...getSettings(), ...patch };
  try {
    localStorage.setItem(KEY, JSON.stringify(current));
  } catch {
    // not persisted; still applies to this tab
  }
  for (const f of listeners) f();
}

function subscribe(f: () => void) {
  listeners.add(f);
  return () => listeners.delete(f);
}

export function useSettings(): Settings {
  return useSyncExternalStore(subscribe, getSettings, getSettings);
}
