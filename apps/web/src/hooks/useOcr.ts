import { useCallback, useRef, useState } from 'react';
import type { DocumentResult, EngineOptions, PageResult } from '@ocr-lab/engine-api';
import { devicePlan, getPool, type PlanSource } from '../runtime/ocr';
import { getSettings } from '../settings';
import { saveRun, type HistoryRecord } from '../history';
import { INDRA_ENGINE_ID } from '../runtime/indra-engine';
import { tesseractEngineId } from '../runtime/tesseract-engine';

export type OcrRun = DocumentResult & { order: number[] };

/** What a run was started with: the file, the engine, the pool shape, when. */
export interface RunInfo {
  fileName: string;
  fileSize: number;
  /**
   * The engine and model version that read it (e.g. indra-ocr@1.1.2+models-v1.1.0).
   * Missing in runs saved before S11, which were all Indra 0.3.1 or Tesseract.
   */
  engine?: string;
  options: EngineOptions;
  workers: number;
  threads: number;
  planSource: PlanSource;
  startedAt: number;
}

export type OcrState =
  | { status: 'idle' }
  | {
      status: 'running' | 'done' | 'cancelled' | 'error';
      run: OcrRun;
      /** The stage each running page is in. */
      stages: Record<number, string>;
      /** Page indices in the order their results arrived. */
      arrivals: number[];
      info: RunInfo;
      message?: string;
    };

const emptyRun = (pageCount: number, order: number[]): OcrRun => ({
  pageCount,
  pages: new Array<PageResult | null>(pageCount).fill(null),
  done: 0,
  inOrder: 0,
  cancelled: false,
  ms: 0,
  order,
});

/** Fired on window when a run was saved to the history. */
export const HISTORY_SAVED = 'ocr-lab:history-saved';
/** Fired on window when a run could not be saved (a CustomEvent with the message). */
export const HISTORY_FAILED = 'ocr-lab:history-failed';

/** Runs a document through the page-worker pool, streaming page results into state. */
export function useOcr() {
  const [state, setState] = useState<OcrState>({ status: 'idle' });
  const abort = useRef<AbortController | null>(null);

  const run = useCallback(
    async (
      file: File,
      password: string | null,
      pageCount: number,
      options: EngineOptions,
      pages?: number[],
    ) => {
      abort.current?.abort();
      const ac = new AbortController();
      abort.current = ac;
      const arrivals: number[] = [];
      let stages: Record<number, string> = {};
      const order = pages ?? Array.from({ length: pageCount }, (_, i) => i);
      let current: OcrRun = emptyRun(pageCount, order);
      const plan = devicePlan();
      const info: RunInfo = {
        fileName: file.name,
        fileSize: file.size,
        engine:
          options.engine === 'tesseract' ? tesseractEngineId(options.languages) : INDRA_ENGINE_ID,
        options,
        workers: Math.min(plan.workers, order.length),
        threads: plan.threadsPerWorker,
        planSource: plan.source,
        startedAt: performance.now(),
      };
      // Only the run that still owns the state may publish: a run replaced by a new
      // one, by reset() (the PDF was closed or another opened) or by show() (a
      // history record) is dropped, also its final result, which arrives when its
      // workers have stopped (up to the cancel grace period later).
      const owns = () => abort.current === ac;
      const publish = (status: 'running' | 'done' | 'cancelled' | 'error', message?: string) => {
        if (owns())
          setState({
            status,
            run: { ...current, pages: current.pages.slice() },
            stages,
            arrivals: arrivals.slice(),
            info,
            message,
          });
      };
      publish('running');
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const result = await getPool().run(
          { bytes, password, options, pageCount, pages: order },
          {
            signal: ac.signal,
            onPage: (p, d) => {
              arrivals.push(p.index);
              const { [p.index]: _, ...rest } = stages;
              stages = rest;
              current = d;
              publish('running');
            },
            onProgress: (p) => {
              stages = { ...stages, [p.index]: p.stage };
              publish('running');
            },
          },
        );
        if (!owns()) return;
        current = result;
        stages = {};
        const status = result.cancelled ? 'cancelled' : 'done';
        publish(status);
        if (getSettings().history && result.done > 0)
          void saveRun(file, info, result, status)
            .then(() => dispatchEvent(new Event(HISTORY_SAVED)))
            .catch((e: unknown) =>
              dispatchEvent(new CustomEvent(HISTORY_FAILED, { detail: String(e) })),
            );
        // For the lab's browser benchmark (e2e/bench.spec.ts): the last run's results.
        (globalThis as { __ocrLastRun?: OcrRun }).__ocrLastRun = result;
      } catch (e) {
        publish('error', String(e));
      }
    },
    [],
  );

  const cancel = useCallback(() => abort.current?.abort(), []);
  /** Show a run from the history (its results; the PDF is not stored). */
  const show = useCallback((rec: HistoryRecord) => {
    abort.current?.abort();
    abort.current = null;
    setState({
      status: rec.status,
      run: rec.run,
      stages: {},
      arrivals: rec.run.order.filter((i) => rec.run.pages[i]),
      info: rec.info,
    });
  }, []);
  const reset = useCallback(() => {
    abort.current?.abort();
    abort.current = null;
    setState({ status: 'idle' });
  }, []);

  return { state, run, cancel, reset, show };
}
