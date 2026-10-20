// "Copy diagnostics" (S9): a report the user can choose to copy and paste into
// an issue. Nothing is sent anywhere, and the report holds no document content:
// no file name, no text, no page images; only the app, the device, the packs,
// the pool shape and the last run's per-page facts (source, timings, errors).

import type { PageResult } from '@ocr-lab/engine-api';
import type { OcrState } from './hooks/useOcr';
import { installedScripts } from './scripts';

export interface DiagnosticsInput {
  version: string;
  userAgent: string;
  crossOriginIsolated: boolean;
  hardwareConcurrency: number | null;
  deviceMemoryGB: number | null;
  serviceWorker: boolean;
  engine: unknown;
  packs: Record<string, { complete: boolean }>;
  /** Bytes this origin stores (navigator.storage.estimate), when known. */
  storageUsage: number | null;
  pool: { workers: number; threadsPerWorker: number; source: string; maxPagePixels: number };
  ocr: OcrState;
}

const round = (v: number) => Math.round(v * 10) / 10;

/** A page as far as diagnostics go: no text, no lines, no blocks. */
function pageFacts(p: PageResult) {
  return {
    index: p.index,
    source: p.source,
    // An error page's note is the error; other notes are the pipeline's own words.
    note: p.note,
    rotation: p.rotation,
    skew: p.skew,
    vertical: p.vertical ?? false,
    // Lines in a script whose pack was not loaded, by group (counts only).
    unroutedGroups: p.unroutedGroups ?? {},
    lines: p.lines.length,
    blocks: p.blocks.length,
    sizePt: [round(p.size.widthPt), round(p.size.heightPt)],
    renderScale: round(p.size.renderScale * 1000) / 1000,
    timings: Object.fromEntries(Object.entries(p.timings).map(([k, v]) => [k, Math.round(v)])),
  };
}

export function diagnostics(d: DiagnosticsInput) {
  const s = d.ocr;
  const run =
    s.status === 'idle'
      ? null
      : {
          status: s.status,
          message: s.message ?? null,
          engine: s.info.engine ?? null,
          options: s.info.options,
          workers: s.info.workers,
          threads: s.info.threads,
          planSource: s.info.planSource,
          fileBytes: s.info.fileSize,
          pageCount: s.run.pageCount,
          pagesRun: s.run.order.length,
          done: s.run.done,
          ms: Math.round(s.run.ms),
          pages: s.run.order
            .map((i) => s.run.pages[i])
            .filter((p): p is PageResult => !!p)
            .map(pageFacts),
        };
  return {
    report: 'ocr-lab diagnostics',
    note: 'No document content: no file name, no text, no images.',
    app: { version: d.version, serviceWorker: d.serviceWorker },
    device: {
      userAgent: d.userAgent,
      crossOriginIsolated: d.crossOriginIsolated,
      hardwareConcurrency: d.hardwareConcurrency,
      deviceMemoryGB: d.deviceMemoryGB,
    },
    engine: d.engine,
    packs: d.packs,
    /** The script packs installed (cjk, rtl, world): which recognizers Indra can route lines to. */
    scripts: installedScripts((id) => d.packs[id]?.complete ?? false),
    storageUsage: d.storageUsage,
    pool: d.pool,
    lastRun: run,
  };
}
