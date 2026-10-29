import { useEffect, useRef, useState } from 'react';
import { packBytes, type Pack } from '@ocr-lab/packs';
import type { PacksState } from './usePacks';

export interface StarterState {
  /** Packs of the set not installed yet. */
  missing: readonly Pack[];
  /** Downloading now. */
  busy: boolean;
  /** Bytes received and total of the missing packs (while busy). */
  loaded: number;
  total: number;
  /** The last download error (auto-download stops until retry). */
  error: string | null;
  /** Download the missing packs now. */
  install: () => void;
}

/**
 * Downloads a starter set (an engine's runtime and English models) once it is
 * wanted (a PDF is open), one pack after the other, and reports the progress
 * as one bar. Stops on an error until `install` is called again.
 */
export function useStarter(packs: PacksState, set: readonly Pack[], want: boolean): StarterState {
  const missing = set.filter((p) => !packs.status[p.id]?.complete);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const running = useRef(false);
  const ids = missing.map((p) => p.id).join(',');
  const error = missing.map((p) => packs.errors[p.id]).find(Boolean) ?? null;

  const install = async () => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setFailed(false);
    try {
      for (const p of missing) if (!(await packs.install(p))) break;
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  useEffect(() => {
    if (error) setFailed(true);
  }, [error]);

  useEffect(() => {
    // `install` reads this render's packs; `ids` is what changes.
    if (want && packs.loaded && ids && !running.current && !failed) void install();
  }, [want, packs.loaded, ids, failed]);

  const total = missing.reduce((s, p) => s + packBytes(p), 0);
  const loaded = missing.reduce(
    (s, p) => s + (packs.progress[p.id]?.loaded ?? packs.status[p.id]?.installedBytes ?? 0),
    0,
  );
  return {
    missing,
    busy,
    loaded,
    total,
    error,
    install: () => {
      setFailed(false);
      void install();
    },
  };
}
