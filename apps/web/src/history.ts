// Opt-in run history (Settings → History), in this browser's IndexedDB. A run
// keeps its results and options, never the PDF itself. Nothing is stored unless
// the user turns history on, and it can be cleared at any time.

import type { PageResult } from '@ocr-lab/engine-api';
import type { OcrRun, RunInfo } from './hooks/useOcr';

const DB = 'ocr-lab-history';
const STORE = 'runs';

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

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      const s = req.result.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true });
      s.createIndex('savedAt', 'savedAt');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB unavailable'));
  });
}

async function tx<T>(
  mode: IDBTransactionMode,
  body: (s: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const t = db.transaction(STORE, mode);
      const req = body(t.objectStore(STORE));
      t.oncomplete = () => resolve(req.result);
      t.onerror = t.onabort = () => reject(t.error ?? new Error('history transaction failed'));
    });
  } finally {
    db.close();
  }
}

/** Save a finished run; returns its id. */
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
  return (await tx('readwrite', (s) => s.add(rec))) as number;
}

/** Saved runs, newest first (summaries only). */
export async function listRuns(): Promise<HistoryEntry[]> {
  const all = await tx('readonly', (s) => s.getAll() as IDBRequest<HistoryRecord[]>);
  return all
    .map(({ id, savedAt, fileName, fileSize, status, pages, ms }) => ({
      id,
      savedAt,
      fileName,
      fileSize,
      status,
      pages,
      ms,
    }))
    .sort((a, b) => b.savedAt - a.savedAt);
}

export async function getRun(id: number): Promise<HistoryRecord | undefined> {
  return tx('readonly', (s) => s.get(id) as IDBRequest<HistoryRecord | undefined>);
}

export async function deleteRun(id: number): Promise<void> {
  await tx('readwrite', (s) => s.delete(id));
}

export async function clearRuns(): Promise<void> {
  await tx('readwrite', (s) => s.clear());
}
