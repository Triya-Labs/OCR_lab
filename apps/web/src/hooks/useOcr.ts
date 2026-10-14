import { useCallback, useRef, useState } from 'react';
import type { DocumentResult, EngineOptions, PageResult } from '@ocr-lab/engine-api';
import { devicePlan, getPool, type PlanSource } from '../runtime/ocr';

export type OcrRun = DocumentResult & { order: number[] };

/** What a run was started with: the file, the pool shape, when. */
export interface RunInfo {
  fileName: string;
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
        options,
        workers: Math.min(plan.workers, order.length),
        threads: plan.threadsPerWorker,
        planSource: plan.source,
        startedAt: performance.now(),
      };
      const publish = (status: 'running' | 'done' | 'cancelled' | 'error', message?: string) => {
        if (abort.current === ac || status !== 'running')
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
        current = result;
        stages = {};
        publish(result.cancelled ? 'cancelled' : 'done');
        // For the lab's browser benchmark (e2e/bench.spec.ts): the last run's results.
        (globalThis as { __ocrLastRun?: OcrRun }).__ocrLastRun = result;
      } catch (e) {
        publish('error', String(e));
      }
    },
    [],
  );

  const cancel = useCallback(() => abort.current?.abort(), []);
  const reset = useCallback(() => {
    abort.current?.abort();
    abort.current = null;
    setState({ status: 'idle' });
  }, []);

  return { state, run, cancel, reset };
}
