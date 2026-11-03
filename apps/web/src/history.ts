// Opt-in run history (Settings → History), in this browser's IndexedDB. A run
// keeps its results and options, never the PDF itself. Nothing is stored unless
// the user turns history on, and it can be cleared at any time.

import {
  DEFAULT_OPTIONS,
  SCRIPT_GROUPS,
  type EngineOptions,
  type PageResult,
} from '@ocr-lab/engine-api';
import type { OcrRun, RunInfo } from './hooks/useOcr';
import { INDRA_LEGACY_ENGINE_ID } from './runtime/indra-engine';

const DB = 'ocr-lab-history';
const STORE = 'runs';
/** The list's summaries, by the same id: listing never loads the page results. */
const ENTRIES = 'entries';
/** Runs kept; saving another drops the oldest. */
export const MAX_RUNS = 30;

export interface HistoryEntry {
  id: number;
  savedAt: number;
  fileName: string;
  fileSize: number;
  status: 'done' | 'cancelled';
  pages: number;
  ms: number;
}

export interface HistoryRecord extends HistoryEntry {
  info: RunInfo;
  run: OcrRun;
}

const summary = ({ id, savedAt, fileName, fileSize, status, pages, ms }: HistoryRecord) => ({
  id,
  savedAt,
  fileName,
  fileSize,
  status,
  pages,
  ms,
});

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 2);
    req.onupgradeneeded = (e) => {
      const db = req.result;
      if (e.oldVersion < 1) {
        const s = db.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true });
        s.createIndex('savedAt', 'savedAt');
      }
      if (e.oldVersion < 2) {
        // v2: summaries in their own store, filled from the runs saved so far.
        const entries = db.createObjectStore(ENTRIES, { keyPath: 'id' });
        const cur = req.transaction!.objectStore(STORE).openCursor();
        cur.onsuccess = () => {
          const c = cur.result;
          if (!c) return;
          entries.put(summary(c.value as HistoryRecord));
          c.continue();
        };
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB unavailable'));
  });
}

async function tx<T>(
  mode: IDBTransactionMode,
  body: (s: IDBObjectStore, entries: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const t = db.transaction([STORE, ENTRIES], mode);
      const req = body(t.objectStore(STORE), t.objectStore(ENTRIES));
      t.oncomplete = () => resolve(req.result);
      t.onerror = t.onabort = () => reject(t.error ?? new Error('history transaction failed'));
    });
  } finally {
    db.close();
  }
}

/**
 * Save a finished run; returns its id. The oldest runs beyond MAX_RUNS go; when
 * the browser's storage is full, older runs go until it fits (or none are left).
 */
export async function saveRun(
  file: { name: string; size: number },
  info: RunInfo,
  run: OcrRun,
  status: 'done' | 'cancelled',
): Promise<number> {
  const rec: Omit<HistoryRecord, 'id'> = {
    savedAt: Date.now(),
    fileName: file.name,
    fileSize: file.size,
    status,
    pages: run.done,
    ms: run.ms,
    info,
    run: { ...run, pages: run.pages.map((p: PageResult | null) => p) },
  };
  const add = () =>
    tx('readwrite', (s, entries) => {
      const req = s.add(rec);
      req.onsuccess = () => entries.put(summary({ ...rec, id: req.result as number }));
      return req;
    }) as Promise<number>;
  let id: number;
  for (;;) {
    try {
      id = await add();
      break;
    } catch (e) {
      if ((e as DOMException | null)?.name !== 'QuotaExceededError') throw e;
      const old = await listRuns();
      if (!old.length) throw e;
      // Storage is full: drop the older half (at least one) and try again.
      for (const r of old.slice(Math.floor(old.length / 2))) await deleteRun(r.id);
    }
  }
  const all = await listRuns();
  for (const r of all.slice(MAX_RUNS)) await deleteRun(r.id);
  return id;
}

/** Saved runs, newest first (summaries only). */
export async function listRuns(): Promise<HistoryEntry[]> {
  const all = await tx('readonly', (_, e) => e.getAll() as IDBRequest<HistoryEntry[]>);
  return all.sort((a, b) => b.savedAt - a.savedAt);
}

export async function getRun(id: number): Promise<HistoryRecord | undefined> {
  const rec = await tx('readonly', (s) => s.get(id) as IDBRequest<HistoryRecord | undefined>);
  return rec && migrateRecord(rec);
}

/** Options as a run saved before S11 stored them: `cjk` instead of `scripts`, and `pdfOrder`. */
type LegacyOptions = Partial<EngineOptions> & { cjk?: boolean; pdfOrder?: boolean };

/** Engine options of any saved run in today's shape (S11: cjk → scripts, pdfOrder gone). */
export function migrateOptions(o: LegacyOptions): EngineOptions {
  const { cjk, pdfOrder: _, ...rest } = o;
  const scripts = (rest.scripts ?? (cjk ? ['cjk'] : [])).filter((g) =>
    (SCRIPT_GROUPS as readonly string[]).includes(g),
  );
  return { ...DEFAULT_OPTIONS, ...rest, scripts };
}

/**
 * A saved run in today's shape: runs saved before S11 were made by indra-ocr
 * 0.3.1 (their exports say so), with the old options and no `vertical`.
 */
export function migrateRecord(rec: HistoryRecord): HistoryRecord {
  const options = migrateOptions(rec.info.options as LegacyOptions);
  const engine =
    rec.info.engine ?? (options.engine === 'tesseract' ? undefined : INDRA_LEGACY_ENGINE_ID);
  return {
    ...rec,
    info: { ...rec.info, options, ...(engine ? { engine } : {}) },
    run: {
      ...rec.run,
      pages: rec.run.pages.map((p: PageResult | null) =>
        p ? { ...p, vertical: p.vertical ?? false } : p,
      ),
    },
  };
}

export async function deleteRun(id: number): Promise<void> {
  await tx('readwrite', (s, entries) => {
    entries.delete(id);
    return s.delete(id);
  });
}

export async function clearRuns(): Promise<void> {
  await tx('readwrite', (s, entries) => {
    entries.clear();
    return s.clear();
  });
}
