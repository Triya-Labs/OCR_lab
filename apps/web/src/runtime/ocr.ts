// The page-worker pool for this tab: sizing from the device (architecture §5),
// workers created on demand, kept across documents and recycled after N pages.

import * as Comlink from 'comlink';
import { PagePool, poolPlan, type PageWorker, type PoolPlan } from '@ocr-lab/engine-api';
import type { PageWorkerApi } from '../workers/page.worker';
import { getSettings } from '../settings';

/** Pages a worker processes before it is replaced (WASM memory never shrinks). */
export const RECYCLE_AFTER = 40;
/** How long a cancelled page may take to stop before its worker is terminated. */
export const CANCEL_GRACE_MS = 3000;

export type PlanSource = 'device' | 'settings' | 'url';

/** The device default (architecture §5): one single-threaded worker per core, memory permitting. */
export function deviceDefault(): PoolPlan {
  const nav = navigator as Navigator & { deviceMemory?: number };
  return poolPlan({
    hardwareConcurrency: nav.hardwareConcurrency ?? 1,
    crossOriginIsolated: globalThis.crossOriginIsolated ?? false,
    deviceMemory: nav.deviceMemory,
  });
}

/**
 * The pool plan for this tab: the device default, unless Settings override the
 * shape, or the URL does (?workers=N&threads=M, for benchmarks).
 */
export function devicePlan(): PoolPlan & { source: PlanSource } {
  const plan = deviceDefault();
  const q = new URLSearchParams(globalThis.location?.search ?? '');
  const int = (v: unknown) => {
    const n = Number(v);
    return v !== null && Number.isInteger(n) && n >= 1 && n <= 16 ? n : null;
  };
  const st = getSettings();
  const url = { workers: int(q.get('workers')), threads: int(q.get('threads')) };
  const set = { workers: int(st.workers), threads: int(st.threads) };
  const source: PlanSource =
    url.workers !== null || url.threads !== null
      ? 'url'
      : set.workers !== null || set.threads !== null
        ? 'settings'
        : 'device';
  return {
    ...plan,
    source,
    workers: url.workers ?? set.workers ?? plan.workers,
    threadsPerWorker: globalThis.crossOriginIsolated
      ? (url.threads ?? set.threads ?? plan.threadsPerWorker)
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
let poolThreads = 0;

/** The tab's pool, (re)built for the current plan: a changed shape applies at the next run. */
export function getPool(): PagePool {
  const plan = devicePlan();
  if (pool && (pool.size !== plan.workers || poolThreads !== plan.threadsPerWorker)) {
    pool.dispose();
    pool = null;
  }
  if (!pool) {
    poolThreads = plan.threadsPerWorker;
    pool = new PagePool(() => createPageWorker(plan.threadsPerWorker), {
      size: plan.workers,
      recycleAfter: RECYCLE_AFTER,
      cancelGraceMs: CANCEL_GRACE_MS,
    });
  }
  return pool;
}
