// The page-worker pool for this tab: sizing from the device (architecture §5),
// workers created on demand, kept across documents and recycled after N pages.

import * as Comlink from 'comlink';
import { PagePool, poolPlan, type PageWorker, type PoolPlan } from '@ocr-lab/engine-api';
import type { PageWorkerApi } from '../workers/page.worker';

/** Pages a worker processes before it is replaced (WASM memory never shrinks). */
export const RECYCLE_AFTER = 40;
/** How long a cancelled page may take to stop before its worker is terminated. */
export const CANCEL_GRACE_MS = 3000;

/**
 * The pool plan for this device (architecture §5). The lab can override the
 * shape with ?workers=N&threads=M in the URL (benchmarks).
 */
export function devicePlan(): PoolPlan {
  const nav = navigator as Navigator & { deviceMemory?: number };
  const plan = poolPlan({
    hardwareConcurrency: nav.hardwareConcurrency ?? 1,
    crossOriginIsolated: globalThis.crossOriginIsolated ?? false,
    deviceMemory: nav.deviceMemory,
  });
  const q = new URLSearchParams(globalThis.location?.search ?? '');
  const int = (k: string) => {
    const v = Number(q.get(k));
    return Number.isInteger(v) && v >= 1 && v <= 16 ? v : null;
  };
  return {
    ...plan,
    workers: int('workers') ?? plan.workers,
    threadsPerWorker: globalThis.crossOriginIsolated
      ? (int('threads') ?? plan.threadsPerWorker)
      : 1,
  };
}

/** A page worker the pool can drive: a Worker running page.worker.ts, wrapped with Comlink. */
export function createPageWorker(threads: number): PageWorker {
  const worker = new Worker(new URL('../workers/page.worker.ts', import.meta.url), {
    type: 'module',
  });
  const api = Comlink.wrap<PageWorkerApi>(worker);
  const shared = globalThis.crossOriginIsolated ? new SharedArrayBuffer(4) : null;
  const flag = shared ? new Int32Array(shared) : null;
  // A crashed worker (an uncaught error, out of memory) rejects whatever is pending.
  let crash: (e: Error) => void = () => {};
  const crashed = new Promise<never>((_, reject) => {
    crash = reject;
  });
  crashed.catch(() => {});
  worker.addEventListener('error', (e) => {
    e.preventDefault();
    crash(new Error(`page worker crashed: ${e.message || 'unknown error'}`));
  });
  let ready: Promise<unknown> | null = null;
  return {
    async open(bytes, password, options) {
      ready ??= Promise.race([api.init({ threads, cancelFlag: shared }), crashed]);
      await ready;
      await Promise.race([
        api.open(Comlink.transfer(bytes, [bytes.buffer]), password, options),
        crashed,
      ]);
    },
    process(index, onProgress) {
      if (flag) Atomics.store(flag, 0, 0);
      return Promise.race([api.process(index, Comlink.proxy(onProgress)), crashed]);
    },
    cancel() {
      if (flag) Atomics.store(flag, 0, 1);
      else void api.cancel();
    },
    terminate() {
      api[Comlink.releaseProxy]();
      worker.terminate();
    },
  };
}

let pool: PagePool | null = null;

export function getPool(): PagePool {
  if (!pool) {
    const plan = devicePlan();
    pool = new PagePool(() => createPageWorker(plan.threadsPerWorker), {
      size: plan.workers,
      recycleAfter: RECYCLE_AFTER,
      cancelGraceMs: CANCEL_GRACE_MS,
    });
  }
  return pool;
}
